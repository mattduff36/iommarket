/* @vitest-environment node */
import { expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { autoReview, photoDecision } from "@/lib/dealer-stock-sync/auto-review";
import { autoApplyId, withAutoScope } from "@/lib/dealer-stock-sync/auto-scope";
import { enqueueScrapeJob } from "@/lib/dealer-stock-sync/enqueue";
import { fingerprintSnapshot, type FingerprintSnapshot } from "@/lib/dealer-stock-sync/fingerprint";
import type { PlanAction } from "@/lib/dealer-stock-sync/types";
import type { GallerySummary } from "@/lib/dealer-stock-sync/gallery";

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/dealer-stock-sync/snapshot", () => ({
  loadStockSyncSnapshot: async (_: string, actions: PlanAction[]) => ({ ...snapshot, actions }),
}));
const snapshot = {
  dealer: { id: "dealer", userId: "user", role: "DEALER" }, binding: { id: "binding", registryKey: "dealer" },
  activeListingCount: 1, listingCap: 10, listings: [], identities: [], actions: [],
} as unknown as FingerprintSnapshot;
const job = { id: "scan12345", createdById: "admin", payload: { trigger: "ondemand", autoReview: true } };
const actions = [
  { kind: "blocked", reason: "missing-price", sourceIdentityKey: "a" },
  { kind: "create", sourceIdentityKey: "b" },
  { kind: "conflict", reason: "dealer-edited", sourceIdentityKey: "c" },
  { kind: "unpublish", sourceIdentityKey: "d" },
  { kind: "blocked", reason: "sold", sourceIdentityKey: "e" },
  { kind: "update", sourceIdentityKey: "f" },
] as PlanAction[];
const saved = { report: { id: "report" }, fingerprint: fingerprintSnapshot({ ...snapshot, actions }), actions };
const gallery = { after: 4, added: 0, protected: "Manual photos or unknown ownership" } as GallerySummary;
function setup() {
  const report = { id: "report", bindingId: "binding", dealerId: "dealer", status: "PENDING_REVIEW",
    fingerprint: saved.fingerprint, plan: { actions, galleries: [gallery] } };
  const tx = {
    $queryRaw: vi.fn(), user: { findFirst: vi.fn().mockResolvedValue({ id: "admin" }) },
    dealerStockSyncJob: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn(async ({ data }) => data) },
    dealerStockSyncReport: {
      findUnique: vi.fn(async () => structuredClone(report)), update: vi.fn(async ({ data }) => Object.assign(report, data)),
      updateMany: vi.fn(async ({ data }) => { Object.assign(report, data); return { count: 1 }; }),
      create: vi.fn().mockResolvedValue({ id: "child" }),
    },
    dealerStockSyncAudit: { create: vi.fn().mockResolvedValue({ id: "audit" }) },
  };
  return { tx, report, client: tx as unknown as Prisma.TransactionClient };
}

it("persists the opt-in and reserves only the selected scan's follow-up", async () => {
  const { tx, client } = setup();
  await enqueueScrapeJob(client, { now: new Date(), createdById: "admin", autoReview: true,
    binding: { id: "binding", dealerId: "dealer", registryKey: "dealer", verifiedAt: new Date(), enabled: true,
      dealer: { role: "DEALER", isAdminPreview: false, disabledAt: null, deletedAt: null } } });
  expect(autoApplyId(job.id)).toMatch(/^c[a-z0-9]{24,32}$/);
  const payload = tx.dealerStockSyncJob.create.mock.calls[0][0].data.payload;
  expect(withAutoScope([job.id, "manual123"], [{ id: job.id, payload }, { id: "manual123", payload: {} }, { id: "unrelated", payload }]))
    .toEqual([job.id, "manual123", autoApplyId(job.id)]);
});

it("runs the real selection writer twice, preserving removals and sold rows and scoping APPLY to the launch", async () => {
  const { tx, client, report } = setup();
  await autoReview(client, job, saved, [gallery]);
  expect(report.plan.galleries).toEqual([{ after: 4, added: 0, resolution: "keep" }]);
  expect(report.plan.actions).toEqual([actions[3], actions[4]]);
  expect(tx.dealerStockSyncAudit.create.mock.calls.map(([{ data }]) => data.action))
    .toEqual(["auto-photo-review", "review-selection-reject", "review-selection-approve"]);
  expect(tx.dealerStockSyncReport.create).toHaveBeenCalledWith(expect.objectContaining({
    data: expect.objectContaining({ approvedById: "admin", plan: { actions: [actions[1], actions[5]], selectionParentId: "report" } }),
  }));
  expect(tx.dealerStockSyncJob.create.mock.calls[0][0].data).toMatchObject({
    id: autoApplyId(job.id), kind: "APPLY", createdById: "admin", reportId: "child", status: "QUEUED",
  });
});

it("leaves manual scans, revoked admins and busy dealers alone", async () => {
  const { client, tx } = setup();
  await autoReview(client, { ...job, payload: {} }, saved);
  expect(tx.user.findFirst).not.toHaveBeenCalled();
  tx.user.findFirst.mockResolvedValueOnce(null);
  await autoReview(client, job, saved);
  tx.dealerStockSyncJob.findFirst.mockResolvedValue({ id: "another" });
  await autoReview(client, job, saved);
  expect(tx.dealerStockSyncReport.updateMany).not.toHaveBeenCalled();
  expect(tx.dealerStockSyncJob.create).not.toHaveBeenCalled();
});

it("retains protected photos, acknowledges verified additions and leaves unresolved warnings visible", () => {
  expect(photoDecision(gallery)).toBe("keep");
  expect(photoDecision({ ...gallery, protected: "Incomplete gallery", added: 2 })).toBe("append");
  expect(photoDecision({ ...gallery, paused: true })).toBeUndefined();
  expect(photoDecision({ ...gallery, after: 0 })).toBeUndefined();
  expect(photoDecision({ ...gallery, protected: "Listing changed during scan" })).toBeUndefined();
  expect(photoDecision({ ...gallery, protected: "Photo transfer failed", issues: ["Retry later."] })).toBeUndefined();
});
