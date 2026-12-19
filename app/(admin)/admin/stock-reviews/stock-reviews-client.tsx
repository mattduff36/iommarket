"use client";
import { PartialStockReview } from "./partial-stock-review";
import type { ReactNode } from "react";
import { useStockReviewLayout } from "./use-review-layout";
import type { StockReviewSnapshot } from "./snapshot-loader";
import { isStockReviewSnapshot } from "./snapshot-validation";
import { stockSnapshotPollInterval } from "./snapshot-poll-interval";
import { useStockSnapshot, StockSnapshotRefreshProvider } from "./use-stock-snapshot";
import { canRefreshStockPage } from "./refresh-guard";
import { StockResultHistory, StockResultVisibility, StockResultActions } from "./result-history";
import { stockStatusColour, STOCK_STATUS_BADGE } from "@/lib/dealer-stock-sync/status-colour";
import { photoResults, type ResultHistoryState } from "@/lib/dealer-stock-sync/result-history";
import Link from "@/components/navigation/link";
import { AdminPageHeader } from "@/components/admin/admin-page-header";
import { ReportableError } from "@/components/monitoring/reportable-error";
import { stockSyncReason, stockSyncStatus, isSoldStockReviewAction } from "@/lib/dealer-stock-sync/review";
import type { PlanAction } from "@/lib/dealer-stock-sync/types";
import { stockApplyOutcome } from "@/lib/dealer-stock-sync/apply-recovery";


import { BulkReviewActions } from "./bulk-review-actions";
import { StockDealerPicker } from "./dealer-picker";
import { DownloadStockWorker } from "./download-worker";
import { StockWorkerDashboard } from "./worker-dashboard";
import type { DesktopEnvironment } from "@/lib/dealer-stock-sync/desktop-config";
import { stockReviewListingCount } from "./worker-review-summary";
import { readQueuedReviewBatches, readSelectionKeys } from "@/lib/dealer-stock-sync/selection-batches";
import { StockSyncReviewPanel } from "../dealers/[dealerId]/stock-sync/review-panel";

function actionsOf(plan: unknown, key: "actions" | "pendingReviewActions" = "actions"): PlanAction[] {
  if (!plan || typeof plan !== "object" || !(key in plan)) return [];
  const actions = (plan as Record<string, unknown>)[key];
  return Array.isArray(actions) ? (actions as PlanAction[]) : [];
}

function warningOf(plan: unknown) {
  if (!plan || typeof plan !== "object" || !("reviewSource" in plan)) return null;
  const source = (plan as { reviewSource?: { coverageWarning?: unknown; capacityWarning?: unknown } }).reviewSource;
  if (!source) return null;
  return {
    coverageWarning: typeof source.coverageWarning === "string" ? source.coverageWarning : null,
    capacityWarning: typeof source.capacityWarning === "string" ? source.capacityWarning : null,
  };
}

function needsReview(actions: PlanAction[]) {
  return actions.some((action) =>
    action.stockDraft?.state === "admin" || (!action.stockDraft && (action.kind === "create" || action.kind === "update" || action.kind === "unpublish" || action.kind === "blocked" || action.kind === "conflict")),
  );
}

function reportOutcome(status: string, actions: PlanAction[]) {
  if (status !== "SUPERSEDED" && !needsReview(actions)) {
    if (actions.some(action => action.stockDraft?.state === "dealer")) return "Awaiting dealer review";
    if (actions.some(action => action.stockDraft?.state === "moderation")) return "Awaiting listing moderation";
  }
  if (status === "PENDING_REVIEW") return needsReview(actions) ? "Awaiting review" : "No change";
  if (status === "SUPERSEDED" && !needsReview(actions)) return "No change";
  if (status === "APPROVED") return "Approved, not applied yet";
  if (status === "APPLIED") return "Applied";
  if (status === "FAILED") return "Failed";
  return stockSyncStatus(status);
}

function removalLabel(status: string, actions: PlanAction[]) {
  const removals = actions.filter((action) => action.kind === "unpublish").length;
  if (removals === 0) return null;
  const noun = removals === 1 ? "removal" : "removals";
  return status === "APPLIED" ? `${removals} ${noun}` : `${removals} proposed ${noun}`;
}

function jobOutcome(job: { kind: string; status: string; reportId: string | null; report: { status: string } | null }) {
  const name = job.kind === "APPLY" ? "Apply" : "Check";
  if (job.status === "QUEUED") return `${name} queued`;
  if (job.status === "LEASED") return `${name} processing`;
  if (job.status === "CANCELLED") return `${name} cancelled`;
  if (job.status === "FAILED") return `${name} failed`;
  if (job.report?.status === "APPLIED") return "Applied";
  if (job.report?.status === "FAILED") return "Failed";
  if (job.report?.status === "APPROVED") return "Approved, not applied yet";
  if (job.report?.status === "PENDING_REVIEW") return "Awaiting review";
  return "Finished processing";
}

type ReportRow = StockReviewSnapshot["outstanding"][number];
type JobRow = StockReviewSnapshot["jobs"][number];

function dealerGroups(outstanding: ReportRow[], recentReports: ReportRow[], jobs: JobRow[]) {
  const shownReports = [...outstanding, ...recentReports];
  const shownReportIds = new Set(shownReports.map((report) => report.id));
  const scrapeReports = new Map(shownReports.map((report) => [report.scrapeRunId, report]));
  const visibleJobs = jobs.filter((job) => {
    const reportId = job.report?.id ?? job.reportId ?? scrapeReports.get(job.id)?.id;
    const shown = Boolean(reportId && shownReportIds.has(reportId));
    if (job.status === "QUEUED" || job.status === "LEASED") return true;
    // A failed apply leaves its report approved: never hide that failure behind the report.
    if (job.status === "FAILED") return job.kind === "APPLY" || !shown;
    if (job.status === "SUCCEEDED" || job.status === "CANCELLED") return !shown;
    return false;
  });
  const groups = new Map<string, { dealerId: string; name: string; outstanding: ReportRow[]; recentReports: ReportRow[]; jobs: JobRow[] }>();
  const ensure = (dealerId: string, name: string) => {
    const current = groups.get(dealerId) ?? { dealerId, name, outstanding: [], recentReports: [], jobs: [] };
    groups.set(dealerId, current);
    return current;
  };
  for (const report of outstanding) {
    const dealer = report.binding.dealer;
    const current = ensure(dealer.id, dealer.name);
    groups.set(dealer.id, { ...current, outstanding: [...current.outstanding, report] });
  }
  for (const report of recentReports) {
    const dealer = report.binding.dealer;
    const current = ensure(dealer.id, dealer.name);
    groups.set(dealer.id, { ...current, recentReports: [...current.recentReports, report] });
  }
  for (const job of visibleJobs) {
    const dealer = job.binding.dealer;
    const current = ensure(dealer.id, dealer.name);
    groups.set(dealer.id, { ...current, jobs: [...current.jobs, job] });
  }
  return [...groups.values()].sort((left, right) => left.name.localeCompare(right.name));
}

function ReportCard({ report, progress, open, onToggle, detail }: { report: ReportRow; progress?: string; open: boolean; onToggle: () => void; detail?: ReactNode }) {
  const galleries = photoResults(report.plan);
  const updated = galleries.filter(g=>g.added || g.removed || g.replaced || g.reordered).length;
  const held = galleries.filter(g=>g.protected).length;
  const allActions = [...actionsOf(report.plan), ...actionsOf(report.plan, "pendingReviewActions")];
  const actions = allActions.filter(action => !isSoldStockReviewAction(action));
  const visibleCount = Math.max(0, report.inventoryCount - allActions.filter(isSoldStockReviewAction).length);
  const warning = warningOf(report.plan);
  const actionable = actions.filter((action) => action.kind === "create" || action.kind === "update").length;
  const blocked = actions.filter((action) => !action.stockDraft && (action.kind === "blocked" || action.kind === "conflict")).length;
  const handoffs = actions.filter(action => action.stockDraft).length;
  const removals = removalLabel(report.status, actions);
  const processingOutcome = report.status === "APPROVED" ? stockApplyOutcome(report.applyRecovery) : null;
  const outcome = held && !needsReview(actions) ? "Check photos" : updated && !needsReview(actions) ? "Photos updated" : processingOutcome ?? (progress && !needsReview(actions) ? "Approval in progress" : reportOutcome(report.status, actions));
  const badgeStatus = outcome === "No change" ? "no_change" : processingOutcome
    ? report.applyRecovery?.activeJob?.status ?? report.applyRecovery?.attempt?.status ?? report.status : report.status;
  const when = new Date(report.createdAt).toLocaleString("en-GB", { timeZone: "Europe/London" });
  return (
    <li id={`stock-review-result-${report.id}`} className={`relative isolate rounded-lg border px-4 py-3 text-sm transition-colors ${open ? "border-neon-blue-500 bg-neon-blue-500/5" : "border-border bg-surface"}`}>
      <div className="flex flex-wrap items-start justify-between gap-3"><p className="font-medium text-text-primary">
        <span className={STOCK_STATUS_BADGE + " " + stockStatusColour(badgeStatus)}>{outcome}</span> · {visibleCount} vehicles
      </p><div className="relative z-10"><StockResultActions id={report.id} /></div></div>
      <p className="text-text-secondary">
        {actionable} actionable · {blocked} blocked{handoffs ? ` · ${handoffs} tracked drafts` : ""}{removals ? ` · ${removals}` : ""}
      </p>
      {galleries.length > 0 && <p>{updated} galleries updated · {held} protected · {galleries.length-updated-held} unchanged</p>}
      {progress && <p className="text-text-primary">{progress}</p>}
      <time className="block text-xs text-text-tertiary" dateTime={new Date(report.createdAt).toISOString()}>{when}</time>
      {outcome === "No change" ? <p className="text-text-secondary">Nothing to approve. Listings were not changed.</p> : null}
      {report.status === "APPROVED" ? <p className="text-text-secondary">{report.applyRecovery?.retryable ? "Open this review to retry the approved changes or run a fresh check." : report.applyRecovery?.activeJob ? "This dealer has a stock task queued or processing." : "Open this review to check processing status or run a fresh check."}</p> : null}
      {report.status === "APPLIED" ? <p className="text-text-secondary">Listings from this approved plan were applied.</p> : null}
      {report.status === "FAILED" && report.failureReason ? <p className="text-text-secondary">{stockSyncReason(report.failureReason)}</p> : null}
      {warning?.coverageWarning ? <p className="text-text-secondary">{warning.coverageWarning}</p> : null}
      {warning?.capacityWarning ? <p className="text-text-secondary">{warning.capacityWarning}</p> : null}
      <button type="button" id={`review-toggle-${report.id}`} aria-expanded={open} aria-controls={open ? "stock-review-detail" : undefined} onClick={onToggle} className="mt-2 flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 text-left font-medium text-neon-blue-400 after:absolute after:inset-0 after:rounded-lg hover:underline">
        {open ? "Close dealer stock review" : "Open dealer stock review"}<span aria-hidden="true">{open ? "−" : "+"}</span>
      </button>
      {detail && <div className="relative z-10 mt-3 border-t border-border pt-4">{detail}</div>}
    </li>
  );
}

export function StockReviewsClient({ initial, query, pairing, offlineStatus, oraclePilot = false, oracleEnvironment }: { initial: StockReviewSnapshot; query: Record<string, string | string[] | undefined>; pairing?: ReactNode; offlineStatus?: ReactNode; oraclePilot?: boolean; oracleEnvironment?: DesktopEnvironment }) {
  const { snapshot, connectionLost, reload } = useStockSnapshot(initial, canRefreshStockPage, isStockReviewSnapshot, stockSnapshotPollInterval);
  const { outstanding, recentReports, jobs, profiles, dashboard, historyEntries } = snapshot;
  // Admin stock management follows the account tier, not billing entitlement.
  // Only configured, verified sources can be selected for an on-demand scrape.
  const classified = profiles.filter(profile => !profile.isAdminPreview).map(profile => ({
    ...profile,
    reason: profile.user.disabledAt ? "Dealer account disabled"
      : profile.tier === "STARTER" ? "Starter account"
      : !profile.stockSourceBinding ? "Scraper not configured"
      : !profile.stockSourceBinding.verifiedAt ? "Source awaiting verification" : null,
  }));
  const availableProfiles = classified.filter(profile => !profile.reason);
  const selectableDealers = availableProfiles.map(({ id, name, logoUrl, stockHiddenFromPublic }) => ({ id, name, logoUrl, stockHiddenFromPublic }));
  const unavailableProfiles = classified.filter(profile => profile.reason).map(profile => ({
    id: profile.id, name: profile.name, reason: profile.reason!,
  }));
  const reports = [...outstanding, ...recentReports];
  const reportsById = new Map(reports.map(report => [report.id, report]));
  const reportsByRun = new Map(reports.map(report => [report.scrapeRunId, report]));
  // A partial approval has its own report and job for execution. Its parent
  // already renders the selected vehicles and their live processing state.
  const parentByResult = new Map<string, string>();
  const progressByReport = new Map<string, string>();
  for (const report of reports) {
    let queued = 0;
    let processing = 0;
    for (const batch of readQueuedReviewBatches(report.plan)) {
      const status = snapshot.batchStatuses?.[batch.reportId];
      if (status !== "QUEUED" && status !== "LEASED") continue;
      if (status === "QUEUED") queued += batch.actions.length;
      else processing += batch.actions.length;
      parentByResult.set(batch.reportId, report.id);
      parentByResult.set(batch.jobId, report.id);
    }
    const progress = [queued && `${queued} queued`, processing && `${processing} processing`].filter(Boolean).join(", ");
    if (progress) progressByReport.set(report.id, progress);
  }
  for (const job of jobs) {
    if (job.kind === "APPLY" && (job.status === "QUEUED" || job.status === "LEASED") && job.reportId && reportsById.has(job.reportId)) {
      parentByResult.set(job.id, parentByResult.get(job.reportId) ?? job.reportId);
    }
  }
  const dealers = dealerGroups(outstanding.filter(report => !parentByResult.has(report.id)),
    recentReports.filter(report => !parentByResult.has(report.id)), jobs.filter(job => !parentByResult.has(job.id)));
  const linkedId = typeof query.report === "string" ? query.report.replace(/^job:/, "") : undefined;
  const linkedState = historyEntries.find(entry => entry.id === (linkedId && (parentByResult.get(linkedId) ?? linkedId)))?.state;
  const historyView: ResultHistoryState = query.history === "archived" || query.history === "deleted" ? query.history : linkedState ?? "active";
  const visibleJobs = dealers.flatMap(dealer => dealer.jobs);
  const visibleJobIds = new Set(visibleJobs.map(job => job.id));
  const shownHistory = historyEntries.filter(entry => !parentByResult.has(entry.id) && (entry.kind === "report" || visibleJobIds.has(entry.id)));

  const liveJobs = jobs.map(job => {
    const reportId = job.reportId ?? job.report?.id;
    const report = reportId ? reportsById.get(reportId) : job.kind === "SCRAPE" ? reportsByRun.get(job.id) : undefined;
    const entry = shownHistory.find(entry => entry.kind === "report" && entry.id === (parentByResult.get(job.id) ?? report?.id))
      ?? shownHistory.find(entry => entry.kind === "job" && entry.id === job.id);
    const resultId = entry?.kind === "job" ? `job:${entry.id}` : entry?.id;
    return {
      resultHref: entry && resultId ? `/admin/stock-reviews?history=${entry.state}&report=${encodeURIComponent(resultId)}#stock-review-detail` : undefined,
      id: job.id, dealerName: job.binding.dealer.name, kind: job.kind, status: job.status,
      reportStatus: report?.status ?? job.report?.status ?? null,
      reviewListingCount: report ? stockReviewListingCount(report.plan) : null,
      startedAt: job.startedAt,
    };
  });
  const { wide, selectedId, toggle } = useStockReviewLayout(typeof query.report === "string" ? parentByResult.get(linkedId!) ?? query.report : null, historyView);
  const selectedJob = visibleJobs.find(job => `job:${job.id}` === selectedId && historyEntries.some(entry => entry.id === job.id && entry.state === historyView));
  const selectedReport = [...outstanding, ...recentReports].find(report => report.id === (selectedJob ? selectedJob.reportId ?? selectedJob.report?.id ?? reportsByRun.get(selectedJob.id)?.id : selectedId) && historyEntries.some(entry => entry.id === report.id && entry.state === historyView));
  const selectedResult = selectedJob ?? selectedReport;
  const selectedActions = actionsOf(selectedReport?.plan);
  const detail = selectedResult ? <section id="stock-review-detail" tabIndex={-1} aria-label={`${selectedResult.binding.dealer.name} stock review`} className="flex h-[min(80dvh,calc(100cqh-4rem))] min-h-0 flex-col gap-4 scroll-mt-6">
    <div className="flex shrink-0 items-start justify-between gap-3"><div><p className="text-xs font-semibold uppercase tracking-widest text-neon-blue-400">Stock review</p><h2 className="text-xl font-semibold text-text-primary">{selectedResult.binding.dealer.name}</h2></div><button type="button" onClick={() => { toggle(selectedId!); document.getElementById(`review-toggle-${selectedId}`)?.focus(); }} className="min-h-11 rounded-md border border-border px-3 text-sm">Close review</button></div>
    {selectedJob && <div className="space-y-2 rounded-lg border border-border p-4 text-sm"><p className="font-semibold">{jobOutcome(selectedJob)}</p>{selectedJob.error && <ReportableError as="p" className="text-text-error">{selectedJob.error}</ReportableError>}{!selectedReport && <p>No saved review is available for this task yet. Check processing status above, or run a fresh check after a failure.</p>}</div>}
    {photoResults(selectedReport?.plan).length > 0 && <details className="my-3 rounded border border-white/10 p-3 text-sm">
      <summary className="cursor-pointer">Photo synchronisation ({photoResults(selectedReport?.plan).length} listings)</summary>
      <ul>{photoResults(selectedReport?.plan).map((g,i)=><li key={i} className="mt-2">
        <strong>{g.title}</strong> · {g.before} → {g.after} photos
        {g.protected ? <span className="text-amber-400"> · Protected — {g.protected}</span> :
          <span> · {g.added} added · {g.removed} removed · {g.replaced} replaced{g.mainChanged && " · Main photo changed"}{g.reordered && " · Reordered"}</span>}
        {g.excluded > 0 && <span> · {g.excluded} above plan limit</span>}
      </li>)}</ul>
    </details>}
    {selectedReport?.status === "FAILED" && <PartialStockReview plan={selectedReport.plan} />}
    {selectedReport && <StockSyncReviewPanel embedded capturedAt={selectedReport.createdAt} key={selectedReport.id} reportId={selectedReport.id} dealerId={selectedReport.dealerId} status={selectedReport.status} fingerprint={selectedReport.fingerprint} failureReason={selectedReport.failureReason} applyRecovery={selectedReport.applyRecovery} actions={selectedActions}
      selectionKeys={readSelectionKeys(selectedReport.plan, selectedReport.fingerprint, selectedActions.length)}
      queuedReviewBatches={readQueuedReviewBatches(selectedReport.plan).map(batch => ({ ...batch, status: snapshot.batchStatuses?.[batch.reportId] }))}
      pendingActions={actionsOf(selectedReport.plan, "pendingReviewActions")} />}
  </section> : null;
  const readyCount = outstanding.filter(report => report.status === "PENDING_REVIEW" && needsReview(actionsOf(report.plan).filter(action => !isSoldStockReviewAction(action)))).length;

  return (
    <StockSnapshotRefreshProvider value={reload}><div className="space-y-8">
      {connectionLost ? <div role="status" className="rounded-md border border-amber-500/40 p-3 text-sm">Updates paused. Showing the last received results; retrying automatically. The worker may still be running. <button type="button" onClick={reload} className="underline">Retry now</button></div> : null}
      <StockWorkerDashboard oraclePilot={oraclePilot} oracleEnvironment={oracleEnvironment} pairingInProgress={Boolean(pairing)} header={badge => <>
      <AdminPageHeader
        title="Dealer scrapes"
        description="Review and approve changes before listings update."
        actions={badge}
        className={badge ? "flex-row items-start justify-between sm:items-start" : undefined}
      />
      {pairing}
      </>} dealers={selectableDealers} offlineContent={offlineStatus} downloadFallback={snapshot.desktopEnabled ? <DownloadStockWorker /> : null} initialNow={snapshot.now} initial={dashboard} managedSnapshot connectionLost={connectionLost} readyCount={readyCount} jobs={liveJobs}>
      <StockDealerPicker retainOnDisconnect={connectionLost || oraclePilot} dealers={selectableDealers} unavailable={unavailableProfiles} />
      <StockResultHistory entries={shownHistory} view={historyView} actions={<BulkReviewActions key={historyView} disabled={connectionLost}
        reports={shownHistory.flatMap(entry => {
          const report = reportsById.get(entry.id);
          if (entry.kind !== "report" || entry.state !== historyView || report?.status !== "PENDING_REVIEW") return [];
          return [{ id: report.id, name: report.binding.dealer.name, fingerprint: report.fingerprint, actions: actionsOf(report.plan),
            keys: readSelectionKeys(report.plan, report.fingerprint, actionsOf(report.plan).length),
            claimed: readQueuedReviewBatches(report.plan).filter(batch => snapshot.batchStatuses?.[batch.reportId] !== "SUCCEEDED").flatMap(batch => batch.actions) }];
        })} />} >
      <div data-review-layout={wide ? "split" : "accordion"} className={wide && selectedResult ? "grid min-w-0 grid-cols-[minmax(280px,0.8fr)_minmax(0,1.7fr)] items-start gap-5" : "min-w-0"}>
      <div className={wide && selectedResult ? "max-h-[calc(100dvh-8rem)] space-y-5 overflow-y-auto pr-2" : "space-y-5"}>
      {dealers.length === 0 ? (
        <p className="text-sm text-text-tertiary">No dealer scrapes yet.</p>
      ) : (
        dealers.map((dealer) => (
          <StockResultVisibility key={dealer.dealerId} ids={[...dealer.outstanding.map(report => report.id), ...dealer.recentReports.map(report => report.id), ...dealer.jobs.map(job => job.id)]}><section className="space-y-3">
            <h2 className="text-lg font-semibold text-text-primary">
              <Link href={`/admin/dealers/${dealer.dealerId}/stock-sync`} className="hover:underline">
                {dealer.name}
              </Link>
            </h2>
            {dealer.outstanding.length > 0 ? (
              <ul className="space-y-2">
                {dealer.outstanding.map((report) => (
                  <StockResultVisibility key={report.id} ids={[report.id]}><ReportCard report={report} progress={progressByReport.get(report.id)} open={selectedId === report.id} onToggle={() => toggle(report.id)} detail={!wide && selectedId === report.id ? detail : undefined} /></StockResultVisibility>
                ))}
              </ul>
            ) : null}
            {dealer.recentReports.length > 0 || dealer.jobs.length > 0 ? (
              <StockResultVisibility ids={[...dealer.recentReports.map(report => report.id), ...dealer.jobs.map(job => job.id)]}><div className="space-y-2">
                <ul className="space-y-2">
                  {dealer.recentReports.map((report) => (
                    <StockResultVisibility key={report.id} ids={[report.id]}><ReportCard report={report} progress={progressByReport.get(report.id)} open={selectedId === report.id} onToggle={() => toggle(report.id)} detail={!wide && selectedId === report.id ? detail : undefined} /></StockResultVisibility>
                  ))}
                  {dealer.jobs.map((job) => (
                    <StockResultVisibility key={job.id} ids={[job.id]}><li id={`stock-review-result-job:${job.id}`} className="relative isolate rounded-md border border-border px-4 py-3 text-sm">
                      <div className="flex flex-wrap items-start justify-between gap-3"><p className="font-medium text-text-primary"><span className={STOCK_STATUS_BADGE + " " + stockStatusColour(job.status)}>{jobOutcome(job)}</span></p><div className="relative z-10"><StockResultActions id={job.id} /></div></div>
                      {job.status === "SUCCEEDED" ? <p className="text-sm text-text-secondary">Open the dealer stock review to check the saved result.</p> : null}
                      {job.status === "FAILED" && !job.reportId ? <p className="text-sm text-text-secondary">No report was saved.</p> : null}
                      <p className="text-text-secondary">{new Date(job.createdAt).toLocaleString("en-GB", { timeZone: "Europe/London" })}</p>
                      {job.status === "FAILED" && job.error ? <p className="text-text-secondary">{job.error}</p> : null}
                      <button type="button" id={`review-toggle-job:${job.id}`} aria-expanded={selectedJob?.id === job.id} aria-controls={selectedJob?.id === job.id ? "stock-review-detail" : undefined} onClick={() => toggle(`job:${job.id}`)} className="mt-2 flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 text-left font-medium text-neon-blue-400 after:absolute after:inset-0 after:rounded-lg hover:underline">{selectedJob?.id === job.id ? "Close dealer stock review" : "Open dealer stock review"}<span aria-hidden="true">{selectedJob?.id === job.id ? "−" : "+"}</span></button>
                      {!wide && selectedJob?.id === job.id && <div className="relative z-10 mt-3 border-t border-border pt-4">{detail}</div>}
                    </li></StockResultVisibility>
                  ))}
                </ul>
              </div></StockResultVisibility>
            ) : null}
          </section></StockResultVisibility>
        ))
      )}
      </div>
      {wide && selectedResult && <aside id="stock-review-pane" className="sticky top-4 min-h-0 min-w-0 overflow-hidden rounded-xl border border-neon-blue-500/30 bg-surface p-5">{detail}</aside>}
      </div>
      </StockResultHistory>
      </StockWorkerDashboard>
    </div></StockSnapshotRefreshProvider>
  );
}
