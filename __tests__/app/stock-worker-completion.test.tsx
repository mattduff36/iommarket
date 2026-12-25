import { describe, expect, it } from "vitest";
import { dealerRunRows, stockJobFinished, stockJobOutcome } from "@/app/(admin)/admin/stock-reviews/worker-completion";
import { stockReviewListingCount } from "@/app/(admin)/admin/stock-reviews/worker-review-summary";
const job = (id: string, status: string) => ({ id, dealerName: id, status, kind: "SCRAPE", startedAt: null });
describe("report-backed review counts", () => {
  const row = (kind: string, sourceIdentityKey: string | null = null, listingId: string | null = null) => ({ kind, sourceIdentityKey, listingId });
  it("counts distinct visible review work across both groups, including drafts and unidentified rows", () => {
    expect(stockReviewListingCount({ actions: [
      row("create", "new"), row("update", "changed", "listing"),
      { ...row("blocked", "blocked"), reason: "missing-region", section: "new" },
      { ...row("conflict", "conflict"), reason: "dealer-edited" },
      row("missing_once", "missing"), row("unpublish", "gone"),
      { ...row("unchanged", "draft"), stockDraft: { state: "dealer", listingId: "draft-listing", sourceIdentityKey: "draft" } },
      row("create"), row("create"),
    ], pendingReviewActions: [
      row("update", "changed", "listing"), row("update", "alias", "listing"), row("create", "alias"),
      { ...row("blocked", "blocked"), reason: "missing-region", section: "new" },
    ] })).toBe(9);
  });
  it("merges listing/source aliases even when a later row connects earlier groups", () => {
    expect(stockReviewListingCount({ actions: [row("update", null, "listing"), row("create", "source")],
      pendingReviewActions: [row("update", "source", "listing")] })).toBe(1);
  });
  it("excludes unchanged and sold work using every existing sold marker", () => {
    expect(stockReviewListingCount({ actions: [
      row("unchanged", "same"),
      { ...row("update", "sold"), review: { availability: "sold", flags: [] } },
      { ...row("create", "flagged"), review: { availability: "available", flags: ["sold-exclude-from-live-import"] } },
      ...["sold", "source-sold", "sold-preserved", "sold-exclude-from-live-import"].map(reason => ({ ...row("blocked", reason), reason, section: "other" })),
    ] })).toBe(0);
    expect(stockReviewListingCount({ actions: [] })).toBe(0);
  });
  it.each([undefined, null, {}, { actions: null }, { actions: [], pendingReviewActions: {} },
    { actions: [null] }, { actions: [{ kind: "future" }] }, { actions: [{ kind: "unchanged", listingId: 123 }] },
    { actions: [{ kind: "update", review: { availability: "available" } }] },
    { actions: [{ kind: "unchanged", stockDraft: {} }] },
  ])("keeps malformed or absent evidence unknown: %j", plan => {
    expect(stockReviewListingCount(plan)).toBeNull();
  });
});

describe("completion summaries", () => {
  it.each([
    { status: "FAILED", reportStatus: "PENDING_REVIEW", expected: "task failed — check the saved result" },
    { status: "CANCELLED", reportStatus: "PENDING_REVIEW", expected: "task cancelled" },
    { status: "SUCCEEDED", reportStatus: "FAILED", expected: "task failed — check the saved result" },
    { status: "SUCCEEDED", reportStatus: "APPLIED", expected: "finished — stock update applied" },
    { status: "SUCCEEDED", reportStatus: "APPROVED", expected: "finished — report approved, awaiting application" },
  ])("retains truthful $status/$reportStatus precedence", async ({ status, reportStatus, expected }) => {
    const base = { ...job("Dealer", "LEASED"), reportStatus, reviewListingCount: 0 };
    expect(stockJobOutcome({ ...base, status })).toBe(`Dealer: ${expected}`);
  });
  it("does not apply scan summaries to apply jobs or missing reports", () => {
    expect(stockJobOutcome({ ...job("Dealer", "SUCCEEDED"), kind: "APPLY", reportStatus: "PENDING_REVIEW", reviewListingCount: 1 })).toBe("Dealer: Success - check the saved result");
    expect(stockJobOutcome({ ...job("Dealer", "SUCCEEDED"), reviewListingCount: 0 })).toBe("Dealer: finished — check the saved result");
  });
  it.each([-1, 1.5, NaN])("keeps invalid count %s unknown", reviewListingCount => {
    expect(stockJobOutcome({ ...job("Dealer", "SUCCEEDED"), reportStatus: "PENDING_REVIEW", reviewListingCount })).toBe("Dealer: Success - check the saved result");
  });
  it.each([null, undefined])("does not infer no changes from pending status without count evidence (%s)", reviewListingCount => {
    expect(stockJobOutcome({ ...job("Dealer", "SUCCEEDED"), reportStatus: "PENDING_REVIEW", reviewListingCount })).toBe("Dealer: Success - check the saved result");
    expect(stockJobOutcome({ ...job("Dealer", "SUCCEEDED"), reviewListingCount })).toBe("Dealer: finished — check the saved result");
  });
});

it("keeps one dealer row through publication alongside the next scan", () => {
  const first = { ...job("a", "SUCCEEDED"), autoApplyId: "apply" };
  const second = { ...job("b", "LEASED"), autoApplyId: "apply2" };
  const rows = (status: string) => dealerRunRows([first, second, { ...job("apply", status), kind: "APPLY" }]);
  expect(rows("LEASED")).toHaveLength(2);
  expect(rows("QUEUED").some(stockJobFinished)).toBe(false);
  expect(rows("LEASED")[0]).toMatchObject({ scanStatus: "SUCCEEDED", applyStatus: "LEASED" });
  expect(rows("SUCCEEDED").filter(stockJobFinished)).toHaveLength(1);
  expect(stockJobOutcome(rows("FAILED")[0])).toContain("failed");
});
