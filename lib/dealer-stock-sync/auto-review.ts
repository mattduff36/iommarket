import type { Prisma } from "@prisma/client";
import type { GallerySummary } from "./gallery";
import { automaticScan } from "./auto-scope";
import { isApprovableStockAction, isSelectableStockAction, MAX_STOCK_REVIEW_SELECTION } from "./selection";
import { saveStockSelection } from "./save-selection";
import type { PlanAction } from "./types";

export function photoDecision(row: GallerySummary) {
  const warning = row.protected;
  if (!warning || row.paused) return;
  if (/^(Incomplete gallery|Photo transfer failed)/.test(warning) && row.added > 0) return "append";
  if (!row.after) return;
  if (/^(Manual photos|Empty gallery|The stock feed supplied no vehicle page|Existing gallery above plan|Ambiguous duplicates|Incomplete gallery)/.test(warning)) return "keep";
  if (warning === "Photo transfer failed" && row.issues?.length &&
      row.issues.every(issue => /placeholder instead|missing from the dealer|denied access|exceeds the file size|photo link redirects/i.test(issue))) return "keep";
}

// Inside the successful SCRAPE transaction, before releasing its binding lock.
export async function autoReview(
  tx: Prisma.TransactionClient,
  job: { id: string; createdById: string | null; payload: unknown },
  saved: { report: { id: string }; fingerprint: string; actions: PlanAction[] },
  galleries: GallerySummary[] = [],
) {
  if (!job.createdById || !automaticScan(job.payload)) return;
  const actorId = job.createdById;
  if (!await tx.user.findFirst({ where: { id: actorId, role: "ADMIN", disabledAt: null, deletedAt: null }, select: { id: true } })) return;
  const reportId = saved.report.id;
  const resolved: {index: number; decision: string; warning: string; issues?: string[]}[] = [];
  const photos = galleries.map((row, index) => {
    const decision = photoDecision(row);
    if (!decision) return row;
    // The gallery writer has already committed verified partial additions.
    const { protected: warning, issues, ...rest } = row;
    resolved.push({ index, decision, warning: warning!, ...(issues && { issues }) });
    return { ...rest, resolution: decision };
  });
  if (resolved.length) {
    await tx.dealerStockSyncReport.update({ where: { id: reportId }, data: {
      plan: { actions: saved.actions, galleries: photos } as unknown as Prisma.InputJsonValue,
    } });
    await tx.dealerStockSyncAudit.create({ data: { reportId, jobId: job.id, actorId,
      action: "auto-photo-review", before: {}, after: { resolved } } });
  }

  let { actions, fingerprint } = saved;
  if (actions.length > MAX_STOCK_REVIEW_SELECTION) return;
  for (const operation of ["reject", "approve"] as const) {
    const selected = actions.flatMap((row, index) => {
      const eligible = operation === "approve" ? isApprovableStockAction(row) :
        isSelectableStockAction(row) && (row.kind === "blocked" || row.kind === "conflict");
      return eligible ? [index] : [];
    });
    if (!selected.length) continue;
    const result = await saveStockSelection(tx, actorId, { reportId, fingerprint, operation, actionIndexes: selected }, job.id);
    if (!result.data) {
      await tx.dealerStockSyncAudit.create({ data: { reportId, jobId: job.id, actorId,
        action: "auto-review-skipped", before: {}, after: { operation, reason: result.error } } });
      return;
    }
    fingerprint = result.data.fingerprint;
    const removed = new Set(selected);
    actions = actions.filter((_, index) => !removed.has(index));
  }
}
