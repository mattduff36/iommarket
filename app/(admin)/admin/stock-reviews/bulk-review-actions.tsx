"use client";

import { useEffect, useRef, useState } from "react";
import { ListChecks, ListX } from "lucide-react";
import { reviewDealerStockSelection } from "@/actions/admin/dealer-stock-selection";
import { isApprovableStockAction, isSelectableStockAction } from "@/lib/dealer-stock-sync/selection";
import { sharesStockRow } from "@/lib/dealer-stock-sync/selection-batches";
import type { PlanAction } from "@/lib/dealer-stock-sync/types";
import { useStockSnapshotRefresh } from "./use-stock-snapshot";
import { useOptionalStockWorkerControl } from "./worker-context";

type Report = { id: string; name: string; fingerprint: string; actions: PlanAction[]; keys: string[]; claimed: PlanAction[] };
type Operation = "approve" | "reject";

export function BulkReviewActions({ reports, disabled, scope }: { scope?:string; reports: Report[]; disabled: boolean }) {
  const worker = useOptionalStockWorkerControl();
  const refresh = useStockSnapshotRefresh();
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  useEffect(()=>{
    if(!/^\d+ (queued for approval|blocked suggestions cleared)\.$/.test(feedback))return;
    const timer=setTimeout(()=>setFeedback(""),5000);
    return ()=>clearTimeout(timer);
  },[feedback]);
  const [confirmation,setConfirmation]=useState<{operation:Operation;signature:string}|null>(null);
  const batches = reports.map(report => {
    const approve: number[] = [];
    const reject: number[] = [];
    report.actions.forEach((action, index) => {
      if (report.claimed.some(row => sharesStockRow(row, action))) return;
      if (isApprovableStockAction(action)) approve.push(index);
      if (isSelectableStockAction(action) && (action.kind === "blocked" || action.kind === "conflict")) reject.push(index);
    });
    return { report, approve, reject };
  });
  const signature=JSON.stringify(batches.map(b=>[b.report.id,b.report.fingerprint,b.approve,b.reject]));
  const requestRun = worker?.requestResultRun ?? worker?.requestRun;
  async function run(operation: Operation) {
    if (locked.current || disabled) return;
    locked.current = true;
    setBusy(true);
    setFeedback("");
    async function submit() {
      const jobs: string[] = [];
      const messages: string[] = [];
      let count = 0;
      for (const batch of batches) {
        const { report } = batch;
        const indexes = batch[operation];
        if (!indexes.length) continue;
        try {
          const result = await reviewDealerStockSelection({ reportId: report.id, fingerprint: report.fingerprint,
            operation, actionIndexes: indexes, selectionKeys: indexes.map(index => report.keys[index]) });
          if ("error" in result) {
            messages.push(report.name + ": " + result.error);
            continue;
          }
          count += indexes.length;
          if (result.data.jobId) jobs.push(result.data.jobId);
          if ("warning" in result && result.warning) messages.push(report.name + ": " + result.warning);
        } catch {
          messages.push(report.name + ": Could not confirm the outcome. Check the refreshed result.");
        }
      }
      setFeedback([count + (operation === "approve" ? " queued for approval." : " blocked suggestions cleared."), ...messages].join(" "));
      refresh?.();
      return jobs;
    }
    try {
      if (operation === "approve") await requestRun?.(submit);
      else await submit();
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return <>
    <div role="group" aria-label={scope??"Actions for displayed results"} className="ml-auto flex flex-wrap items-center gap-2">
      {(["approve", "reject"] as const).map(operation => {
        const approve = operation === "approve";
        const Icon = approve ? ListChecks : ListX;
        const count = batches.reduce((sum, batch) => sum + batch[operation].length, 0);
        return <button type="button" key={operation} disabled={disabled || busy || !count || (approve && (!requestRun || worker?.stopping))}
          title={approve ? "Queue eligible additions and updates in this group. Proposed removals stay in review." : "Clear blocked and conflicting suggestions in this group. Existing listings are unaffected."}
          className={"inline-flex min-h-9 pointer-coarse:min-h-11 items-center gap-2 rounded-md border border-border px-3 text-sm hover:bg-surface-elevated disabled:opacity-50 " + (approve ? "text-neon-blue-400" : "text-neon-red-400")}
          onClick={() => scope?setConfirmation({operation,signature}):run(operation)}><Icon size={16} aria-hidden="true" />{approve ? "Approve eligible" : "Clear blocked"} ({count})</button>;
      })}
    </div>
    {confirmation&&signature===confirmation.signature&&<div className="flex w-full flex-wrap items-center gap-2 rounded-md border border-border bg-surface-elevated p-3 text-sm">
      <span>{confirmation.operation==="approve"?"Approve eligible changes":"Clear blocked suggestions"} ({batches.reduce((sum,b)=>sum+b[confirmation.operation].length,0)}) · {scope}?</span>
      <button type="button" className="min-h-11 px-3 text-neon-blue-400" disabled={busy||disabled} onClick={()=>{setConfirmation(null);void run(confirmation.operation);}}>Confirm</button>
      <button type="button" className="min-h-11 px-3" onClick={()=>setConfirmation(null)}>Cancel</button>
    </div>}
    {(busy || feedback) && <p role="status" className="w-full text-right text-sm text-text-secondary">{busy ? "Processing results…" : feedback}</p>}
  </>;
}
