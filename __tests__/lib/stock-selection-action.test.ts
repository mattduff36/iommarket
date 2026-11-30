import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ role: vi.fn(), load: vi.fn(), fingerprint: vi.fn(), transfer: vi.fn(), enqueue: vi.fn(), notify: vi.fn(), transaction: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requireRole: mocks.role }));
vi.mock("@/lib/db", () => ({ db: { $transaction: mocks.transaction } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/deployment/dealer-stock-sync", () => ({ getDealerStockSyncAvailability: () => ({ enabled: true }) }));
vi.mock("@/lib/dealer-stock-sync/snapshot", () => ({ loadStockSyncSnapshot: mocks.load }));
vi.mock("@/lib/dealer-stock-sync/fingerprint", () => ({
  fingerprintSnapshot: mocks.fingerprint,
  matchesStockFingerprint: (snapshot: unknown, saved: string) => mocks.fingerprint(snapshot) === saved,
}));
vi.mock("@/lib/dealer-stock-sync/draft-transfer", () => ({ transferStockDrafts: mocks.transfer }));
vi.mock("@/lib/dealer-stock-sync/enqueue", () => ({ enqueueApplyJob: mocks.enqueue }));
vi.mock("@/lib/email/draft-listing-notifications", () => ({ notifyReceivedDraftListings: mocks.notify }));
vi.mock("@/lib/monitoring", () => ({ captureException: vi.fn().mockResolvedValue(undefined) }));
import { reviewDealerStockSelection } from "@/actions/admin/dealer-stock-selection";
const fingerprint = "a".repeat(64);
const actions = [{ kind: "create", sourceIdentityKey: "new", listingId: null }, { kind: "blocked", sourceIdentityKey: "blocked", listingId: null, section: "new", reason: "missing-price" }];
const report = () => ({ id: "report", bindingId: "binding", dealerId: "dealer", status: "PENDING_REVIEW", fingerprint, plan: { actions } });
const tx = { $queryRaw: vi.fn(), dealerStockSyncReport: { findUnique: vi.fn(), updateMany: vi.fn(), create: vi.fn() }, dealerStockSyncJob: { findFirst: vi.fn() }, dealerStockSyncAudit: { create: vi.fn() } };
const run = (operation: "approve" | "remove" | "reject" | "draft", actionIndexes = [0]) => reviewDealerStockSelection({ reportId: "report", fingerprint, operation, actionIndexes });
beforeEach(() => {
  vi.clearAllMocks(); mocks.role.mockResolvedValue({ id: "admin" });
  mocks.transaction.mockImplementation(async fn => fn(tx));
  tx.dealerStockSyncReport.findUnique.mockResolvedValue(report());
  tx.dealerStockSyncReport.updateMany.mockResolvedValue({ count: 1 });
  tx.dealerStockSyncJob.findFirst.mockResolvedValue(null);
  tx.dealerStockSyncAudit.create.mockResolvedValue({ id: "audit" });
  mocks.load.mockResolvedValue({ dealer: { id: "dealer", userId: "owner", role: "DEALER" }, binding: { id: "binding", registryKey: "dw-cars" }, identities: [], activeListingCount: 0, listingCap: 10, listings: [], actions });
  tx.dealerStockSyncReport.create.mockResolvedValue({ id: "child" });
  mocks.fingerprint.mockReturnValue(fingerprint); mocks.enqueue.mockResolvedValue({ id: "job" });
  mocks.transfer.mockResolvedValue([{ listingId: "draft", revisionId: null }]); mocks.notify.mockResolvedValue(undefined);
});
describe("selected stock review mutations", () => {
  it("records server-generated comparison evidence alongside the selection in the same transaction", async () => {
    const blocked = { ...actions[1], sourceIdentityKey: "sourceVehicleId:abc", review: {
      displayTitle: "Ford Focus", flags: [], pricePence: null, mileage: 100, year: 2020, categorySlug: "car",
      sourceUrl: null, safePhotoUrls: [], availability: "available", provenance: [], sourceHash: "document",
      capturedAt: "2026-11-08", coverageWarning: null, capacityWarning: null,
      sourceSignature: { version: 1, digest: "b".repeat(64) },
    } };
    const rows = [actions[0], blocked];
    tx.dealerStockSyncReport.findUnique.mockResolvedValue({ ...report(), plan: { actions: rows } });
    mocks.load.mockResolvedValue({ dealer: { id: "dealer", userId: "owner", role: "DEALER" }, binding: { id: "binding", registryKey: "dw-cars" }, identities: [], activeListingCount: 0, listingCap: 10, listings: [], actions: rows });
    expect(await run("reject", [1])).toHaveProperty("data.count", 1);
    expect(tx.dealerStockSyncAudit.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      action: "review-selection-reject", before: expect.objectContaining({ actions: [blocked], blockedDismissals: {
        version: 1, dealerId: "dealer", bindingId: "binding", registryKey: "dw-cars",
        entries: [{ sourceIdentityKey: "sourceVehicleId:abc", signature: expect.stringMatching(/^[a-f0-9]{64}$/) }],
      } }),
    }) });
    expect(tx.dealerStockSyncReport.updateMany.mock.calls[0][0].data.plan.actions).toEqual([actions[0]]);
  });
  it("gives an explicit smaller-batch message for more than 100 drafts", async () => {
    expect(await run("draft", Array.from({ length: 101 }, (_, index) => index))).toHaveProperty("error", expect.stringContaining("100"));
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
  it.each(["approve", "reject"] as const)("accepts %s for more than 100 rows", async operation => {
    const rows = Array.from({ length: 150 }, (_, index) => ({ ...actions[0], sourceIdentityKey: String(index) }));
    tx.dealerStockSyncReport.findUnique.mockResolvedValue({ ...report(), plan: { actions: rows } });
    mocks.load.mockResolvedValue({ ...(await mocks.load()), listingCap: 150 });
    expect(await run(operation, rows.map((_, index) => index))).toHaveProperty("data.count", 150);
  });
  it("queues explicitly selected removals and preserves other review items", async () => {
    const removal = { kind: "unpublish", sourceIdentityKey: "missing", listingId: "live", absenceCount: 2, lifecycleRevision: 1 };
    tx.dealerStockSyncReport.findUnique.mockResolvedValue({ ...report(), plan: { actions: [removal, ...actions] } });
    expect(await run("remove")).toHaveProperty("data.jobId", "job");
    expect(tx.dealerStockSyncReport.updateMany.mock.calls[0][0].data).toMatchObject({ status: "PENDING_REVIEW", plan: { actions, queuedReviewBatches: [{ reportId: "child", actions: [removal] }] } });
    expect(mocks.enqueue).toHaveBeenCalledWith(tx, expect.objectContaining({ reviewSelection: true }));
    expect(mocks.transfer).not.toHaveBeenCalled();
  });
  it("rejects additions and blocked items submitted as removals", async () => {
    expect(await run("remove", [0, 1])).toHaveProperty("error", expect.stringContaining("only suggested removals"));
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(tx.dealerStockSyncReport.updateMany).not.toHaveBeenCalled();
  });
  it("requires administrator authorization before touching a report", async () => {
    mocks.role.mockRejectedValue(new Error("Forbidden"));
    await expect(run("approve")).rejects.toThrow("Forbidden");
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
  it("retires a stale review without writing listings or touching an independent batch", async () => {
    mocks.fingerprint.mockReturnValue("changed");
    expect(await run("draft")).toHaveProperty("error", expect.stringContaining("Run a new stock check"));
    expect(mocks.transfer).not.toHaveBeenCalled();
    expect(tx.dealerStockSyncReport.updateMany).toHaveBeenCalledWith({ where: { id: "report", status: "PENDING_REVIEW", fingerprint },
      data: expect.objectContaining({ status: "SUPERSEDED", plan: expect.objectContaining({ staleReview: true }) }) });
    expect(tx.dealerStockSyncAudit.create).toHaveBeenCalledWith({ data: expect.objectContaining({ reportId: "report", action: "review-selection-stale" }) });
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });
  it("queues only selected eligible actions and durably keeps the remainder", async () => {
    expect(await run("approve")).toHaveProperty("data.jobId", "job");
    expect(tx.dealerStockSyncReport.updateMany.mock.calls[0][0].data).toMatchObject({ status: "PENDING_REVIEW", plan: { actions: [actions[1]], queuedReviewBatches: [{ reportId: "child", actions: [actions[0]] }] } });
    expect(mocks.enqueue).toHaveBeenCalledWith(tx, expect.objectContaining({ reviewSelection: true }));
  });
  it("remaps a concurrent request to the untouched row, but rejects a repeated selection", async () => {
    const nextFingerprint = "b".repeat(64);
    const batch = { jobId: "job", reportId: "child", operation: "approve", actions: [actions[0]] };
    tx.dealerStockSyncReport.findUnique.mockResolvedValue({ ...report(), fingerprint: nextFingerprint,
      plan: { actions: [actions[1]], queuedReviewBatches: [batch], selectionKeys: [`${fingerprint}:1`] } });
    mocks.fingerprint.mockReturnValue(nextFingerprint);
    const submit = (index: number) => reviewDealerStockSelection({ reportId: "report", fingerprint,
      operation: "reject", actionIndexes: [index], selectionKeys: [`${fingerprint}:${index}`] });
    expect(await submit(0)).toHaveProperty("error");
    expect(await submit(1)).toHaveProperty("data.count", 1);
    expect(tx.dealerStockSyncJob.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      OR: [{ kind: "SCRAPE" }, { reportId: null }, { reportId: { notIn: ["child"] } }],
    }) }));
    expect(tx.dealerStockSyncReport.updateMany.mock.calls[0][0].data).toMatchObject({ status: "PENDING_REVIEW",
      plan: { actions: [], queuedReviewBatches: [batch] } });
  });
  it("retries a serialization loser with the same row keys after another batch has claimed different rows", async () => {
    mocks.transaction.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("Serialization conflict", {
      code: "P2034", clientVersion: "test",
    }));
    const next = "b".repeat(64);
    tx.dealerStockSyncReport.findUnique.mockResolvedValue({ ...report(), fingerprint: next, plan: {
      actions: [actions[1]], selectionKeys: [`${fingerprint}:1`], queuedReviewBatches: [
        { jobId: "job", reportId: "child", operation: "approve", actions: [actions[0]] },
      ],
    } });
    mocks.fingerprint.mockReturnValue(next);
    const result = await reviewDealerStockSelection({ reportId: "report", fingerprint, operation: "reject",
      actionIndexes: [1], selectionKeys: [`${fingerprint}:1`] });
    expect(result).toHaveProperty("data.count", 1);
    expect(mocks.transaction).toHaveBeenCalledTimes(2);
    expect(tx.dealerStockSyncAudit.create).toHaveBeenCalledTimes(1);
    expect(tx.dealerStockSyncReport.updateMany.mock.calls[0][0].data.plan).toMatchObject({
      actions: [], queuedReviewBatches: [{ reportId: "child" }],
    });
  });
  it("rejects only the selection, keeping unselected work pending", async () => {
    await run("reject", [1]);
    expect(tx.dealerStockSyncReport.updateMany.mock.calls[0][0].data).toMatchObject({ status: "PENDING_REVIEW", plan: { actions: [actions[0]] } });
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(tx.dealerStockSyncAudit.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      action: "review-selection-reject",
      before: expect.objectContaining({ actions: [actions[1]], blockedDismissals: {
        version: 1, dealerId: "dealer", bindingId: "binding", registryKey: "dw-cars",
        entries: [{ sourceIdentityKey: "blocked", signature: null }],
      } }),
    }) });
  });
  it("blocks overlapping jobs and blocked approvals", async () => {
    expect(await run("approve", [1])).toHaveProperty("error");
    tx.dealerStockSyncJob.findFirst.mockResolvedValue({ id: "busy" });
    expect(await run("reject")).toHaveProperty("error");
    expect(tx.dealerStockSyncReport.updateMany).not.toHaveBeenCalled();
  });
  it("does not notify when the report write fence is lost", async () => {
    tx.dealerStockSyncReport.updateMany.mockResolvedValue({ count: 0 });
    expect(await run("draft")).toHaveProperty("error");
    expect(mocks.notify).not.toHaveBeenCalled();
  });
  it("preserves the dealer listing allowance when creating received drafts", async () => {
    mocks.load.mockResolvedValue({ dealer: { id: "dealer", userId: "owner", role: "DEALER" }, binding: { id: "binding" }, activeListingCount: 10, listingCap: 10, listings: [], actions });
    expect(await run("draft")).toHaveProperty("error", expect.stringContaining("allowance"));
    expect(mocks.transfer).not.toHaveBeenCalled();
  });
  it("reports successful draft commit even when notification fails", async () => {
    mocks.notify.mockRejectedValue(new Error("offline"));
    const result = await run("draft");
    expect(result).toHaveProperty("data.deliveryKey", "audit"); expect(result).toHaveProperty("warning");
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ deliveryKey: "audit", userId: "owner", count: 1 }));
    expect(mocks.load).toHaveBeenCalledTimes(2);
  });
});
