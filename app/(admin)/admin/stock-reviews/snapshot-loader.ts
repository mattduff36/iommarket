import "server-only";
import { automaticScan, autoApplyId } from "@/lib/dealer-stock-sync/auto-scope";
import { getMarketplaceDealerWhereWithSettings } from "@/lib/dealers/access";
import { db } from "@/lib/db";
import { decorateStockDraftReports } from "@/lib/dealer-stock-sync/draft-handoff-store";
import { decorateStockApplyRecovery } from "@/lib/dealer-stock-sync/apply-recovery-store";
import { loadReviewBatchStatuses } from "@/lib/dealer-stock-sync/selection-batch-status";
import { requireRole } from "@/lib/auth";
import { loadResultHistory } from "@/lib/dealer-stock-sync/result-history-store";
import { resolveDesktopGate } from "@/lib/dealer-stock-sync/desktop-config";
import { getWorkerDashboard } from "./worker-actions";

const RECENT_LIMIT = 100;

function scrapePageDealer<T extends { name: string }>(dealer: T): T {
  return dealer.name === "Franklin’s Ltd | Vehicle Sales & Service"
    ? { ...dealer, name: "Franklin’s Ltd" } : dealer;
}

const reportSelect = {
  id: true,
  dealerId: true,
  bindingId: true,
  scrapeRunId: true,
  fingerprint: true,
  status: true,
  inventoryCount: true,
  failureReason: true,
  createdAt: true,
  plan: true,
  binding: { select: { dealer: { select: { id: true, name: true } } } },
} as const;

function loadReports(statuses: Array<"PENDING_REVIEW" | "APPROVED" | "APPLIED" | "FAILED" | "REJECTED" | "SUPERSEDED">, take?: number) {
  return db.dealerStockSyncReport.findMany({
    where: { status: { in: statuses } },
    orderBy: { createdAt: "desc" },
    ...(take ? { take } : {}),
    select: reportSelect,
  });
}

async function loadJobs() {
  const select = {
      id: true,
      kind: true,
      status: true,
      error: true,
      createdAt: true,
      startedAt: true,
      reportId: true,
      binding: { select: { dealer: { select: { id: true, name: true } } } },
      report: { select: { id: true, status: true } },
  } as const;
  const [active, recent, failed] = await Promise.all([
    db.dealerStockSyncJob.findMany({ where: { status: { in: ["QUEUED", "LEASED"] } }, orderBy: { createdAt: "asc" }, select }),
    db.dealerStockSyncJob.findMany({ orderBy: { createdAt: "desc" }, take: RECENT_LIMIT, select }),
    db.dealerStockSyncJob.findMany({where:{kind:"SCRAPE",status:"FAILED"},orderBy:{createdAt:"desc"},select}),
  ]);
  const jobs = [...new Map([...active, ...recent,...failed].map(job => [job.id, job])).values()];
  // Never send worker payloads (including staged image receipts) to the browser.
  const ids = [...active, ...recent].filter(job => job.kind === "SCRAPE").map(job => job.id);
  const scans = ids.length ? await db.dealerStockSyncJob.findMany({
    where: { id: { in: ids }, kind: "SCRAPE" }, select: { id: true, payload: true },
  }) : [];
  const automated = new Set(scans.filter(scan => automaticScan(scan.payload)).map(scan => scan.id));
  return jobs.map(job => ({ ...job, ...(automated.has(job.id) && { autoApplyId: autoApplyId(job.id) }) }));
}

async function loadHandoffReports(loadedIds: string[]) {
  const receipts = await db.stockReviewDraftReceipt.findMany({
    where: { OR: [
      { revisionId: null, listing: { status: { in: ["DRAFT", "PENDING", "REJECTED"] },
        soldAt: null, previewPackId: null, retentionPurgedAt: null } },
      { revision: { status: { in: ["DRAFT", "PENDING"] } }, listing: {
        status: "LIVE", soldAt: null, previewPackId: null, retentionPurgedAt: null,
      } },
    ] },
    distinct: ["reportId"], select: { reportId: true },
  });
  const ids = receipts.map(receipt => receipt.reportId).filter(id => !loadedIds.includes(id));
  return ids.length ? db.dealerStockSyncReport.findMany({
    where: { id: { in: ids } }, orderBy: { createdAt: "desc" }, select: reportSelect,
  }) : [];
}

export async function loadStockReviewSnapshot() {
  await requireRole("ADMIN");
  const [outstanding, recent, jobs, profiles, dashboard, publicDealers] = await Promise.all([
    loadReports(["PENDING_REVIEW", "APPROVED", "SUPERSEDED"]),
    loadReports(["APPLIED", "FAILED", "REJECTED"], RECENT_LIMIT),
    loadJobs(),
    db.dealerProfile.findMany({ where: { user: { deletedAt: null, role: "DEALER" } }, select: { id: true, name: true, logoUrl: true, tier: true, isAdminPreview: true, stockSourceBinding: { select: { verifiedAt: true } }, user: { select: { disabledAt: true } } }, orderBy: { name: "asc" } }),
    getWorkerDashboard(),
    getMarketplaceDealerWhereWithSettings(null).then(where => db.dealerProfile.findMany({ where, select: { id: true } })),
  ]);
  // Load older failures only when the recent window could have displaced them.
  const failed=recent.length<RECENT_LIMIT?[]:await db.dealerStockSyncReport.findMany({
    where:{status:"FAILED",id:{notIn:recent.map(r=>r.id)}},orderBy:{createdAt:"desc"},select:reportSelect
  });
  const recentReports=[...new Map([...recent,...failed].map(r=>[r.id,r])).values()];
  const publicDealerIds = new Set(publicDealers.map(dealer => dealer.id));
  const legacy = await loadHandoffReports([...outstanding, ...recentReports].map(report => report.id));
  const savedReports = [...recentReports, ...legacy];
  const enriched = await decorateStockApplyRecovery(await decorateStockDraftReports([...outstanding, ...savedReports]));
  const [historyEntries, batchStatuses] = await Promise.all([
    loadResultHistory(enriched, jobs),
    loadReviewBatchStatuses(enriched.map(report => report.plan)),
  ]);
  const decorated = new Map(enriched.map(report => [report.id, report]));
  const serializeReport = (report: (typeof enriched)[number]) => ({ ...report, binding: { ...report.binding, dealer: scrapePageDealer(report.binding.dealer) }, createdAt: report.createdAt.toISOString() });
  return {
    outstanding: outstanding.map(report => serializeReport(decorated.get(report.id)!)), recentReports: savedReports.map(report => serializeReport(decorated.get(report.id)!)),
    jobs: jobs.map(job => ({ ...job, binding: { ...job.binding, dealer: scrapePageDealer(job.binding.dealer) }, createdAt: job.createdAt.toISOString(), startedAt: job.startedAt?.toISOString() ?? null })),
    profiles: profiles.map(profile => ({ ...scrapePageDealer(profile), ...(!publicDealerIds.has(profile.id) && { stockHiddenFromPublic: true }), stockSourceBinding: profile.stockSourceBinding ? { verifiedAt: profile.stockSourceBinding.verifiedAt?.toISOString() ?? null } : null, user: { disabledAt: profile.user.disabledAt?.toISOString() ?? null } })),
    ...(batchStatuses.size ? { batchStatuses: Object.fromEntries(batchStatuses) } : {}),
    dashboard, historyEntries, desktopEnabled: resolveDesktopGate(process.env).ok, now: Date.now(),
  };
}
export type StockReviewSnapshot = Awaited<ReturnType<typeof loadStockReviewSnapshot>>;
