"use client";

import { useState } from "react";
import { readSelectionKeys } from "@/lib/dealer-stock-sync/selection-batches";
import { Checkbox } from "@/components/ui/checkbox";
import { isSelectableStockAction } from "@/lib/dealer-stock-sync/selection";
import { StockReviewSelectionControls, type StockReviewSelection } from "./review-selection-controls";
import { ReportableError } from "@/components/monitoring/reportable-error";
import { DEALER_PLACEHOLDER_PATH, isDealerPlaceholderImage } from "@/lib/images/dealer-placeholder";
import { stockStatusColour, STOCK_STATUS_BADGE } from "@/lib/dealer-stock-sync/status-colour";
import { AdminListingEditButton } from "@/components/admin/listing-edit-button";
import { formatGbpFromPence } from "@/lib/formatting/gbp";
import { canEditStockReviewAction } from "@/lib/dealer-stock-sync/review-edit-eligibility";
import type { PlanAction, ReviewedActionEvidence } from "@/lib/dealer-stock-sync/types";
import { actionLabel, stockSyncReason, stockSyncStatus, isSoldStockReviewAction } from "@/lib/dealer-stock-sync/review";
import { StockReviewEditButton } from "./review-edit-button";
import { StockReviewPhoto } from "./review-photo";
import { StockReviewReason } from "./review-reason";
import { stockReviewTitle } from "@/lib/dealer-stock-sync/review-help";
import { StockDraftOwnership } from "./draft-ownership";
import type { StockApplyRecovery } from "@/lib/dealer-stock-sync/apply-recovery";
import { StaleStockReviewRecovery } from "./stale-review-recovery";
import { StockApplyRecoveryControls } from "./recovery-controls";

function changesFor(action: PlanAction) {
  if (action.kind !== "update" && action.kind !== "conflict" && action.kind !== "create") return [];
  return action.changes;
}

function safeHttps(url: string | null | undefined) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
    return url;
  } catch {
    return null;
  }
}

function priceText(pence: number | null | undefined) {
  return pence == null ? "No price" : formatGbpFromPence(pence);
}

function Evidence({ review }: { review: ReviewedActionEvidence }) {
  const photos = [...new Set(review.safePhotoUrls.flatMap(url => {
    const safe = safeHttps(url);
    return safe ? [isDealerPlaceholderImage(safe) ? DEALER_PLACEHOLDER_PATH : safe] : [];
  }))];
  const source = safeHttps(review.sourceUrl);
  return (
    <div className="mt-2 flex gap-3">
      {photos.length > 0 ? <StockReviewPhoto key={JSON.stringify(photos)} photos={photos} title={review.displayTitle} /> : null}
      <div className="text-text-secondary">
        <p>
          {review.year ?? "Year unknown"} · {review.categorySlug ?? "Category unknown"} · {priceText(review.pricePence)} ·{" "}
          {review.mileage == null ? "Mileage unknown" : `${review.mileage.toLocaleString("en-GB")} miles`}
        </p>
        <p>{review.fuel ?? "Fuel unknown"} · {review.transmission ?? "Transmission unknown"}</p>
        {review.flags.length > 0 ? <p>Checks needed: {review.flags.map(stockSyncReason).join("; ")}</p> : null}
        {source ? (
          <a href={source} target="_blank" rel="noreferrer" className="text-neon-blue-400 hover:underline">
            Source listing
          </a>
        ) : null}
      </div>
    </div>
  );
}

function Row({
  action,
  reportId,
  fingerprint,
  allowEdit,
  status,
  selected, onSelect, progress,
}: {
  action: PlanAction;
  reportId: string;
  fingerprint: string;
  allowEdit: boolean;
  status: string;
  progress?: string;
  selected: boolean;
  onSelect: (selected: boolean) => void;
}) {
  const editable = allowEdit && canEditStockReviewAction(action);
  const linked = Boolean(action.listingId) && (action.kind === "blocked" || action.kind === "conflict");
  const corrected = action.review?.provenance.includes("admin-corrected") ?? false;
  const label = stockReviewTitle(action);
  const sourceReferenceUrl = action.sourceIdentityKey?.startsWith("detailUrl:")
    ? safeHttps(action.sourceIdentityKey.slice("detailUrl:".length)) : null;
  return (
    <li data-stock-kind={action.stockDraft?"draft":action.kind} className={`rounded-lg border p-4 text-sm transition-colors ${selected ? "border-neon-blue-500 bg-neon-blue-500/5" : "border-border"}`}>
      {progress && <p role="status" className="mb-2 font-medium text-neon-blue-400">{progress}</p>}
      <fieldset disabled={Boolean(progress)} aria-busy={Boolean(progress)} className="min-w-0">
      {allowEdit && isSelectableStockAction(action) && <Checkbox className="mb-3 h-9 w-9 rounded-md [&_svg]:h-6 [&_svg]:w-6" label={<span className="flex min-h-10 items-center font-medium">Select {label}</span>} checked={selected} onCheckedChange={value => onSelect(value === true)} />}
      <p className="font-medium text-text-primary">
        <span className={STOCK_STATUS_BADGE + " " + stockStatusColour(action.stockDraft ? "PENDING" : action.kind)}>{action.stockDraft ? action.stockDraft.state === "dealer" ? "Awaiting dealer review" : action.stockDraft.state === "moderation" ? "Awaiting listing moderation" : "Admin stock review" : action.kind === "missing_once" ? "Check availability" : action.kind === "unpublish" ? "Removal suggested" : actionLabel(action)}</span>
        {` - ${label}`}
      </p>
      {corrected ? <p className="text-text-secondary">Corrected by admin.{allowEdit ? " Still pending approval." : ""}</p> : null}
      {!action.stockDraft && (action.kind === "blocked" || action.kind === "conflict") ? (
        <StockReviewReason action={action} />
      ) : null}
      {action.kind === "missing_once" || action.kind === "unpublish" ? (
        <p className="text-text-secondary">{action.kind === "unpublish" && action.reason === "source-sold" ? "Marked sold on the dealer website" : `Missing from ${action.absenceCount} complete checks`}</p>
      ) : null}
      {action.kind === "create" ? (
        <p className="text-text-secondary">
          {action.categorySlug} · {priceText(action.pricePence)}
          {action.attributes.mileage ? ` · ${Number(action.attributes.mileage).toLocaleString("en-GB")} miles` : ""}
          {action.attributes.year ? ` · ${action.attributes.year}` : ""}
        </p>
      ) : null}
      {action.kind === "update" && action.conditionChange ? <p className="text-text-secondary">Condition: {action.conditionChange.before} to {action.conditionChange.after}</p> : null}
      {action.kind === "create" ? <p className="text-text-secondary">Condition: {action.condition ?? "USED"}</p> : null}
      {changesFor(action).map((change) => (
        <p key={change.field} className="text-text-secondary">
          {change.field === "price" ? "Price" : "Mileage"}: {change.before == null ? "Not listed" : change.field === "price" ? formatGbpFromPence(change.before) : change.before.toLocaleString("en-GB")} to {change.after == null ? "Not listed" : change.field === "price" ? formatGbpFromPence(change.after) : change.after.toLocaleString("en-GB")}
        </p>
      ))}
      {action.review ? <Evidence review={action.review} /> : null}
      {!action.review && !action.stockDraft && <div className="mt-2 space-y-1 break-words text-text-secondary">
        <p>{action.kind === "unpublish" || action.kind === "missing_once" || (action.kind === "blocked" && action.section === "missing")
          ? "This vehicle was absent from the latest complete dealer website check, so there are no current website details to show."
          : "No vehicle details were saved with this review. Run a fresh stock check to obtain current source details."}</p>
        {action.sourceIdentityKey ? <p>Source reference: <span className="[overflow-wrap:anywhere]">{action.sourceIdentityKey}</span></p> : <p>No source reference is available in this saved review.</p>}
        {sourceReferenceUrl && <a href={sourceReferenceUrl} target="_blank" rel="noreferrer" className="inline-block text-neon-blue-400 hover:underline">Source listing</a>}
      </div>}
      {!action.stockDraft && allowEdit && (editable || (action.kind === "blocked" && linked)) && action.sourceIdentityKey ? (
        <StockReviewEditButton
          reportId={reportId}
          fingerprint={fingerprint}
          sourceIdentityKey={action.sourceIdentityKey}
          listingId={action.listingId ?? undefined}
          label={label}
          override={action.kind === "blocked"}
        />
      ) : null}
      {!action.stockDraft && linked && (!allowEdit || action.kind !== "blocked" || !action.sourceIdentityKey) ? (
        <AdminListingEditButton listingId={action.listingId!} label={action.kind === "blocked" ? "Edit / override" : "Open listing editor"} />
      ) : null}
      {action.stockDraft && <StockDraftOwnership draft={action.stockDraft} reportId={reportId} fingerprint={fingerprint} status={status} />}
      {allowEdit && action.kind === "blocked" && !action.listingId && !action.sourceIdentityKey && <div className="mt-2">
        <button type="button" disabled className="rounded border border-border px-3 py-2 text-text-secondary">Edit / override</button>
        <p className="text-text-secondary">Run a fresh stock check first: this saved row has no vehicle reference to safely identify the record to edit.</p>
      </div>}
      </fieldset>
    </li>
  );
}

export function StockSyncReviewPanel(input: {
  dealerId?: string;
  onStaleReport?: () => void;
  reportId: string;
  status: string;
  fingerprint: string;
  failureReason: string | null;
  applyRecovery?: StockApplyRecovery | null;
  actions: PlanAction[];
  pendingActions?: PlanAction[];
  selectionKeys?: string[];
  queuedReviewBatches?: ReadonlyArray<{ jobId: string; reportId: string; actions: PlanAction[]; status?: string | null }>;
  selection?: StockReviewSelection;
  embedded?: boolean;
  capturedAt?: Date | string;
}) {
  const [reportedStale, setReportedStale] = useState(false);
  const stale = input.status === "SUPERSEDED" || reportedStale;
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [activity, setActivity] = useState<ReadonlyMap<string, string>>(new Map());
  const pendingBatch = input.status === "APPROVED";
  const selectableActions = input.actions;
  const rowKeys = input.selectionKeys ?? readSelectionKeys(null, input.fingerprint, selectableActions.length);
  const batched = (input.queuedReviewBatches ?? []).flatMap(batch => batch.status === "SUCCEEDED" ? [] : batch.actions);
  const batchedSources = new Set(batched.map(action => action.sourceIdentityKey));
  const batchedListings = new Set(batched.map(action => action.listingId));
  const claimedIndexes = selectableActions.flatMap((action, index) =>
    ((action.sourceIdentityKey && batchedSources.has(action.sourceIdentityKey)) ||
      (action.listingId && batchedListings.has(action.listingId))) ? [index] : []);
  const selection = input.selection ?? {
    indexes: rowKeys.flatMap((key, index) => selectedKeys.includes(key) ? [index] : []),
    setIndexes: (indexes: number[]) => setSelectedKeys(indexes.map(index => rowKeys[index])),
  };
  const attemptStatus = input.applyRecovery?.attempt?.status;
  const primaryProgress = attemptStatus === "QUEUED" ? "Queued" : attemptStatus === "LEASED" ? "Processing"
    : attemptStatus === "FAILED" ? "Processing failed" : attemptStatus === "CANCELLED" ? "Cancelled" : undefined;
  const recoveryKey = [input.reportId, input.fingerprint, input.applyRecovery?.attempt?.id,
    input.applyRecovery?.attempt?.status, input.applyRecovery?.activeJob?.id, input.applyRecovery?.activeJob?.status].join(":");
  const visible = input.actions.filter(action => !isSoldStockReviewAction(action));
  const actionable = visible.filter((action) => action.kind === "create" || action.kind === "update");
  const blocked = visible.filter((action) =>
    !action.stockDraft && (action.kind === "blocked" || action.kind === "conflict"));
  const handoffs = visible.filter(action => action.stockDraft);
  const missing = visible.filter((action) => action.kind === "missing_once");
  const unpublish = visible.filter((action) => action.kind === "unpublish");
  const summary = visible.find((action) => action.review)?.review ?? null;
  const capturedAt = summary?.capturedAt ?? input.capturedAt;
  const groups = [
    ["Eligible additions and changes", [...actionable]],
    ["Blocked", blocked],
    ["Awaiting dealer review", handoffs.filter(action => action.stockDraft?.state === "dealer")],
    ["Awaiting listing moderation", handoffs.filter(action => action.stockDraft?.state === "moderation")],
    ["Returned to admin stock review", handoffs.filter(action => action.stockDraft?.state === "admin")],
    ["Check availability", missing],
    ["Removal suggestions — review separately", unpublish],
  ] as const;
  return (
    <section className="flex min-h-0 max-h-[80dvh] flex-1 flex-col">
      <div data-stock-review-scroll="" className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-2 pb-4">
      {!input.embedded && <h2 className="text-lg font-semibold text-text-primary">Latest review</h2>}
      <p className="text-sm text-text-secondary">
        Status: <span className={STOCK_STATUS_BADGE + " " + stockStatusColour(input.status)}>{stockSyncStatus(input.status)}</span>. {actionable.length} actionable, {blocked.length} blocked{handoffs.length ? `, ${handoffs.length} handed-off drafts tracked separately` : ""}.
        {input.status === "PENDING_REVIEW" && " Approved changes appear once Stock Updater finishes processing."}
      </p>
      {capturedAt && Number.isFinite(new Date(capturedAt).getTime()) ? (
        <div className="rounded-md border border-border bg-surface-secondary px-4 py-3 text-sm text-text-secondary">
          <p>Saved scan captured {new Date(capturedAt).toLocaleString("en-GB", { timeZone: "Europe/London" })}.</p>
          {summary?.coverageWarning ? <p role="status">{summary.coverageWarning}</p> : null}
          {summary?.capacityWarning ? <p role="status">{summary.capacityWarning}</p> : null}
        </div>
      ) : null}
      {input.failureReason ? (
        <ReportableError as="p" className="text-sm text-text-error" role="alert">
          Check incomplete: {stockSyncReason(input.failureReason)} Missing vehicles have not been counted.
        </ReportableError>
      ) : null}
      <div className="min-w-0 space-y-4">
      {groups.filter(([, actions]) => !input.embedded || actions.length > 0).map(([title, actions]) => (
        <div key={title} className={actions.length > 0 && actions === unpublish ? "rounded-lg border border-neon-red-500/35 p-3" : undefined}>
          <h3 className="mb-2 text-sm font-semibold text-text-primary">{title}</h3>
          {actions.length === 0 ? (
            <p className="text-sm text-text-tertiary">None</p>
          ) : (
            <ul className="space-y-2">
              {actions.map((action, index) => (
                <Row
                  key={`${action.kind}-${action.sourceIdentityKey ?? "none"}-${index}`}
                  action={action}
                  progress={pendingBatch ? primaryProgress : (activity.get(rowKeys[input.actions.indexOf(action)]) ?? (claimedIndexes.includes(input.actions.indexOf(action)) ? "In another batch" : undefined))}
                  selected={!pendingBatch && selection.indexes.includes(input.actions.indexOf(action))}
                  onSelect={checked => { const index = input.actions.indexOf(action); selection.setIndexes(checked ? [...selection.indexes.filter(value => value !== index), index] : selection.indexes.filter(value => value !== index)); }}
                  reportId={input.reportId}
                  fingerprint={input.fingerprint}
                  allowEdit={!stale && input.status === "PENDING_REVIEW"}
                  status={input.status}
                />
              ))}
            </ul>
          )}
        </div>
      ))}
      </div>
      {input.queuedReviewBatches?.map(batch => {
        const statusLabel = batch.status === "FAILED" ? "Processing failed" : batch.status === "CANCELLED" ? "Cancelled"
          : batch.status === "LEASED" ? "Processing" : batch.status === "SUCCEEDED" ? "Completed" : "Queued";
        return <div key={batch.jobId} className="space-y-2">
          <h3 className="text-sm font-semibold text-text-primary">{statusLabel}</h3>
          <ul className="space-y-2">{batch.actions.map((action, index) =>
            <Row key={`${batch.jobId}-${index}`} action={action} reportId={batch.reportId} fingerprint={input.fingerprint}
              progress={statusLabel} selected={false} onSelect={() => undefined} allowEdit={false} status="APPROVED" />)}</ul>
          {(batch.status === "FAILED" || batch.status === "CANCELLED") &&
            <a className="inline-block py-2 text-neon-blue-400 hover:underline" href={`/admin/stock-reviews?report=${encodeURIComponent(batch.reportId)}#stock-review-detail`}>Review processing attempt</a>}
        </div>;
      })}
      {Boolean(input.pendingActions?.some(action => isSelectableStockAction(action) || action.stockDraft)) && <div className="space-y-3 rounded-lg border border-border p-4">
        <h3 className="font-semibold text-text-primary">Still awaiting your review</h3>
        <p className="text-sm text-text-secondary">These items will return to review when the earlier approval finishes. If it fails, retry the approved changes or run a fresh stock check.</p>
        <ul className="space-y-2">{input.pendingActions!.filter(action => isSelectableStockAction(action) || action.stockDraft).map((action, index) => <Row key={index} action={action} reportId={input.reportId} fingerprint={input.fingerprint} selected={false} onSelect={() => undefined} allowEdit={false} status={input.status} />)}</ul>
      </div>}
      </div>
      {input.status === "APPROVED" && <StockApplyRecoveryControls key={recoveryKey} reportId={input.reportId} fingerprint={input.fingerprint} recovery={input.applyRecovery} />}
      {stale && input.dealerId && <StaleStockReviewRecovery dealerId={input.dealerId} />}
      {!stale && input.status === "PENDING_REVIEW" &&
        <StockReviewSelectionControls onStaleReport={() => { setReportedStale(true); input.onStaleReport?.(); }} focused={input.embedded} reportId={input.reportId} fingerprint={input.fingerprint}
          actions={selectableActions} selection={selection} selectionKeys={rowKeys} claimedIndexes={claimedIndexes} onRowActivity={setActivity} />}
    </section>
  );
}
