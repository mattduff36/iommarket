import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { readErrorFacts } from "./error-context";
import { isStagingOnlyFeatureEnabled } from "@/lib/deployment/environment";
import { createMonitoringFingerprint } from "./fingerprint";
import {
  redactFreeText,
  redactMonitoringPayload,
  redactStack,
  sanitizeRequestPath,
} from "./redact";
import { coerceSeverity, exceptionSeverity, maxSeverity } from "./severity";
import { dispatchMonitoringAlerts } from "./alerts";
import { logMonitoringFallback } from "./fallback-log";
import { recordCaptureFailure, recordCaptureSuccess } from "./health";
import type {
  CapturedMonitoringEvent,
  CaptureBusinessEventInput,
  CaptureExceptionInput,
  MonitoringContext,
  MonitoringSeverity,
  MonitoringSource,
} from "./types";

interface PreparedCapture {
  source: MonitoringSource;
  severity: MonitoringSeverity;
  title: string;
  message: string;
  stack: string | null;
  environment: string;
  route?: string;
  action?: string;
  component?: string;
  requestMethod?: string;
  requestPath?: string;
  requestId?: string;
  dedupeKey?: string;
  userId?: string;
  userEmail?: string;
  ipHash?: string;
  tags?: Record<string, unknown>;
  extra?: Record<string, unknown>;
}

function extractErrorPayload(error: unknown): { message: string; stack: string | null } {
  if (error instanceof Error) {
    return {
      message: error.message || error.name || "Unknown error",
      stack: redactStack(error.stack),
    };
  }

  if (typeof error === "string") {
    return { message: error, stack: null };
  }

  return {
    message: "Unknown exception",
    stack: null,
  };
}

function toJson(value: Record<string, unknown> | undefined): Prisma.InputJsonValue | undefined {
  if (!value) return undefined;
  return value as Prisma.InputJsonValue;
}

function sanitizeOptional(value: string | undefined): string | undefined {
  return value === undefined ? undefined : redactFreeText(value);
}

export function sanitizeMonitoringContext(input: MonitoringContext): MonitoringContext {
  return {
    title: sanitizeOptional(input.title),
    environment: sanitizeOptional(input.environment),
    route: sanitizeRequestPath(input.route),
    action: sanitizeOptional(input.action),
    component: sanitizeOptional(input.component),
    requestMethod: sanitizeOptional(input.requestMethod),
    requestPath: sanitizeRequestPath(input.requestPath),
    requestId: sanitizeOptional(input.requestId),
    dedupeKey: sanitizeOptional(input.dedupeKey),
    userId: sanitizeOptional(input.userId),
    userEmail: sanitizeOptional(input.userEmail),
    ipHash: sanitizeOptional(input.ipHash),
    tags: redactMonitoringPayload(input.tags),
    extra: redactMonitoringPayload(input.extra),
  };
}

async function persistCapture(
  prepared: PreparedCapture
): Promise<CapturedMonitoringEvent> {
  if (prepared.dedupeKey) {
    const priorEvent = await db.monitoringEvent.findUnique({
      where: { dedupeKey: prepared.dedupeKey },
      select: {
        id: true,
        issue: { select: { id: true, fingerprint: true } },
      },
    });
    if (priorEvent) {
      return {
        issueId: priorEvent.issue.id,
        eventId: priorEvent.id,
        fingerprint: priorEvent.issue.fingerprint,
        createdIssue: false,
      };
    }
  }
  const now = new Date();
  const fingerprint = createMonitoringFingerprint({
    source: prepared.source,
    message: prepared.message,
    stack: prepared.stack,
    route: prepared.route,
    action: prepared.action,
    component: prepared.component,
  });

  const existing = await db.monitoringIssue.findUnique({
    where: { fingerprint },
    select: { lastSeenAt: true },
  });

  const issue = await db.monitoringIssue.upsert({
    where: { fingerprint },
    create: {
      fingerprint,
      title: prepared.title,
      status: "OPEN",
      severity: prepared.severity,
      source: prepared.source,
      firstSeenAt: now,
      lastSeenAt: now,
      occurrences: 1,
      sampleMessage: prepared.message,
      sampleRoute: prepared.route ?? null,
      sampleAction: prepared.action ?? null,
      sampleComponent: prepared.component ?? null,
    },
    update: {
      lastSeenAt: now,
      occurrences: { increment: 1 },
      sampleMessage: prepared.message,
      sampleRoute: prepared.route ?? null,
      sampleAction: prepared.action ?? null,
      sampleComponent: prepared.component ?? null,
    },
    select: { id: true, severity: true, status: true, occurrences: true },
  });

  const isNew = issue.occurrences === 1;
  const desiredSeverity = maxSeverity(issue.severity, prepared.severity);
  const shouldReopen = !isNew && (issue.status === "RESOLVED" || issue.status === "EXPIRED");

  if (desiredSeverity !== issue.severity || shouldReopen) {
    await db.monitoringIssue.update({
      where: { id: issue.id },
      data: {
        ...(desiredSeverity !== issue.severity
          ? { severity: desiredSeverity }
          : {}),
        ...(shouldReopen
          ? {
              status: "OPEN",
              resolvedAt: null,
              acknowledgedAt: null,
              acknowledgedSeverity: null,
            }
          : {}),
      },
    });
    if (shouldReopen) {
      await db.monitoringIssueStatusEvent.create({
        data: {
          issueId: issue.id,
          fromStatus: issue.status,
          toStatus: "OPEN",
          notes: "Reopened because the issue occurred again",
        },
      });
    }
  }

  const event = await db.monitoringEvent.create({
    data: {
      issueId: issue.id,
      source: prepared.source,
      severity: prepared.severity,
      environment: prepared.environment,
      message: prepared.message,
      stack: prepared.stack,
      route: prepared.route,
      action: prepared.action,
      component: prepared.component,
      requestMethod: prepared.requestMethod,
      requestPath: prepared.requestPath,
      requestId: prepared.requestId,
      dedupeKey: prepared.dedupeKey,
      userId: prepared.userId,
      userEmail: prepared.userEmail,
      ipHash: prepared.ipHash,
      tags: toJson({ ...prepared.tags, serverRelease: /^[a-f0-9]{40}$/i.test(process.env.VERCEL_GIT_COMMIT_SHA ?? "") ? process.env.VERCEL_GIT_COMMIT_SHA : undefined }),
      extra: toJson(prepared.extra),
      occurredAt: now,
    },
    select: { id: true },
  });

  await recordCaptureSuccess(now);
  dispatchMonitoringAlerts({
    issueId: issue.id,
    eventId: event.id,
    reopened: shouldReopen,
    previousLastSeenAt: existing?.lastSeenAt ?? null,
  }).catch((error: unknown) => {
    logMonitoringFallback({
      kind: "alert-dispatch-failed",
      message: error instanceof Error ? error.message : "Alert dispatch failed",
      issueId: issue.id,
      eventId: event.id,
    });
  });

  return {
    issueId: issue.id,
    eventId: event.id,
    fingerprint,
    createdIssue: isNew,
  };
}

export async function captureException(
  input: CaptureExceptionInput
): Promise<CapturedMonitoringEvent | null> {
  try {
    const payload = extractErrorPayload(input.error);
    const source = input.source;
    const severity = exceptionSeverity(source, payload.message, input.severity);
    const context = sanitizeMonitoringContext({ ...input, extra: { ...input.extra, operationFacts: readErrorFacts(input.error) } });

    const message = redactFreeText(payload.message);
    return await persistCapture({
      source,
      severity,
      title: context.title ?? message.slice(0, 180),
      message,
      stack: payload.stack,
      environment: context.environment ?? (isStagingOnlyFeatureEnabled() ? "staging" : process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "unknown"),
      route: context.route,
      action: context.action,
      component: context.component,
      requestMethod: context.requestMethod,
      requestPath: context.requestPath,
      requestId: context.requestId,
      dedupeKey: context.dedupeKey,
      userId: context.userId,
      userEmail: context.userEmail,
      ipHash: context.ipHash,
      tags: context.tags,
      extra: context.extra,
    });
  } catch (error) {
    logMonitoringFallback({
      kind: "capture-failed",
      message: error instanceof Error ? error.message : "Capture failed",
      route: input.route,
    });
    await recordCaptureFailure(error);
    return null;
  }
}

export async function captureBusinessEvent(
  input: CaptureBusinessEventInput
): Promise<CapturedMonitoringEvent | null> {
  try {
    const source = input.source ?? "BUSINESS";
    const severity = coerceSeverity(input.severity, source);
    const context = sanitizeMonitoringContext(input);

    const message = redactFreeText(input.message);
    return await persistCapture({
      source,
      severity,
      title: context.title ?? message.slice(0, 180),
      message,
      stack: null,
      environment: context.environment ?? (isStagingOnlyFeatureEnabled() ? "staging" : process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "unknown"),
      route: context.route,
      action: context.action,
      component: context.component,
      requestMethod: context.requestMethod,
      requestPath: context.requestPath,
      requestId: context.requestId,
      dedupeKey: context.dedupeKey,
      userId: context.userId,
      userEmail: context.userEmail,
      ipHash: context.ipHash,
      tags: context.tags,
      extra: context.extra,
    });
  } catch (error) {
    logMonitoringFallback({
      kind: "capture-failed",
      message: error instanceof Error ? error.message : "Capture failed",
      route: input.route,
    });
    await recordCaptureFailure(error);
    return null;
  }
}
