import type { Prisma } from "@prisma/client";
import { describe, it, expect, vi } from "vitest";
import { fingerprintSnapshot, matchesStockFingerprint, type FingerprintSnapshot } from "@/lib/dealer-stock-sync/fingerprint";
import { completeSelectionBatch } from "@/lib/dealer-stock-sync/selection-batch-store";
import { selectionStockFingerprint } from "@/lib/dealer-stock-sync/selection-batches";
import type { PlanAction } from "@/lib/dealer-stock-sync/types";

const state = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("@/lib/dealer-stock-sync/snapshot", () => ({ loadStockSyncSnapshot: state.load }));

const row = (key: string): PlanAction => ({ kind: "create", sourceIdentityKey: key, listingId: null, title: key,
  pricePence: 100_000, categorySlug: "car", description: key, attributes: {}, ownedImages: [], changes: [] });
const a = row("car-a"), b = row("car-b"), c = row("car-c");
const before: FingerprintSnapshot = {
  dealer: { id: "dealer", userId: "owner", regionId: "region", tier: "PRO", role: "DEALER", isAdminPreview: false, disabledAt: null, deletedAt: null },
  binding: { id: "binding", registryKey: "test", enabled: true, verifiedAt: "2026-11-30" },
  activeListingCount: 1, listingCap: 100, listings: [], identities: [], actions: [a],
};
const fingerprint = (stock: FingerprintSnapshot, actions: PlanAction[]) => fingerprintSnapshot({ ...stock, actions });

function arrange() {
  const after = { ...before, activeListingCount: 2, actions: [c] };
  state.load.mockResolvedValue(after);
  const frozenB = fingerprint(before, [b]);
  const parent = { id: "root", dealerId: "dealer", bindingId: "binding", status: "PENDING_REVIEW", fingerprint: fingerprint(before, [c]),
    plan: { actions: [c], queuedReviewBatches: [
      { reportId: "a", jobId: "1", operation: "approve", actions: [a] },
      { reportId: "b", jobId: "2", operation: "approve", actions: [b] },
    ] } };
  const child = { id: "a", dealerId: "dealer", bindingId: "binding", fingerprint: fingerprint(before, [a]), plan: { actions: [a], selectionParentId: "root" } };
  const sibling = { ...child, id: "b", fingerprint: frozenB, plan: { actions: [b], selectionParentId: "root" } };
  const update = vi.fn().mockResolvedValue({});
  const tx = { dealerStockSyncReport: { findUnique: vi.fn().mockResolvedValue(parent), findMany: vi.fn().mockResolvedValue([sibling]), update } } as unknown as Prisma.TransactionClient;
  return { parent, sibling, child, tx, after, update, frozenB };
}

describe("ordered disjoint stock batches", () => {
  it("advances the next batch and editable remainder after the first write while keeping the queued job identity", async () => {
    const { child, tx, after, update, frozenB } = arrange();
    await completeSelectionBatch(tx, child, before);
    const next = update.mock.calls[0]![0];
    expect(next.where).toEqual({ id: "b" });
    expect(next.data).not.toHaveProperty("fingerprint");
    expect(matchesStockFingerprint({ ...after, actions: [b] }, selectionStockFingerprint(next.data.plan, frozenB))).toBe(true);
    expect(matchesStockFingerprint({ ...after, actions: [b], activeListingCount: 8 }, selectionStockFingerprint(next.data.plan, frozenB))).toBe(false);
    expect(update.mock.calls[1]![0].data).toMatchObject({ fingerprint: fingerprint(after, [c]), plan: { actions: [c],
      queuedReviewBatches: [{ reportId: "b", jobId: "2" }] } });
  });
  it("does not adopt unrelated stock edits that predated the first commit", async () => {
    const { child, tx, update } = arrange();
    await completeSelectionBatch(tx, child, { ...before, activeListingCount: 5 });
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0]![0].where.id).toBe("root");
    expect(update.mock.calls[0]![0].data).not.toHaveProperty("fingerprint");
  });
  it("does not advance a sibling that addresses the same underlying listing", async () => {
    const { child, tx, update, sibling } = arrange();
    sibling.plan.actions = [a];
    sibling.fingerprint = fingerprint(before, [a]);
    await completeSelectionBatch(tx, child, before);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0]![0].where.id).toBe("root");
  });
});
