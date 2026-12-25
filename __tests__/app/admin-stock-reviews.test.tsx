// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const entitlement = vi.hoisted(() => vi.fn().mockResolvedValue({ tier: "PRO" }));
vi.mock("@/lib/dealers/entitlement", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/dealers/entitlement")>(), getDealerEntitlement: entitlement }));
vi.mock("@/actions/admin/stock-result-history", () => ({ changeStockResultHistory: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const requireRole = vi.fn();
const reportFindMany = vi.fn();
const jobFindMany = vi.fn();
const { dashboardProps, pickerProps, profileFindMany, receiptFindMany } = vi.hoisted(() => ({ dashboardProps: vi.fn(), pickerProps: vi.fn(), profileFindMany: vi.fn().mockResolvedValue([]), receiptFindMany: vi.fn() }));

vi.mock("@/app/(admin)/admin/stock-reviews/worker-actions", () => ({ getWorkerDashboard: vi.fn().mockResolvedValue({ok:true,devices:[]}) }));
vi.mock("@/app/(admin)/admin/stock-reviews/worker-dashboard", () => ({ StockWorkerDashboard: (props: {children: import("react").ReactNode}) => { dashboardProps(props); return props.children; } }));
vi.mock("@/app/(admin)/admin/stock-reviews/worker-pairing", () => ({ StockWorkerPairing: () => null }));
vi.mock("@/app/(admin)/admin/dealers/[dealerId]/stock-sync/review-panel", () => ({ StockSyncReviewPanel: ({ reportId }: { reportId: string }) => <div data-testid="review-detail">{reportId}</div> }));
vi.mock("@/app/(admin)/admin/stock-reviews/dealer-picker", () => ({ StockDealerPicker: (props: unknown) => { pickerProps(props); return null; } }));

vi.mock("@/lib/auth", () => ({
  requireRole: (...args: unknown[]) => requireRole(...args),
}));

vi.mock("@/lib/db", () => ({
  db: {
    siteSetting: { findMany: vi.fn().mockResolvedValue([]) },
    stockReviewDraftReceipt: { findMany: receiptFindMany },
    dealerStockSyncAudit: { findMany: vi.fn().mockResolvedValue([]) },
    dealerProfile: { findMany: profileFindMany },
    dealerStockSourceBinding: { findMany: vi.fn().mockResolvedValue([]) },
    dealerStockSyncReport: { findMany: (...args: unknown[]) => reportFindMany(...args) },
    dealerStockSyncJob: { findMany: (...args: unknown[]) => jobFindMany(...args) },
  },
}));

vi.mock("@/components/navigation/link", () => ({
  default: ({ href, children }: { href: string; children: string }) => {
    return <a href={href}>{children}</a>;
  },
}));

import AdminStockReviewsPage from "@/app/(admin)/admin/stock-reviews/page";

const when = new Date("2026-10-21T09:00:00.000Z");

function dealer(id: string, name: string) {
  return { binding: { dealer: { id, name } } };
}

function report(overrides: Record<string, unknown>) {
  return {
    id: "report",
    dealerId: "dealer-1",
    bindingId: "binding-1",
    fingerprint: "a".repeat(64),
    status: "PENDING_REVIEW",
    inventoryCount: 4,
    failureReason: null,
    createdAt: when,
    plan: { actions: [] },
    ...dealer("dealer-1", "Island Motors"),
    ...overrides,
  };
}

function job(overrides: Record<string, unknown>) {
  return {
    id: "job",
    dealerId: "dealer-1",
    bindingId: "binding-1",
    payload: { reportId: overrides.reportId ?? null, fingerprint: "a".repeat(64) },
    kind: "SCRAPE",
    status: "QUEUED",
    error: null,
    createdAt: when,
    reportId: null,
    binding: { dealer: { id: "dealer-1", name: "Island Motors" } },
    report: null,
    ...overrides,
  };
}

function warnings(actions: unknown[]) {
  return {
    actions,
    reviewSource: {
      coverageWarning: "The website did not confirm every stock page.",
      capacityWarning: "More vehicles were advertised than this check can hold.",
    },
  };
}

async function renderPage(outstanding: unknown[], recent: unknown[] = [], jobs: unknown[] = [], history = "active") {
  reportFindMany.mockImplementation(async (args: { where: { status: { in: string[] } } }) => {
    return args.where.status.in.includes("PENDING_REVIEW") ? outstanding : recent;
  });
  jobFindMany.mockImplementation(async (args: { where?: {
    reportId?: { in: string[] }; bindingId?: { in: string[] };
  } }) => {
    const rows = jobs as Array<{ reportId?: string; bindingId?: string; kind: string; status: string }>;
    if (args.where?.reportId) return rows.filter(row =>
      row.kind === "APPLY" && args.where!.reportId!.in.includes(row.reportId ?? ""));
    if (args.where?.bindingId) return rows.filter(row =>
      args.where!.bindingId!.in.includes(row.bindingId ?? "") && ["QUEUED", "LEASED"].includes(row.status));
    return jobs;
  });
  render(await AdminStockReviewsPage({ searchParams: Promise.resolve({history}) }));
}

describe("admin stock reviews", () => {
  it("associates scrape report outcomes by run id when the job has no report relation", async () => {
    await renderPage([], [report({ status: "FAILED", scrapeRunId: "scan", inventoryCount: 0 })], [job({ id: "scan", status: "SUCCEEDED" })]);
    expect(dashboardProps).toHaveBeenCalledWith(expect.objectContaining({ jobs: [expect.objectContaining({ id: "scan", reportStatus: "FAILED", reviewListingCount: 0 })] }));
  });
  it("maps full reports by explicit id before scrape run id, without borrowing another scan for apply jobs", async () => {
    await renderPage([
      report({ id: "explicit", scrapeRunId: "other", plan: { actions: [{ kind: "blocked", reason: "missing-region", section: "new", sourceIdentityKey: "a", listingId: null }] } }),
      report({ id: "run-match", scrapeRunId: "scan", plan: { actions: [] } }),
      report({ id: "not-an-apply-report", scrapeRunId: "apply", plan: { actions: [] } }),
    ], [], [
      job({ id: "scan", status: "SUCCEEDED", reportId: "explicit", report: { id: "explicit", status: "PENDING_REVIEW" } }),
      job({ id: "by-id", status: "SUCCEEDED", reportId: "explicit" }),
      job({ id: "by-relation", status: "SUCCEEDED", report: { id: "explicit", status: "PENDING_REVIEW" } }),
      job({ id: "by-run", status: "SUCCEEDED" }),
      job({ id: "apply", kind: "APPLY", status: "SUCCEEDED" }),
      job({ id: "missing", status: "SUCCEEDED", reportId: "unloaded", report: { id: "unloaded", status: "PENDING_REVIEW" } }),
    ]);
    expect(dashboardProps).toHaveBeenLastCalledWith(expect.objectContaining({ jobs: [
      expect.objectContaining({ id: "scan", reviewListingCount: 1 }),
      expect.objectContaining({ id: "by-id", reportStatus: "PENDING_REVIEW", reviewListingCount: 1 }),
      expect.objectContaining({ id: "by-relation", reportStatus: "PENDING_REVIEW", reviewListingCount: 1 }),
      expect.objectContaining({ id: "by-run", reportStatus: null, reviewListingCount: null }),
      expect.objectContaining({ id: "apply", reportStatus: null, reviewListingCount: null }),
      expect.objectContaining({ id: "missing", reportStatus: "PENDING_REVIEW", reviewListingCount: null }),
    ] }));
  });
  it("maps pending actions and genuine no-change counts from saved scrape reports", async () => {
    await renderPage([
      report({ id: "quiet", scrapeRunId: "quiet-scan", plan: { actions: [{ kind: "unchanged", sourceIdentityKey: "same", listingId: null }] } }),
      report({ id: "pending", scrapeRunId: "pending-scan", plan: { actions: [], pendingReviewActions: [{ kind: "missing_once", sourceIdentityKey: "missing", listingId: "listing" }] } }),
    ], [], [job({ id: "quiet-scan", status: "SUCCEEDED" }), job({ id: "pending-scan", status: "SUCCEEDED" })]);
    expect(dashboardProps).toHaveBeenLastCalledWith(expect.objectContaining({ jobs: [
      expect.objectContaining({ id: "quiet-scan", reportStatus: "PENDING_REVIEW", reviewListingCount: 0 }),
      expect.objectContaining({ id: "pending-scan", reportStatus: "PENDING_REVIEW", reviewListingCount: 1 }),
    ] }));
  });
  beforeEach(() => {
    vi.clearAllMocks();
    requireRole.mockResolvedValue({ id: "admin-1" });
    receiptFindMany.mockResolvedValue([]);
  });

  it("keeps legacy applied handoffs beyond the recent-results limit in active history", async () => {
    receiptFindMany.mockResolvedValue([{ id: "receipt", reportId: "origin", dealerId: "dealer-1", userId: "owner",
      listingId: "listing", revisionId: null, revision: null, sourceIdentityKey: "source", createdAt: when,
      recalledAt: null, blockers: [], listing: { id: "listing", dealerId: "dealer-1", userId: "owner", status: "DRAFT",
        stockReviewHeld: false, title: "Dealer saved car", soldAt: null, previewPackId: null, retentionPurgedAt: null,
        lifecycleRevision: 1, photoRevision: 2, updatedAt: when,
        stockSourceIdentity: { sourceIdentityKey: "source", listingId: "listing", bindingId: "binding-1" } } }]);
    reportFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([
      report({ id: "origin", status: "APPLIED", plan: { actions: [] } }),
    ]);
    jobFindMany.mockResolvedValue([]);
    render(await AdminStockReviewsPage({ searchParams: Promise.resolve({ history: "active" }) }));
    expect(reportFindMany).toHaveBeenNthCalledWith(3, expect.objectContaining({
      where: { id: { in: ["origin"] } },
    }));
    expect(screen.getByRole("button", { name: "Open dealer stock review" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open dealer stock review" }));
    expect(screen.getByTestId("review-detail")).toHaveTextContent("origin");
  });
  it("requires an admin and lists every pending and approved review with warnings", async () => {
    await renderPage([
      report({
        id: "pending-1",
        status: "PENDING_REVIEW",
        plan: warnings([{ kind: "update", sourceIdentityKey: "a", listingId: "l1" }, { kind: "unpublish", sourceIdentityKey: "b", listingId: "l2" }]),
      }),
      report({
        id: "approved-1",
        status: "APPROVED",
        ...dealer("dealer-2", "Harbour Cars"),
        plan: warnings([{ kind: "unchanged", sourceIdentityKey: "c" }]),
      }),
    ]);

    expect(requireRole).toHaveBeenCalledWith("ADMIN");
    const outstandingQuery = reportFindMany.mock.calls.map((call) => call[0]).find((query) => query.where.status.in.includes("PENDING_REVIEW"));
    expect(outstandingQuery.where).toEqual({ status: { in: ["PENDING_REVIEW", "APPROVED", "SUPERSEDED"] } });
    expect(outstandingQuery.take).toBeUndefined();
    expect(screen.getByRole("heading", { name: "Island Motors" })).toBeInTheDocument();
    expect(screen.queryByText("Awaiting review")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Island Motors" }).parentElement).toHaveTextContent("4 vehicles");
    expect(screen.getByText(/1 proposed removal/)).toBeInTheDocument();
    expect(screen.getAllByText("The website did not confirm every stock page.").length).toBeGreaterThan(0);
    expect(screen.getAllByText("More vehicles were advertised than this check can hold.").length).toBeGreaterThan(0);
    expect(screen.getByText("Approved, not applied yet").parentElement).toHaveTextContent("Approved, not applied yet · 4 vehicles");
    expect(screen.getByText("Open this review to check processing status or run a fresh check.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Open dealer stock review" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "Approve eligible (1)" })).toHaveLength(2);
    for(const b of screen.getAllByRole("button",{name:"Approve eligible (1)"}))expect(b).toBeDisabled();
    for(const b of screen.getAllByRole("button",{name:"Clear blocked (0)"}))expect(b).toBeDisabled();
  });

  it("shows a failed job with no report and does not treat a finished job as applied", async () => {
    await renderPage([], [], [
      job({ id: "failed-job", status: "FAILED", error: "Stock sync job failed.", reportId: null, report: null }),
      job({
        id: "done-job",
        status: "SUCCEEDED",
        kind: "SCRAPE",
        reportId: null,
        report: null,
        binding: { dealer: { id: "dealer-3", name: "No Report Motors" } },
      }),
    ],"errors");

    expect(screen.getByText("No report was saved.")).toBeInTheDocument();
    expect(screen.getByText("Stock sync job failed.")).toBeInTheDocument();
    expect(screen.queryByText("Finished processing")).not.toBeInTheDocument();
    expect(screen.getByRole("link",{name:"Archived (1)"})).toBeInTheDocument();
    expect(screen.queryByText(/succeeded/i)).not.toBeInTheDocument();
    expect(screen.queryByText("Applied", {exact:true})).not.toBeInTheDocument();
  });

  it("shows an applied report from the saved report, including removals", async () => {
    await renderPage([], [
      report({
        id: "applied-1",
        status: "APPLIED",
        inventoryCount: 6,
        plan: { actions: [{ kind: "unpublish", sourceIdentityKey: "gone", listingId: "l9" }, { kind: "unpublish", sourceIdentityKey: "gone-2", listingId: "l8" }] },
      }),
    ], [
      job({ id: "apply-job", kind: "APPLY", status: "SUCCEEDED", reportId: "applied-1", report: { id: "applied-1", status: "APPLIED" } }),
    ], "archived");

    expect(screen.getByText("Applied").parentElement).toHaveTextContent("Applied · 6 vehicles");
    expect(screen.getByText(/2 removals/)).toBeInTheDocument();
    expect(screen.getByText("Listings from this approved plan were applied.")).toBeInTheDocument();
    expect(screen.queryByText(/succeeded/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open dealer stock review" })).toHaveAttribute("aria-expanded", "false");
  });

  it("shows queued and processing jobs but archives a no-change review", async () => {
    await renderPage([
      report({ id: "quiet-1", status: "PENDING_REVIEW", plan: { actions: [{ kind: "unchanged", sourceIdentityKey: "same", listingId: null }] } }),
    ], [], [
      job({ id: "queued-job", status: "QUEUED", kind: "SCRAPE" }),
      job({ id: "leased-job", status: "LEASED", kind: "APPLY", binding: { dealer: { id: "dealer-4", name: "Processing Cars" } } }),
    ]);

    expect(screen.queryByText("No change")).not.toBeInTheDocument();
    expect(screen.queryByText("Nothing to approve. Listings were not changed.")).not.toBeInTheDocument();
    expect(screen.getByText("Check queued")).toBeInTheDocument();
    expect(screen.getByText("Apply processing")).toBeInTheDocument();
    expect(screen.queryByText("Awaiting review")).not.toBeInTheDocument();
  });

  it("renders genuine no-change and empty reviews in Archived, without a misleading Restore action", async () => {
    await renderPage([
      report({ id: "quiet", plan: { actions: [{ kind: "unchanged", sourceIdentityKey: "sourceVehicleId:same", listingId: null }] } }),
      report({ id: "empty", ...dealer("dealer-2", "Empty Motors"), plan: { actions: [] } }),
    ], [], [], "archived");
    expect(screen.getAllByText("No change")).toHaveLength(2);

    expect(screen.queryByRole("button", { name: "Restore" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Delete" })).toHaveLength(2);
  });

  it("shows a failed report and an empty history", async () => {
    await renderPage([], [
      report({ id: "failed-report", status: "FAILED", inventoryCount: 0, failureReason: "source-failed", plan: { actions: [] } }),
    ],[],"errors");

    expect(screen.getByText("Failed").parentElement).toHaveTextContent("Failed · 0 vehicles");
    expect(screen.getByText("One or more website sections could not be checked.")).toBeInTheDocument();
    const recentQuery = reportFindMany.mock.calls.map((call) => call[0]).find((query) => query.where.status.in.includes("FAILED"));
    expect(recentQuery.take).toBe(100);

    reportFindMany.mockResolvedValue([]);
    jobFindMany.mockResolvedValue([]);
    render(await AdminStockReviewsPage({}));
    expect(screen.getByText("No dealer scrapes yet.")).toBeInTheDocument();
  });

  it("does not read reviews when the admin guard rejects", async () => {
    requireRole.mockRejectedValueOnce(new Error("unauthorized"));
    await expect(AdminStockReviewsPage({})).rejects.toThrow("unauthorized");
    expect(reportFindMany).not.toHaveBeenCalled();
    expect(jobFindMany).not.toHaveBeenCalled();
  });

  it("keeps a failed apply visible alongside its still-approved report", async () => {
    await renderPage([report({ id: "approved", status: "APPROVED" })], [], [
      job({ kind: "APPLY", status: "FAILED", reportId: "approved", report: { id: "approved", status: "APPROVED" }, error: "Stock sync job failed." }),
    ]);
    expect(screen.getAllByText("Apply failed")).toHaveLength(2);
    expect(screen.getByText("Open this review to retry the approved changes or run a fresh check.")).toBeInTheDocument();
    expect(screen.getByText("Stock sync job failed.")).toBeInTheDocument();
  });

  it("matches a scrape job to its report by scrapeRunId without claiming no report exists", async () => {
    await renderPage([report({ scrapeRunId: "scrape-job" })], [], [job({ id: "scrape-job", status: "SUCCEEDED" })], "archived");
    expect(screen.getByText("No change").parentElement).toHaveTextContent("No change · 4 vehicles");
    expect(screen.queryByText(/Finished processing/)).not.toBeInTheDocument();
  });
});


it("excludes preview profiles from unavailable dealers and preserves real reasons", async () => {
  profileFindMany.mockResolvedValueOnce([
    {id:"preview",name:"Preview pack",isAdminPreview:true,user:{disabledAt:null},stockSourceBinding:null},
    {id:"ready",name:"Franklin’s Ltd | Vehicle Sales & Service",logoUrl:"https://example.com/franklins.png",tier:"PRO",isAdminPreview:false,user:{disabledAt:null},stockSourceBinding:{verifiedAt:when}},
    {id:"setup",name:"Setup dealer",tier:"PRO",isAdminPreview:false,user:{disabledAt:null},stockSourceBinding:null},
    {id:"unverified",name:"Unverified dealer",tier:"PRO",isAdminPreview:false,user:{disabledAt:null},stockSourceBinding:{verifiedAt:null}},
    {id:"disabled",name:"Disabled dealer",tier:"PRO",isAdminPreview:false,user:{disabledAt:when},stockSourceBinding:null},
  ]);
  await renderPage([]);
  const dealers = [{stockHiddenFromPublic:true,id:"ready",name:"Franklin’s Ltd",logoUrl:"https://example.com/franklins.png"}];
  expect(pickerProps).toHaveBeenLastCalledWith(expect.objectContaining({dealers, unavailable:[
    {id:"setup",name:"Setup dealer",reason:"Scraper not configured"},
    {id:"unverified",name:"Unverified dealer",reason:"Source awaiting verification"},
    {id:"disabled",name:"Disabled dealer",reason:"Dealer account disabled"},
  ]}));
  expect(dashboardProps).toHaveBeenLastCalledWith(expect.objectContaining({dealers}));
  expect(profileFindMany).toHaveBeenCalledWith(expect.objectContaining({select: expect.objectContaining({
    stockSourceBinding: {select: {verifiedAt: true}},
  })}));
});

it("includes verified Pro dealers regardless of subscription and excludes Starter accounts", async () => {
  entitlement.mockImplementation(async (id: string) => id === "pro" || id === "grant" ? { tier: "PRO" } : id === "starter" ? { tier: "STARTER" } : null);
  profileFindMany.mockResolvedValueOnce(["pro", "grant", "starter", "expired", "none"].map(id => ({
    id, name: id, tier: id === "starter" ? "STARTER" : "PRO", isAdminPreview: false, user: { disabledAt: null }, stockSourceBinding: { verifiedAt: when },
  }))).mockResolvedValueOnce([{ id: "pro" }, { id: "grant" }]);
  await renderPage([]);
  const dealers = ["pro", "grant", "expired", "none"].map(id => ({ id, name: id, ...(["expired", "none"].includes(id) && { stockHiddenFromPublic: true }) }));
  expect(pickerProps).toHaveBeenLastCalledWith(expect.objectContaining({ dealers, unavailable: ["starter"].map(id => ({
    id, name: id, reason: "Starter account",
  })) }));
  expect(dashboardProps).toHaveBeenLastCalledWith(expect.objectContaining({ dealers }));
});


it("automatically hides applied reports and does not leave their jobs behind", async () => {
  await renderPage([], [report({id:"applied",status:"APPLIED"})], [job({id:"apply",kind:"APPLY",status:"SUCCEEDED",reportId:"applied",report:{id:"applied",status:"APPLIED"}})]);
  expect(screen.queryByText("Applied", {exact:true})).not.toBeInTheDocument();
  expect(screen.queryByText("Finished processing")).not.toBeInTheDocument();
  expect(screen.getByRole("link", {name:"Archived (1)"})).toBeInTheDocument();
});
it("retains superseded genuine no-change reviews in Archived", async () => {
  await renderPage([report({id:"old",status:"SUPERSEDED",plan:{actions:[{kind:"unchanged",sourceIdentityKey:"sourceVehicleId:old",listingId:null}]}})], [], [], "archived");
  expect(screen.getByText("No change", {exact:true})).toBeInTheDocument();

  expect(screen.queryByRole("button", {name:"Restore"})).not.toBeInTheDocument();
  expect(screen.getByRole("button", {name:"Delete"})).toBeInTheDocument();
});
it("represents rejected reviews once in the archive instead of an orphan finished-job card", async () => {
  await renderPage([], [report({id:"rejected",status:"REJECTED",scrapeRunId:"old-scan"})], [job({id:"old-scan",status:"SUCCEEDED"})], "archived");
  expect(screen.getByText("rejected", {exact:true})).toBeInTheDocument();
  expect(screen.queryByText("Finished processing")).not.toBeInTheDocument();
});

it("opens only one result and can collapse it again", async () => {
  await renderPage([report({id:"review-one"}),report({id:"review-two"})], [], [], "archived");
  const controls = screen.getAllByRole("button", {name: /open dealer stock review/i});
  fireEvent.click(controls[0]);
  expect(screen.getAllByTestId("review-detail")).toHaveLength(1);
  expect(screen.getByTestId("review-detail")).toHaveTextContent("review-one");
  fireEvent.click(controls[1]);
  expect(screen.getAllByTestId("review-detail")).toHaveLength(1);
  expect(screen.getByTestId("review-detail")).toHaveTextContent("review-two");
  fireEvent.click(controls[1]);
  expect(screen.queryByTestId("review-detail")).not.toBeInTheDocument();
});
