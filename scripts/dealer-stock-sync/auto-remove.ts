import type { Prisma } from "@prisma/client";
import type { FingerprintSnapshot } from "../../lib/dealer-stock-sync/fingerprint";
import { STOCK_REMOVAL_NOTE, STOCK_SOLD_NOTE, type StockSyncPlan } from "../../lib/dealer-stock-sync/types";
import { takeDownManagedListing } from "./take-down";

// Called only inside the fenced scrape transaction after all sources pass completeness checks.
export async function removeMissingStock(
  tx: Prisma.TransactionClient,
  snapshot: FingerprintSnapshot,
  plan: StockSyncPlan,
  job: { id: string; createdById: string | null },
) {
  const removals = plan.actions.filter(action => action.kind === "unpublish");
  if (!removals.length) return false;
  const seen = new Set(plan.patches.filter(p => p.lastSeenRunId === job.id).map(p => p.listingId));
  const ids = new Set<string>();
  for (const action of removals) {
    const listing = snapshot.listings.find(row => row.id === action.listingId);
    const patch = plan.patches.find(row => row.sourceIdentityKey === action.sourceIdentityKey);
    const sold = action.reason === "source-sold";
    if (!listing || listing.userId !== snapshot.dealer.userId || listing.status !== "LIVE" ||
        listing.lifecycleRevision !== action.lifecycleRevision || listing.soldAt || listing.previewPackId ||
        listing.openRevision || action.stockDraft || ids.has(listing.id) || patch?.listingId !== listing.id ||
        (sold ? patch.lastSeenRunId !== job.id : patch.lastAbsenceRunId !== job.id || seen.has(listing.id))) {
      throw new Error("Ambiguous dealer stock removal");
    }
    ids.add(listing.id);
  }
  for (const action of removals) {
    const notes = action.reason === "source-sold" ? STOCK_SOLD_NOTE : STOCK_REMOVAL_NOTE;
    await takeDownManagedListing(tx, { listingId: action.listingId, expectedRevision: action.lifecycleRevision,
      actorId: job.createdById, notes });
    await tx.dealerStockSyncAudit.create({ data: { jobId: job.id, actorId: job.createdById,
      action: "scrape-auto-remove", before: { listingId: action.listingId, status: "LIVE", sourceIdentityKey: action.sourceIdentityKey },
      after: { status: "TAKEN_DOWN", reason: action.reason ?? "absent" } } });
  }
  return true;
}
