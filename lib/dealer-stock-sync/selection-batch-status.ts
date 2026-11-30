import "server-only";
import type { DealerStockSyncJobStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { readQueuedReviewBatches } from "./selection-batches";

/** Include retries and older batches outside the dashboard's recent-job window. */
export async function loadReviewBatchStatuses(plans: unknown[]) {
  const ids = new Set(plans.flatMap(plan => readQueuedReviewBatches(plan).map(batch => batch.reportId)));
  const statuses = new Map<string, DealerStockSyncJobStatus>();
  if (!ids.size) return statuses;
  const attempts = await db.dealerStockSyncJob.findMany({
    where: { kind: "APPLY", reportId: { in: [...ids] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], distinct: ["reportId"],
    select: { reportId: true, status: true },
  });
  for (const attempt of attempts) {
    if (attempt.reportId) statuses.set(attempt.reportId, attempt.status);
  }
  return statuses;
}
