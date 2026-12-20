// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StockReviewSnapshot } from "@/app/(admin)/admin/stock-reviews/snapshot-loader";
const mocks = vi.hoisted(() => ({ refresh: vi.fn(), dashboard: vi.fn(), command: vi.fn(), fetch: vi.fn() }));
const photoAction=vi.hoisted(()=>vi.fn());
vi.mock("@/actions/admin/stock-photos",()=>({reviewStockPhotos:photoAction}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("@/app/(admin)/admin/stock-reviews/worker-actions", () => ({ getWorkerDashboard: mocks.dashboard, commandWorker: mocks.command }));
vi.mock("@/app/(admin)/admin/stock-reviews/worker-pairing", () => ({ StockWorkerPairing: () => null }));
vi.mock("@/actions/admin/stock-result-history", () => ({ changeStockResultHistory: vi.fn() }));
vi.mock("@/actions/admin/dealer-stock-recovery", () => ({ recoverDealerStockReport: vi.fn() }));
vi.mock("@/actions/admin/dealer-stock-sync", () => ({ enqueueDealerStockScrape: vi.fn(), approveDealerStockReport: vi.fn(), rejectDealerStockReport: vi.fn() }));
vi.mock("@/actions/admin/dealer-stock-review-edit", () => ({ loadStockReviewVehicle: vi.fn(), saveStockReviewVehicle: vi.fn() }));
import { StockReviewsClient } from "@/app/(admin)/admin/stock-reviews/stock-reviews-client";
import { isStockReviewSnapshot } from "@/app/(admin)/admin/stock-reviews/snapshot-validation";
function snapshot(): StockReviewSnapshot {
  const now = Date.now();
  return {
    outstanding: [{ id: "report", dealerId: "dealer", bindingId: "binding", scrapeRunId: "scan", fingerprint: "fp", status: "PENDING_REVIEW", inventoryCount: 2, failureReason: null, applyRecovery: null, createdAt: new Date(now).toISOString(), plan: { actions: [] }, binding: { dealer: { id: "dealer", name: "Island Motors" } } }],
    recentReports: [], jobs: [], profiles: [{ id: "dealer", name: "Island Motors", logoUrl: null, tier: "PRO", isAdminPreview: false, stockSourceBinding: { verifiedAt: "2026-10-21T09:00:00.000Z" }, user: { disabledAt: null } }],
    dashboard: { ok: true, devices: [{ deviceId: "dev_test", deviceName: "Server", environment: "production", instanceId: "instance", state: "connected", online: true, lastSeenAt: new Date(now).toISOString(), activity: [], pendingCommand: null }] },
    historyEntries: [{ id: "report", kind: "report", state: "active", manageable: true }], desktopEnabled: false, now,
  };
}
beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); vi.stubGlobal("fetch", mocks.fetch); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const tick = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(15_000); }); };
describe("stock page retained snapshot", () => {
  it("keeps one open photo panel through repeated refreshes and uses the saved gallery index",async()=>{
    const initial=snapshot();
    const ok={title:"Successful update",before:1,after:2,added:1};
    const issue={title:"Missing photo",before:1,after:1,added:0,protected:"Photo transfer failed",issues:["Photo 3 · Missing (404)"],stageId:"batch",sourceCount:2};
    initial.outstanding[0].plan={actions:[],galleries:[ok,issue]};
    mocks.fetch.mockResolvedValue({ok:true,json:async()=>structuredClone(initial)});
    render(<StockReviewsClient initial={initial} query={{report:"report"}} />);
    for(let i=0;i<5;i++){
      await tick();
      expect(document.querySelectorAll("details[data-stock-kind=photos]")).toHaveLength(1);
      expect(document.querySelector("details[data-stock-kind=photos]")).toHaveAttribute("open");
      expect(screen.queryByText("Successful update")).toBeNull();
      expect(screen.getByText("Photo 3 · Missing (404)")).toBeVisible();
    }
    photoAction.mockResolvedValue({message:"Kept"});
    await act(async()=>{fireEvent.click(screen.getByRole("button",{name:"Keep current photos"}));});
    expect(photoAction).toHaveBeenCalledWith({reportId:"report",index:1,operation:"keep"});
  });
  it("offers comparison without unusable retry controls when the dealer page is missing",()=>{
    const initial=snapshot();
    initial.outstanding[0].plan={actions:[],galleries:[{title:"Tucson",before:20,after:20,added:0,
      protected:"Incomplete gallery",stageId:"batch",sourceCount:3,missingSourcePage:true}]};
    render(<StockReviewsClient initial={initial} query={{report:"report"}}/>);
    expect(screen.getByRole("button",{name:"Compare photos"})).toBeEnabled();
    expect(screen.queryByRole("button",{name:"Retry"})).toBeNull();
    expect(screen.queryByRole("button",{name:"Sync available"})).toBeNull();
  });
  it("shows the outstanding photo instead of a previously applied stock change",()=>{
    const initial=snapshot();
    initial.outstanding[0].status="APPLIED";
    initial.outstanding[0].plan={actions:[{kind:"update",listingId:"old",displayTitle:"Kona",sourceIdentityKey:"source"}],
      galleries:[{title:"i30",before:7,after:7,protected:"Incomplete gallery",added:0}]};
    render(<StockReviewsClient initial={initial} query={{report:"report"}}/>);
    expect(screen.queryByText(/applied/i)).toBeNull();
    expect(screen.queryByText(/1 actionable/)).toBeNull();
    expect(screen.getByText("i30")).toBeVisible();
    expect(screen.getByRole("button",{name:"Keep current photos"})).toBeEnabled();
  });
  it("omits photo controls entirely for a successfully updated gallery",()=>{
    const initial=snapshot();
    initial.outstanding[0].plan={actions:[],galleries:[{title:"Done",before:0,after:3,added:3}]};
    render(<StockReviewsClient initial={initial} query={{report:"report"}}/>);
    expect(screen.queryByText(/Photo synchronisation/)).toBeNull();
  });
  it("separates failed scans and falls back to Needs attention when the last error is gone",()=>{
    const initial=snapshot();
    initial.outstanding[0].status="FAILED";
    const view=render(<StockReviewsClient initial={initial} query={{history:"errors"}}/>);
    expect(screen.getAllByRole("link").filter(a=>a.textContent?.includes("(")).map(a=>a.textContent)).toEqual(["Needs attention (0)","Errors (1)","Archived (0)","Deleted (0)"]);
    fireEvent.click(screen.getByRole("button",{name:"Archive"}));
    expect(screen.getByRole("button",{name:"Confirm archive"})).toBeEnabled();
    view.unmount();
    render(<StockReviewsClient initial={snapshot()} query={{history:"errors"}}/>);
    expect(screen.queryByRole("link",{name:/Errors/})).toBeNull();
    expect(screen.getByRole("link",{name:"Needs attention (1)"})).toHaveAttribute("aria-current","page");
  });
  it("shows photo filters and keeps both approval scopes with individual history controls",()=>{
    const initial=snapshot();
    initial.outstanding[0].plan={actions:[],galleries:[{title:"Vehicle",before:2,after:2,protected:"Empty gallery"}]};
    render(<StockReviewsClient initial={initial} query={{}}/>);
    const filter=screen.getAllByRole("button",{name:/Check photos 1/})[0];
    expect(filter).toHaveAttribute("aria-pressed","false");
    fireEvent.click(filter);
    expect(filter).toHaveAttribute("aria-pressed","true");
    expect(screen.getAllByRole("button",{name:/Approve eligible/})).toHaveLength(2);
    expect(screen.queryByRole("button",{name:/Archive all|Delete all/})).toBeNull();
  });
  it("shows recovery when the old failed notification is deleted and absent from recent jobs", () => {
    const initial = snapshot();
    initial.outstanding[0] = { ...initial.outstanding[0], status: "APPROVED",
      applyRecovery: { attempt: { id: "old-failure", status: "FAILED" }, activeJob: null, retryable: true, reason: null } };
    initial.historyEntries = [
      { id: "report", kind: "report", state: "active", manageable: false },
      { id: "old-failure", kind: "job", state: "deleted", manageable: true },
    ];
    render(<StockReviewsClient initial={initial} query={{ report: "report" }} />);
    expect(screen.getByRole("button", { name: "Retry approved changes" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Run a fresh check" })).toBeEnabled();
    expect(screen.getAllByText("Apply failed").length).toBeGreaterThan(0);

    expect(screen.getByRole("button", { name: "Archive" })).toBeDisabled();
  });
  it("retains results and selection on connection failure, then updates without navigation", async () => {
    const initial = snapshot(); mocks.fetch.mockRejectedValueOnce(new TypeError("network error"));
    render(<StockReviewsClient initial={initial} query={{}} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Island Motors" }));
    await tick();
    expect(screen.getByText(/Updates paused. Showing/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Island Motors" })).toBeChecked();
    expect(screen.getByText(/2 vehicles/)).toBeInTheDocument();
    for (const button of screen.getAllByRole("button", { name: "Scan 1 dealer" })) expect(button).toBeDisabled();
    const recovered = snapshot(); recovered.outstanding[0].inventoryCount = 3;
    mocks.fetch.mockResolvedValue({ ok: true, json: async () => recovered });
    await tick();
    expect(screen.queryByText(/Updates paused. Showing/)).not.toBeInTheDocument();
    expect(screen.getByText(/3 vehicles/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Island Motors" })).toBeChecked();
    expect(mocks.refresh).not.toHaveBeenCalled(); expect(mocks.dashboard).not.toHaveBeenCalled(); expect(mocks.command).not.toHaveBeenCalled();
  });
  it("rejects malformed action and evidence data before replacing the saved results", async () => {
    const initial = snapshot(); const broken = snapshot(); broken.outstanding[0].plan = { actions: [null] };
    expect(isStockReviewSnapshot(initial)).toBe(true); expect(isStockReviewSnapshot(broken)).toBe(false);
    mocks.fetch.mockResolvedValue({ ok: true, json: async () => broken });
    render(<StockReviewsClient initial={initial} query={{}} />); await tick();
    expect(screen.getByText(/2 vehicles/)).toBeInTheDocument(); expect(screen.getByText(/Updates paused. Showing/)).toBeInTheDocument();
    broken.outstanding[0].plan = { actions: [{ kind: "unchanged", sourceIdentityKey: "car", listingId: null, review: { flags: null } }] };
    expect(isStockReviewSnapshot(broken)).toBe(false);
    const review = { displayTitle: "Car", flags: [], safePhotoUrls: [], provenance: [], sourceUrl: null, capturedAt: "now", categorySlug: "car", pricePence: 100, mileage: 1, year: 2020, availability: "available", coverageWarning: null, capacityWarning: null };
    for (const field of ["fuel", "transmission"]) {
      broken.outstanding[0].plan = { actions: [{ kind: "unchanged", sourceIdentityKey: "car", listingId: null, review: { ...review, [field]: {} } }] };
      expect(isStockReviewSnapshot(broken)).toBe(false);
    }
  });
});

it("excludes missing and unverified sources from Select all while showing their reasons", () => {
  const initial = snapshot();
  const ready = initial.profiles[0];
  initial.profiles.push(
    { ...ready, id: "missing", name: "Mannin Motors Ltd", stockSourceBinding: null },
    { ...ready, id: "unverified", name: "Motorsave ltd", stockSourceBinding: { verifiedAt: null } },
  );
  expect(isStockReviewSnapshot(initial)).toBe(true);
  render(<StockReviewsClient initial={initial} query={{}} />);
  fireEvent.click(screen.getByRole("button", { name: "Select all" }));
  expect(screen.getByText("1 selected")).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "Island Motors" })).toBeChecked();
  expect(screen.queryByRole("checkbox", { name: "Mannin Motors Ltd" })).not.toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: "Motorsave ltd" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByText("Unavailable dealers (2)"));
  expect(screen.getByText("Mannin Motors Ltd").parentElement).toHaveTextContent("Scraper not configured");
  expect(screen.getByText("Motorsave ltd").parentElement).toHaveTextContent("Source awaiting verification");
});

it.each(["QUEUED", "LEASED"] as const)("keeps a %s partial approval inside its original result", status => {
  const initial = snapshot();
  const parent = initial.outstanding[0];
  const action = { kind: "create", sourceIdentityKey: "car", listingId: null };
  parent.plan = { actions: [], queuedReviewBatches: [{ jobId: "apply", reportId: "child", operation: "approve", actions: [action] }] };
  initial.outstanding.push({ ...parent, id: "child", status: "APPROVED", plan: { actions: [action] } });
  initial.jobs.push({ id: "apply", kind: "APPLY", status, error: null, createdAt: parent.createdAt,
    startedAt: null, reportId: "child", report: { id: "child", status: "APPROVED" }, binding: parent.binding });
  initial.batchStatuses = { child: status };
  initial.historyEntries.push({ id: "child", kind: "report", state: "active", manageable: false },
    { id: "apply", kind: "job", state: "active", manageable: false });
  render(<StockReviewsClient initial={initial} query={{}} />);
  expect(screen.getAllByRole("button", { name: /Open dealer stock review/ })).toHaveLength(1);
  expect(document.getElementById("stock-review-result-report")).toHaveTextContent(status === "QUEUED" ? "1 queued" : "1 processing");
  expect(screen.getByText("Needs attention (1)")).toBeVisible();
});

it("shows when a scannable dealer's stock is hidden from the public marketplace", () => {
  const initial = snapshot();
  initial.profiles[0].stockHiddenFromPublic = true;
  render(<StockReviewsClient initial={initial} query={{}} />);
  const dealer = screen.getByRole("checkbox", { name: "Island Motors" });
  expect(dealer).toBeEnabled();
  expect(dealer).toHaveAccessibleDescription("Stock hidden from public marketplace");
});
