"use client";

import { ReportableError } from "@/components/monitoring/reportable-error";
import { createContext, useContext, useId, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useStockSnapshotRefresh } from "./use-stock-snapshot";
import Link from "@/components/navigation/link";
import { changeStockResultHistory } from "@/actions/admin/stock-result-history";
import type { ResultHistoryEntry, ResultHistoryState } from "@/lib/dealer-stock-sync/result-history";

const History = createContext<{ entries: ResultHistoryEntry[]; view: ResultHistoryState }>({ entries: [], view: "active" });
const BUTTON = "min-h-11 rounded-md border border-border px-3 text-sm hover:bg-surface-elevated disabled:opacity-50";

export function StockResultHistory({ entries, view, actions, filters, matches, children }: {
  entries: ResultHistoryEntry[]; view: ResultHistoryState; actions?: ReactNode; filters?:ReactNode; matches?:(id:string)=>boolean; children: ReactNode;
}) {
  const visible = entries.filter(entry => entry.state === view);
  return <History.Provider value={{ entries:matches?entries.filter(e=>matches(e.id)):entries, view }}>
    <div className="flex flex-wrap items-center gap-3">
      <h2 id="stock-review-results" className="text-xl font-semibold text-text-primary">Results</h2>
      <nav aria-label="Result history" className="flex flex-wrap gap-2">
        {(["active", "errors", "archived", "deleted"] as const).filter(state=>state!=="errors"||entries.some(e=>e.state==="errors")).map(state => <Link key={state}
          href={`/admin/stock-reviews?history=${state}#stock-review-results`}
          aria-current={view === state ? "page" : undefined}
          className={BUTTON + " inline-flex items-center " + (state==="errors" ? (view===state?"border-red-400 text-red-400":"text-red-400") : view === state ? "border-neon-blue-500 text-neon-blue-400" : "text-text-primary")}>
          {{active:"Needs attention",errors:"Errors",archived:"Archived",deleted:"Deleted"}[state]} ({entries.filter(entry => entry.state === state).length})
        </Link>)}
      </nav>
    </div>
    {filters}
    {actions}
    <p className="text-sm text-text-secondary">Applied and no change results are archived automatically.</p>
    {visible.length === 0 ? <p className="text-sm text-text-secondary">{view === "active" ? "Nothing needs attention." : `No ${view} results.`}</p> : null}
    {children}
  </History.Provider>;
}

export function StockResultVisibility({ ids, children }: { ids: string[]; children: ReactNode }) {
  const { entries, view } = useContext(History);
  return ids.length > 0 && !ids.some(id => entries.some(entry => entry.id === id && entry.state === view)) ? null : children;
}

export function StockResultActions({ id, direct=false }: { id: string; direct?:boolean }) {
  const { entries } = useContext(History);
  const entry = entries.find(row => row.id === id);
  const router = useRouter();
  const reloadSnapshot = useStockSnapshotRefresh();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirmArchive,setConfirmArchive]=useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const unavailableId = useId();
  const [expanded, setExpanded] = useState(direct);
  if (!entry) return null;
  const disabled = pending || !entry.manageable;
  const unavailableReason = entry.kind === "job"
    ? "Finish or cancel this task before archiving or deleting its result."
    : "Finish queued work before archiving or deleting this result.";

  function run(action: "archive" | "delete" | "restore") {
    if (!entry?.manageable) return;
    setError(null);
    startTransition(async () => {
      try {
        const result = await changeStockResultHistory({ id, kind: entry.kind, action });
        if ("error" in result) { setError(result.error ?? "Could not update this result."); return; }
        setConfirmArchive(false);setConfirmDelete(false);
        if (reloadSnapshot) reloadSnapshot(); else router.refresh();
      } catch { setError("Could not update this result. Please try again."); }
    });
  }
  return <div className="ml-auto flex max-w-full flex-col items-end gap-2" aria-describedby={expanded && !entry.manageable ? unavailableId : undefined} title={!entry.manageable ? unavailableReason : undefined}>
    {!direct && <button type="button" className="min-h-10 rounded-md px-2 text-xs text-text-secondary hover:bg-surface-elevated" aria-expanded={expanded} onClick={() => { setExpanded(!expanded); setConfirmDelete(false); }}>More actions</button>}
    {expanded && <div className={direct?"":"max-w-xs space-y-2 rounded-md border border-border bg-surface-elevated p-2"}>
    {confirmArchive?<div className="text-sm">Archive this result without applying outstanding changes?
      <button type="button" disabled={disabled} className={BUTTON} onClick={()=>run("archive")}>Confirm archive</button>
      <button type="button" className={BUTTON} onClick={()=>setConfirmArchive(false)}>Cancel</button></div>:confirmDelete ? <div role="group" aria-label="Confirm result deletion" className="max-w-sm rounded-md border border-border bg-surface p-3 text-sm">
      <p>Delete this result from the results list? Listings are unaffected. You can restore it from Deleted.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" disabled={disabled} className={BUTTON + " text-red-300"} onClick={() => run("delete")}>Confirm delete</button>
        <button type="button" disabled={disabled} className={BUTTON} onClick={() => setConfirmDelete(false)}>Cancel</button>
      </div>
    </div> : <div className="flex flex-wrap justify-end gap-2">
      {entry.state === "active" || entry.state==="errors" ? <button type="button" disabled={disabled} className={BUTTON} onClick={() => direct?setConfirmArchive(true):run("archive")}>Archive</button>
        : entry.state === "archived" && entry.restoreState === "archived" ? null
          : <button type="button" disabled={disabled} className={BUTTON} onClick={() => run("restore")}>{entry.restoreState === "archived" ? "Restore to Archived" : "Restore"}</button>}
      {entry.state !== "deleted" ? <button type="button" disabled={disabled} className={BUTTON + " text-red-300"} onClick={() => setConfirmDelete(true)}>Delete</button> : null}
    </div>}
    {!entry.manageable ? <p id={unavailableId} className="max-w-xs text-xs text-text-secondary">{unavailableReason}</p> : null}
    </div>}
    {error ? <ReportableError as="p" role="alert" className="text-sm text-red-300">{error}</ReportableError> : null}
  </div>;
}
