import type { PlanAction } from "./types";

export interface QueuedReviewBatch {
  jobId: string;
  reportId: string;
  actions: PlanAction[];
  operation: "approve" | "remove";
}

export function readQueuedReviewBatches(plan: unknown): QueuedReviewBatch[] {
  if (!plan || typeof plan !== "object" || !("queuedReviewBatches" in plan) || !Array.isArray(plan.queuedReviewBatches)) return [];
  return plan.queuedReviewBatches.filter((batch): batch is QueuedReviewBatch =>
    !!batch && typeof batch.jobId === "string" && typeof batch.reportId === "string" && Array.isArray(batch.actions) &&
    (batch.operation === "approve" || batch.operation === "remove"));
}

export function readSelectionKeys(plan: unknown, fingerprint: string, count: number): string[] {
  if (plan && typeof plan === "object" && "selectionKeys" in plan && Array.isArray(plan.selectionKeys) &&
    plan.selectionKeys.length <= count && plan.selectionKeys.every(key => typeof key === "string")) {
    // Draft handoff history can be appended to the server-rendered action list.
    const keys = plan.selectionKeys;
    return Array.from({ length: count }, (_, i) => keys[i] ?? `${fingerprint}:${i}`);
  }
  return Array.from({ length: count }, (_, i) => `${fingerprint}:${i}`);
}

export function selectionParent(plan: unknown): string | null {
  return plan && typeof plan === "object" && "selectionParentId" in plan && typeof plan.selectionParentId === "string" ? plan.selectionParentId : null;
}

// Approval/job identity is immutable. Only a transaction performing an authorised,
// disjoint sibling write can advance the stock snapshot that approval expects.
export function selectionStockFingerprint(plan: unknown, fingerprint: string): string {
  if (selectionParent(plan) && plan && typeof plan === "object" && "stockFingerprint" in plan &&
    typeof plan.stockFingerprint === "string" && /^[a-f0-9]{64}$/.test(plan.stockFingerprint)) return plan.stockFingerprint;
  return fingerprint;
}

export function outsideSelectionBatches(plan: unknown, keepReportId?: string) {
  const ids = readQueuedReviewBatches(plan).map(batch => batch.reportId).filter(id => id !== keepReportId);
  return ids.length ? { OR: [{ kind: "SCRAPE" as const }, { reportId: null }, { reportId: { notIn: ids } }] } : {};
}

export function sharesStockRow(a: PlanAction, b: PlanAction): boolean {
  return Boolean((a.sourceIdentityKey && a.sourceIdentityKey === b.sourceIdentityKey) ||
    (a.listingId && a.listingId === b.listingId));
}
