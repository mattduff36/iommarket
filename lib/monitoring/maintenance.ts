import { db } from "@/lib/db";
import { observeMaintenanceStage } from "./error-context";
import { expireMutedMonitoringIssues } from "./mute-expiry";
import { processMonitoringAlertOutbox } from "./alert-outbox";
import { sendMonitoringDigest } from "./digest";
import { runMonitoringCanary } from "./canary";
import { compactMonitoringHistory } from "./retention";
import { checkVercelErrorAlerts } from "./vercel-fallback";
import { logMonitoringFallback } from "./fallback-log";
import { runMediaHealthCheck } from "./media-health";

import { runDatabaseHealthCheck } from "./database-health";

const DAILY_MS = 20 * 60 * 60 * 1000;

export async function runMonitoringMaintenance(now = new Date()) {
  const ref = crypto.randomUUID();
  const database = await observeMaintenanceStage(ref, "maintenance-database", () => runDatabaseHealthCheck(now, ref));
  const unmuted = await observeMaintenanceStage(ref, "maintenance-unmute", () => expireMutedMonitoringIssues());
  const media = await observeMaintenanceStage(ref, "maintenance-media", () => runMediaHealthCheck(ref));
  const outbox = await observeMaintenanceStage(ref, "maintenance-outbox", () => processMonitoringAlertOutbox({ now, limit: 20 }));
  const digest = await observeMaintenanceStage(ref, "maintenance-digest", () => sendMonitoringDigest(now));
  const canary = await observeMaintenanceStage(ref, "maintenance-canary", () => runMonitoringCanary(now));

  const health = await observeMaintenanceStage(ref, "maintenance-health", () =>
    db.monitoringPipelineHealth.findUnique({ where: { id: "singleton" } }));
  let retention = null;
  if (!health?.lastRetentionAt || now.getTime() - health.lastRetentionAt.getTime() >= DAILY_MS) {
    retention = await observeMaintenanceStage(ref, "maintenance-retention", () => compactMonitoringHistory(now));
  }

  let vercelFallback = health?.vercelFallbackStatus ?? "unknown";
  if (!health?.vercelFallbackCheckedAt || now.getTime() - health.vercelFallbackCheckedAt.getTime() >= DAILY_MS) {
    try {
      vercelFallback = await checkVercelErrorAlerts({ now });
      await db.monitoringPipelineHealth.upsert({
        where: { id: "singleton" },
        create: {
          id: "singleton",
          vercelFallbackStatus: vercelFallback,
          vercelFallbackCheckedAt: now,
        },
        update: {
          vercelFallbackStatus: vercelFallback,
          vercelFallbackCheckedAt: now,
        },
      });
    } catch (error) {
      logMonitoringFallback({
        kind: "vercel-fallback-check-failed",
        message: error instanceof Error ? error.message : "Vercel alert check failed",
      });
    }
  }

  return { unmuted, outbox, digest, canary, retention, vercelFallback, media, database };
}
