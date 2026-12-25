"use client";
import { StockWorkerCommandButton } from "./worker-command-button";
import styles from "./worker-progress.module.css";
import { DealerLogo } from "@/components/dealers/dealer-logo";
import { Check } from "lucide-react";
import { useStockWorkerControl } from "./worker-context";
import { useStockDealerSelection, type StockDealer } from "./worker-selection";
function dealerInitials(name: string) {
  const words = name.trim().split(/\s+/);
  const first = words[0] ?? "";
  if (/^[A-Z&]{2,}$/.test(first)) return first.slice(0, 3);
  return words.filter(word => /^[A-Z]/.test(word)).slice(0, 2).map(word => word[0]).join("");
}

export function StockDealerPicker({ dealers, unavailable = [], retainOnDisconnect = false, outstandingDealers }: { outstandingDealers?: Set<string>; retainOnDisconnect?: boolean; dealers: StockDealer[]; unavailable?: { id: string; name: string; reason: string }[] }) {
  const controls = useStockWorkerControl();
  const selection = useStockDealerSelection();
  if (!controls.online && !retainOnDisconnect && !controls.requestRun) return null;
  const count = selection.selected.length;
  const prior = selection.selected.filter(id => outstandingDealers?.has(id)).length;
  const scanLabel = selection.autoReview && count ? `Scan & review ${count} ${count === 1 ? "dealer" : "dealers"}` : count ? `Scan ${count} ${count === 1 ? "dealer" : "dealers"}` : selection.canAct ? "Start queued work" : "Scan dealers";
  return <section data-stock-review-editing={controls.pending ? "true" : undefined} className="space-y-4 rounded-xl border border-border p-4 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <h2 className="text-lg font-semibold text-text-primary">Choose dealers to scrape</h2>
      <div className="flex items-center gap-1">
        <span className="text-sm tabular-nums text-text-secondary">{count} selected</span>
        {dealers.length ? <button type="button" disabled={controls.pending || (!controls.online && !controls.requestRun)} onClick={selection.selected.length === dealers.length ? selection.clear : selection.selectAll} className="min-h-11 rounded-md px-3 text-sm text-neon-blue-400 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neon-blue-400 disabled:opacity-50">{selection.selected.length === dealers.length ? "Clear selection" : "Select all"}</button> : <p className="text-sm text-text-secondary">No dealers have a verified website source.</p>}
      </div>
    </div>
    <fieldset disabled={controls.pending || (!controls.online && !controls.requestRun)} className={styles.dealerGrid}>
      <legend className="sr-only">Enabled dealers with a Pro account</legend>
      {dealers.map(dealer => <label key={dealer.id} className="relative cursor-pointer">
        <input type="checkbox" aria-label={dealer.name} aria-describedby={dealer.stockHiddenFromPublic ? `stock-access-${dealer.id}` : undefined} className="peer sr-only" checked={selection.selected.includes(dealer.id)} onChange={() => selection.toggle(dealer.id)} />
        <span className="flex h-full min-h-12 items-center gap-2 rounded-lg border border-border bg-surface px-2.5 py-1 text-text-primary transition-colors hover:border-neon-blue-400 peer-checked:border-neon-blue-400 peer-checked:bg-neon-blue-500/10 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-neon-blue-400 peer-disabled:cursor-not-allowed peer-disabled:opacity-50 motion-reduce:transition-none">
          <span aria-hidden="true" className="shrink-0">
            <DealerLogo dealerName={dealer.name} logoUrl={dealer.logoUrl ?? null} fallbackText={dealerInitials(dealer.name)}
              className="size-8 rounded-lg border border-white/10 bg-graphite-800 font-heading text-[10px] text-slate-300" imageClassName="p-0.5" />
          </span>
          <span className="min-w-0 flex-1 break-words font-heading text-xs leading-[1.25] font-semibold">{dealer.name}{dealer.stockHiddenFromPublic && <span id={`stock-access-${dealer.id}`} className="mt-1 block font-sans font-normal text-amber-400">Stock hidden from public marketplace</span>}</span>
          <span aria-hidden="true" className={`flex size-4 shrink-0 items-center justify-center rounded-full border ${selection.selected.includes(dealer.id) ? "border-neon-blue-400 bg-neon-blue-600 text-white" : "border-border text-transparent"}`}><Check size={11} strokeWidth={3} /></span>
        </span>
      </label>)}
    </fieldset>
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
      {dealers.length > 0 && <div className="min-w-0 flex-[1_1_18rem]">
        <label className="inline-flex min-h-9 cursor-pointer items-center gap-2.5 text-sm font-semibold">
          <input type="checkbox" role="switch" checked={selection.autoReview}
            disabled={controls.pending || controls.running} aria-describedby="auto-review-help"
            onChange={event => selection.setAutoReview(event.target.checked)} className="peer sr-only" />
          <span aria-hidden="true" className="flex h-5 w-9 items-center rounded-full bg-graphite-700 p-0.5 ring-1 ring-border transition-colors peer-checked:bg-neon-blue-600 peer-checked:[&>span]:translate-x-4 peer-focus-visible:ring-2 peer-focus-visible:ring-neon-blue-400 peer-disabled:opacity-50">
            <span className="size-4 rounded-full bg-white motion-safe:transition-transform" />
          </span>
          Auto-review
        </label>
        <div id="auto-review-help" className="mt-0.5 max-w-xl text-xs leading-relaxed text-text-secondary">
          {selection.autoReview ? "Publish eligible changes, clear blocked suggestions and resolve photo warnings where safe after each scan."
            : "Review listing changes yourself after scanning."}
          {selection.autoReview && prior > 0 && <p className="mt-1 text-amber-300" role="status">
            {prior} selected {prior === 1 ? "dealer has" : "dealers have"} outstanding results. Only fresh results will be auto-reviewed.
          </p>}
        </div>
      </div>}
      <StockWorkerCommandButton {...controls} pendingCommand={Boolean(controls.pendingCommand)}
        startLabel={scanLabel} iconOnly={controls.running} disabled={!selection.canAct} onClick={selection.startOrStop} />
    </div>
    {unavailable.length ? <details className="text-sm text-text-secondary"><summary className="cursor-pointer py-2">Unavailable dealers ({unavailable.length})</summary><ul className="mt-2 space-y-2">{unavailable.map(dealer => <li key={dealer.id}><span className="font-medium">{dealer.name}</span> · {dealer.reason}</li>)}</ul></details> : null}
    {selection.message ? <p role="status" className="text-sm text-text-secondary">{selection.message}</p> : null}
  </section>;
}
