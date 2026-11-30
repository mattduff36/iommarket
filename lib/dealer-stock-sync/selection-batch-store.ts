import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { fingerprintSnapshot, matchesStockFingerprint, type FingerprintSnapshot } from "./fingerprint";
import { planAfterCorrection, readPlanActions } from "./review-edit";
import { readQueuedReviewBatches, selectionParent, selectionStockFingerprint, sharesStockRow } from "./selection-batches";
import { isSelectableStockAction } from "./selection";
import { loadStockSyncSnapshot } from "./snapshot";
import type { PlanAction } from "./types";

type Report = { id: string; dealerId: string; bindingId: string; fingerprint: string; plan: unknown };

// Caller holds the binding/stock locks. A stale sibling stays stale: external edits
// must never be blessed just because an unrelated, authorised batch completed.
export async function advanceSiblingSnapshots(tx: Prisma.TransactionClient, parent: Report, before: FingerprintSnapshot,
  after: FingerprintSnapshot, written: PlanAction[], completedId?: string) {
  const ids = readQueuedReviewBatches(parent.plan).map(batch => batch.reportId).filter(id => id !== completedId);
  if (!ids.length) return;
  const siblings = await tx.dealerStockSyncReport.findMany({ where: {
    id: { in: ids }, dealerId: parent.dealerId, bindingId: parent.bindingId, status: "APPROVED",
  } });
  for (const sibling of siblings) {
    const actions = readPlanActions(sibling.plan);
    if (!actions || selectionParent(sibling.plan) !== parent.id || written.some(row => actions.some(item => sharesStockRow(row, item)))) continue;
    if (!matchesStockFingerprint({ ...before, actions }, selectionStockFingerprint(sibling.plan, sibling.fingerprint))) continue;
    const plan = { ...planAfterCorrection(sibling.plan, actions), stockFingerprint: fingerprintSnapshot({ ...after, actions }) };
    await tx.dealerStockSyncReport.update({ where: { id: sibling.id }, data: { plan: plan as unknown as Prisma.InputJsonValue } });
  }
}

export async function completeSelectionBatch(tx: Prisma.TransactionClient, child: Report, before: FingerprintSnapshot) {
  const parentId = selectionParent(child.plan);
  if (!parentId) return;
  const parent = await tx.dealerStockSyncReport.findUnique({ where: { id: parentId } });
  if (!parent || parent.dealerId !== child.dealerId || parent.bindingId !== child.bindingId || !["PENDING_REVIEW", "SUPERSEDED"].includes(parent.status)) return;
  const actions = readPlanActions(parent.plan);
  const batches = readQueuedReviewBatches(parent.plan);
  if (!actions || !batches.some(batch => batch.reportId === child.id)) throw new Error("Review batch no longer belongs to this report.");
  const after = await loadStockSyncSnapshot(parent.dealerId, actions, tx);
  if (!after) throw new Error("Stock review could not be refreshed.");
  await advanceSiblingSnapshots(tx, parent, before, after, before.actions, child.id);
  const remaining = batches.filter(batch => batch.reportId !== child.id);
  const parentWasCurrent = matchesStockFingerprint({ ...before, actions }, parent.fingerprint);
  const plan = { ...planAfterCorrection(parent.plan, actions), queuedReviewBatches: remaining };
  await tx.dealerStockSyncReport.update({ where: { id: parent.id }, data: {
    plan: plan as unknown as Prisma.InputJsonValue,
    ...(parentWasCurrent ? { fingerprint: fingerprintSnapshot(after) } : {}),
    ...(parent.status === "PENDING_REVIEW" && !remaining.length && !actions.some(isSelectableStockAction) ? { status: "APPLIED", appliedAt: new Date() } : {}),
  } });
}

/** Read an approval and the stock it fences at one instant, including disjoint draft writes. */
export async function loadSelectionBatchForApply(report: Report & { approvedById: string | null }, actions: PlanAction[]) {
  return db.$transaction(async tx => {
    const current = await tx.dealerStockSyncReport.findUnique({ where: { id: report.id } });
    if (!current || current.status !== "APPROVED" || current.fingerprint !== report.fingerprint ||
      current.approvedById !== report.approvedById || current.dealerId !== report.dealerId || current.bindingId !== report.bindingId) return null;
    const snapshot = await loadStockSyncSnapshot(current.dealerId, actions, tx);
    return snapshot && matchesStockFingerprint(snapshot, selectionStockFingerprint(current.plan, current.fingerprint)) ? snapshot : null;
  }, { isolationLevel: "RepeatableRead" });
}
