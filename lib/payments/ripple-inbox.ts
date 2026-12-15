import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { captureBusinessEvent } from "@/lib/monitoring";
import type { NormalizedProviderWebhookEvent } from "@/lib/payments/provider-types";
import {
  eventFromMinimizedPayload,
  type RippleMinimizedPayload,
} from "@/lib/payments/ripple-contract";
import { buildRippleSafeTags } from "@/lib/payments/ripple-privacy";
import { hashRippleWebhookBody } from "@/lib/payments/ripple-signature";
import { processProviderWebhookEvent } from "@/lib/payments/webhook-processing";
import { lockProviderPayment } from "@/lib/payments/webhook-subscriptions";
import { runPaymentSerializable } from "@/lib/payments/transaction";
import { quarantineReconciledMissingReferenceReceipts } from "@/lib/payments/quarantine-reconciled-receipt";

import { forwardRippleWebhookToStaging, stagingRelayLinkCode } from "@/lib/payments/ripple-staging-relay";

export const RIPPLE_INBOX_STALE_PENDING_MS = 60_000;
export const RIPPLE_INBOX_MAX_ATTEMPTS = 20;

function replayablePayload(value: unknown): RippleMinimizedPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Inbox payload is not replayable");
  }
  return value as RippleMinimizedPayload;
}

function inboxErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : "WEBHOOK_PROCESS";
  if (message === "Conflicting Ripple setup evidence") return "SETUP_CONFLICT";
  if (message === "Dated Ripple setup collision") return "CHARGE_COLLISION";
  if (message.startsWith("STAGING_RELAY_")) return "STAGING_RELAY_FAILED";
  if (message.includes("Unknown Ripple product")) return "UNKNOWN_PRODUCT";
  if (message.includes("Invalid Ripple reference")) return "INVALID_REFERENCE";
  if (message.includes("Listing payment missing reference")) {
    return "MISSING_REFERENCE";
  }
  if (message.includes("Ambiguous dealer")) return "AMBIGUOUS_DEALER";
  if (message.includes("amount must be")) return "AMOUNT_MISMATCH";
  if (message.includes("subscription charge collision")) {
    return "CHARGE_COLLISION";
  }
  if (message.includes("missing dealer")) return "MISSING_DEALER";
  return "WEBHOOK_PROCESS";
}

async function supersedeLateReconciledReceipt(input: {
  inboxId: string;
  providerPaymentId: string | null;
}) {
  const providerPaymentId = input.providerPaymentId;
  if (!providerPaymentId) return false;
  try {
    return await runPaymentSerializable(async (tx) => {
      const claimKey = {
        paymentProvider_providerPaymentId: {
          paymentProvider: "RIPPLE" as const,
          providerPaymentId,
        },
      };
      const firstClaim = await tx.providerPaymentClaim.findUnique({
        where: claimKey,
      });
      if (
        !firstClaim ||
        firstClaim.source !== "ADMIN_PROVIDER_ATTESTATION" ||
        !firstClaim.attemptId ||
        !firstClaim.paymentId
      ) {
        return false;
      }
      const attemptId = firstClaim.attemptId;
      const paymentId = firstClaim.paymentId;

      await tx.$queryRaw`
        SELECT "id" FROM "PaymentCheckoutAttempt"
        WHERE "id" = ${attemptId} FOR UPDATE
      `;
      await tx.$queryRaw`
        SELECT "id" FROM "Payment"
        WHERE "id" = ${paymentId} FOR UPDATE
      `;

      const claim = await tx.providerPaymentClaim.findUnique({
        where: claimKey,
      });
      if (
        !claim ||
        claim.source !== "ADMIN_PROVIDER_ATTESTATION" ||
        claim.attemptId !== attemptId ||
        claim.paymentId !== paymentId
      ) {
        return false;
      }

      const reconciliations = await tx.paymentReconciliation.findMany({
        where: {
          attemptId,
          providerPaymentId,
          evidenceType: "ADMIN_PROVIDER_ATTESTATION",
        },
      });
      if (reconciliations.length !== 1) return false;
      const reconciliation = reconciliations[0];
      if (!reconciliation.adminId) return false;

      const quarantined = await quarantineReconciledMissingReferenceReceipts(tx, {
        adminId: reconciliation.adminId,
        attemptId,
        evidenceId: reconciliation.evidenceId,
        providerEventAt: reconciliation.providerEventAt,
        providerPaymentId,
      });
      return quarantined.includes(input.inboxId);
    });
  } catch {
    return false;
  }
}

export async function persistRippleWebhookInbox(input: {
  rawBody: string;
  /** Original provider body hash, only supplied by the authenticated relay receiver. */
  verifiedBodyHash?: string;
  event: NormalizedProviderWebhookEvent;
  minimized: RippleMinimizedPayload;
  customerEmailNorm: string | null;
}) {
  const bodyHash = input.verifiedBodyHash ?? hashRippleWebhookBody(input.rawBody);
  const providerPaymentId = input.event.providerPaymentId;
  const locksProviderPayment =
    input.event.type === "payment.refunded" && Boolean(providerPaymentId);

  const createInbox = async (
    client: Prisma.TransactionClient | typeof db,
  ) => {
    const existing = await client.paymentWebhookInbox.findUnique({
      where: { bodyHash },
    });
    if (existing) return existing;

    try {
      return await client.paymentWebhookInbox.create({
        data: {
          bodyHash,
          eventType: input.event.rawType,
          eventTimestamp: input.event.eventTimestamp ?? new Date(),
          clientId: input.event.clientId ?? "unknown",
          paymentReference: input.event.providerPaymentId,
          merchantReference: input.event.providerReference,
          linkCode: input.event.linkCode,
          packageName: input.event.packageName,
          customerEmailNorm: input.customerEmailNorm,
          amountPence: input.event.amount,
          currency: input.event.currency,
          recurring: input.event.recurring,
          linkType: input.event.linkType,
          minimizedPayload: input.minimized as unknown as Prisma.InputJsonValue,
          status: "PENDING",
          attemptCount: 0,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        const duplicate = await client.paymentWebhookInbox.findUnique({
          where: { bodyHash },
        });
        if (duplicate) return duplicate;
      }
      throw error;
    }
  };

  if (locksProviderPayment && providerPaymentId) {
    return db.$transaction(async (tx) => {
      await lockProviderPayment(tx, providerPaymentId);
      return createInbox(tx);
    });
  }
  return createInbox(db);
}

export async function processRippleInboxRecord(inboxId: string) {
  const inbox = await db.paymentWebhookInbox.findUnique({
    where: { id: inboxId },
  });
  if (!inbox) return { status: "missing" as const };
  if (inbox.status === "PROCESSED") return { status: "duplicate" as const };
  if (inbox.status === "QUARANTINED") return { status: "quarantined" as const };

  const staleBefore = new Date(Date.now() - RIPPLE_INBOX_STALE_PENDING_MS);
  const claimed = await db.paymentWebhookInbox.updateMany({
    where: {
      id: inbox.id,
      attemptCount: {
        equals: inbox.attemptCount,
        lt: RIPPLE_INBOX_MAX_ATTEMPTS,
      },
      OR: [
        { status: { in: ["PENDING", "FAILED"] } },
        { status: "PROCESSING", updatedAt: { lte: staleBefore } },
      ],
    },
    data: {
      status: "PROCESSING",
      attemptCount: { increment: 1 },
      lastErrorCode: null,
    },
  });
  if (claimed.count !== 1) {
    return { status: "processing" as const };
  }
  const claimedAttempt = inbox.attemptCount + 1;

  try {
    const minimized = replayablePayload(inbox.minimizedPayload);
    const event = eventFromMinimizedPayload({
      minimized,
      customerEmailNorm: inbox.customerEmailNorm,
    });
    const relayCode = stagingRelayLinkCode({
      linkCode: event.linkCode,
      packageName: inbox.packageName ?? event.packageName,
      amountPence: inbox.amountPence,
      eventType: inbox.eventType,
    });
    if (relayCode) {
      await forwardRippleWebhookToStaging({
        bodyHash: inbox.bodyHash,
        minimized: { ...minimized, link_code: relayCode },
        customerEmailNorm: inbox.customerEmailNorm,
      });
    } else {
      await processProviderWebhookEvent(event);
    }
    const completed = await db.paymentWebhookInbox.updateMany({
      where: {
        id: inbox.id,
        status: "PROCESSING",
        attemptCount: claimedAttempt,
      },
      data: {
        status: "PROCESSED",
        processedAt: new Date(),
        lastErrorCode: null,
      },
    });
    if (completed.count !== 1) {
      return { status: "processing" as const };
    }
    return { status: "processed" as const };
  } catch (error) {
    const code = error instanceof Error && error.message === "Awaiting verified Ripple setup" &&
      inbox.eventType === "payment.received" && !inbox.merchantReference && inbox.recurring
      ? "SETUP_REFERENCE_REQUIRED" : inboxErrorCode(error);
    const quarantined =
      code === "UNKNOWN_PRODUCT" || code === "CHARGE_COLLISION";
    const failed = await db.paymentWebhookInbox.updateMany({
      where: {
        id: inbox.id,
        status: "PROCESSING",
        attemptCount: claimedAttempt,
      },
      data: {
        status: quarantined ? "QUARANTINED" : "FAILED",
        lastErrorCode: code,
      },
    });
    if (failed.count !== 1) {
      return { status: "processing" as const };
    }
    if (
      code === "MISSING_REFERENCE" &&
      (await supersedeLateReconciledReceipt({
        inboxId: inbox.id,
        providerPaymentId: inbox.paymentReference,
      }))
    ) {
      return { status: "quarantined" as const };
    }
    if (inbox.paymentReference && ["MISSING_REFERENCE", "SETUP_REFERENCE_REQUIRED"].includes(code)) {
      try {
        const { recoverObservedReceipt } = await import("./ripple-confirmation");
        if (await recoverObservedReceipt(inbox.paymentReference) === "confirmed") return { status: "processed" as const };
      } catch { /* Scheduled recovery can retry after transient database faults. */ }
    }
    await captureBusinessEvent({
      source: "WEBHOOK",
      severity: quarantined ? "HIGH" : "MEDIUM",
      title: quarantined
        ? "Ripple webhook quarantined"
        : "Ripple webhook processing failed",
      message: `A verified Ripple webhook could not be applied (${code}).`,
      action: "processRippleInboxRecord",
      route: "/api/webhooks/payments",
      requestPath: "/api/webhooks/payments",
      tags: buildRippleSafeTags({
        inboxId: inbox.id,
        eventType: inbox.eventType,
        errorCode: code,
        attemptNumber: claimedAttempt,
        receiptAgeMs: inbox.createdAt instanceof Date && Number.isFinite(inbox.createdAt.getTime())
          ? Math.max(0, Date.now() - inbox.createdAt.getTime()) : undefined,
        processingState: quarantined ? "QUARANTINED" : "FAILED",
      }),
    });
    return { status: quarantined ? "quarantined" as const : "failed" as const };
  }
}

export async function ingestVerifiedRippleWebhook(input: {
  rawBody: string;
  /** Original provider body hash, only supplied by the authenticated relay receiver. */
  verifiedBodyHash?: string;
  event: NormalizedProviderWebhookEvent;
  minimized: RippleMinimizedPayload;
  customerEmailNorm: string | null;
}) {
  const inbox = await persistRippleWebhookInbox(input);
  if (inbox.status !== "PROCESSED") {
    await processRippleInboxRecord(inbox.id);
  }
  return inbox;
}

export async function retryFailedRippleWebhooks(limit = 25) {
  const staleBefore = new Date(Date.now() - RIPPLE_INBOX_STALE_PENDING_MS);
  const recoverable = await db.paymentWebhookInbox.findMany({
    where: {
      attemptCount: { lt: RIPPLE_INBOX_MAX_ATTEMPTS },
      OR: [
        { status: "FAILED", OR: [
          { lastErrorCode: null },
          { lastErrorCode: { notIn: ["MISSING_REFERENCE", "SETUP_REFERENCE_REQUIRED", "INVALID_REFERENCE", "AMOUNT_MISMATCH", "SETUP_CONFLICT"] } },
        ] },
        { status: "PENDING", updatedAt: { lte: staleBefore } },
        { status: "PROCESSING", updatedAt: { lte: staleBefore } },
      ],
    },
    orderBy: { createdAt: "asc" },
    take: limit,
    select: { id: true },
  });

  const results = {
    attempted: recoverable.length,
    processed: 0,
    failed: 0,
    quarantined: 0,
  };

  for (const item of recoverable) {
    const result = await processRippleInboxRecord(item.id);
    if (result.status === "processed") results.processed += 1;
    if (result.status === "failed") results.failed += 1;
    if (result.status === "quarantined") results.quarantined += 1;
  }

  return results;
}
