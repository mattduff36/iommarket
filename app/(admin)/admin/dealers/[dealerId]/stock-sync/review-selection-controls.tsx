"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, X, Send, ListChecks, ListX } from "lucide-react";
import { useRouter } from "next/navigation";
import { reviewDealerStockSelection } from "@/actions/admin/dealer-stock-selection";
import { isApprovableStockAction, isRemovableStockAction, isDraftableStockAction, isSelectableStockAction } from "@/lib/dealer-stock-sync/selection";
import type { PlanAction } from "@/lib/dealer-stock-sync/types";
import { readSelectionKeys, sharesStockRow } from "@/lib/dealer-stock-sync/selection-batches";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { useStockSnapshotRefresh } from "../../../stock-reviews/use-stock-snapshot";
import { useOptionalStockWorkerControl } from "../../../stock-reviews/worker-context";

export interface StockReviewSelection { indexes: number[]; setIndexes: (indexes: number[]) => void }
export function StockReviewSelectionControls({ reportId, fingerprint, actions, selection, focused,
  selectionKeys, claimedIndexes = [], onRowActivity, onStaleReport }: {
  reportId: string; fingerprint: string; actions: PlanAction[]; selection: StockReviewSelection;
  focused?: boolean; selectionKeys?: string[]; claimedIndexes?: number[]; onStaleReport?: () => void;
  onRowActivity?: (activity: ReadonlyMap<string, string>) => void;
}) {
  const router = useRouter();
  const reload = useStockSnapshotRefresh();
  const worker = useOptionalStockWorkerControl();
  const requestRun = worker?.requestResultRun ?? worker?.requestRun;
  const locks = useRef(new Map<string, string>());
  const [activity, setActivity] = useState<ReadonlyMap<string, string>>(locks.current);
  const [feedback, setFeedback] = useState<{error?: string; message?: string}>({});
  const rowKeys = useMemo(() => selectionKeys ?? readSelectionKeys(null, fingerprint, actions.length), [selectionKeys, fingerprint, actions.length]);
  const latest = useRef({ rowKeys, selection });
  latest.current = { rowKeys, selection };
  const publishActivity = useCallback(() => {
    const next = new Map(locks.current);
    setActivity(next);
    onRowActivity?.(next);
  }, [onRowActivity]);
  // Once the refreshed report reflects an accepted action, its persisted job owns the row.
  useEffect(() => {
    const remaining = new Set(rowKeys);
    let changed = false;
    for (const [key, label] of locks.current) {
      if (label !== "Submitting..." && !remaining.has(key)) {
        locks.current.delete(key);
        changed = true;
      }
    }
    if (changed) publishActivity();
  }, [rowKeys, publishActivity]);
  const claimed = new Set(claimedIndexes);
  const available = (index: number) => Boolean(actions[index]) && !claimed.has(index) && !activity.has(rowKeys[index]);
  const chosenIndexes = selection.indexes.filter(available);
  const chosen = chosenIndexes.map(index => actions[index]);
  const eligible = actions.flatMap((action, index) => available(index) && isApprovableStockAction(action) ? [index] : []);
  const blocked = actions.flatMap((action, index) => available(index) && isSelectableStockAction(action) && (action.kind === "blocked" || action.kind === "conflict") ? [index] : []);
  const canApprove = chosen.length > 0 && chosen.every(isApprovableStockAction);
  const canRemove = chosen.length > 0 && chosen.every(isRemovableStockAction);
  const hasRemoval = chosen.some(isRemovableStockAction);
  const canDraft = chosen.length > 0 && chosen.every(isDraftableStockAction);
  async function run(operation: "approve" | "remove" | "reject" | "draft", actionIndexes: number[]) {
    const queuesJob = operation === "approve" || operation === "remove";
    if (!actionIndexes.length || (queuesJob && worker && (!requestRun || worker.stopping))) return;
    if (actionIndexes.some(index => claimed.has(index))) return;
    const submitted = new Set(actionIndexes.map(index => rowKeys[index]));
    const selectedRows = actionIndexes.map(index => actions[index]);
    const keys = new Set(rowKeys.filter((key, index) => submitted.has(key) || selectedRows.some(row => sharesStockRow(row, actions[index]))));
    if ([...keys].some(key => locks.current.has(key))) return;
    for (const key of keys) locks.current.set(key, "Submitting...");
    publishActivity();
    setFeedback({});
    let accepted = false;
    try {
      const perform = async (): Promise<string[]> => {
        const result = await reviewDealerStockSelection({ reportId, fingerprint, operation, actionIndexes,
          selectionKeys: [...submitted] });
        if ("error" in result) {
          setFeedback({error: result.error ?? "Could not update this review."});
          if ("staleReport" in result && result.staleReport === true && onStaleReport) onStaleReport();
          else if (reload) reload(); else router.refresh();
          return [];
        }
        accepted = true;
        for (const key of keys) {
          if (submitted.has(key)) locks.current.set(key, queuesJob ? "Queued" : "Saved");
          else locks.current.delete(key);
        }
        publishActivity();
        const current = latest.current;
        current.selection.setIndexes(current.selection.indexes.filter(index =>
          current.rowKeys[index] && !keys.has(current.rowKeys[index])));
        setFeedback({message: "warning" in result && typeof result.warning === "string" ? result.warning : operation === "remove" ? "Selected removals queued. Listings will be taken down; other items remain for review." : operation === "approve" ? "Selected listings queued for approval. Other items remain for review." : operation === "draft" ? "Selected listings sent to the dealer's drafts." : "Selected items cleared. Listings have not been deleted."});
        if (reload) reload(); else router.refresh();
        return result.data.jobId ? [result.data.jobId] : [];
      };
      if (queuesJob && requestRun) await requestRun(perform);
      else await perform();
    } catch {
      setFeedback({error: "The request outcome is uncertain. Refresh and check the current task."});
      if (reload) reload(); else router.refresh();
    } finally {
      if (!accepted) {
        for (const key of keys) locks.current.delete(key);
        publishActivity();
      }
    }
  }
  const appUnavailable = Boolean(worker && (!requestRun || worker.stopping));
  const actionClass = "min-h-11 shrink-0 gap-1.5 rounded-md px-2 text-xs font-medium normal-case not-italic tracking-normal";
  return <footer className="shrink-0 space-y-2 border-t border-border bg-surface p-2" aria-label="Review actions">
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
    {(!focused || chosen.length > 0) && <><div className="flex shrink-0 items-center gap-1">
      <p className="whitespace-nowrap text-xs font-semibold tabular-nums text-text-primary" aria-live="polite">{chosen.length} selected</p>
      <Button type="button" variant="ghost" size="sm" onClick={() => selection.setIndexes([])} disabled={!chosen.length}
        title="Clear selection" className="min-h-11 min-w-9 px-2 text-text-secondary"><X size={14} aria-hidden="true" /><span className="sr-only">Clear selection</span></Button>
    </div>
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Selected listing actions">
      <Button type="button" variant="ghost" aria-label={hasRemoval ? "Approve selected removals" : "Approve selected"}
        title={hasRemoval ? "Select only removal suggestions to take those listings down. Listings are not deleted." : canApprove ? "Queue the selected eligible additions and updates." : "Select eligible additions or updates. Blocked items and removals cannot be approved here."}
        className={`${actionClass} bg-neon-blue-600 text-white hover:bg-neon-blue-500 hover:text-white`}
        disabled={appUnavailable || !(hasRemoval ? canRemove : canApprove)} onClick={() => run(hasRemoval ? "remove" : "approve", chosenIndexes)}>
        <Check className="size-4 shrink-0" aria-hidden="true" /><span>{hasRemoval ? "Approve removal" : "Approve"}</span>
      </Button>
      <Button type="button" variant="ghost" aria-label="Send selected to dealer drafts"
        title={canDraft ? "Send selected items to dealer drafts. Live listings remain live." : "Select items with a safe source identity. Resolve protected or conflicting listings first."}
        className={`${actionClass} border border-border bg-surface-elevated text-text-primary`}
        disabled={!canDraft} onClick={() => run("draft", chosenIndexes)}>
        <Send className="size-4 shrink-0" aria-hidden="true" /><span>To drafts</span>
      </Button>
      <Button type="button" variant="ghost" aria-label="Reject and clear selected" title="Reject and clear selected suggestions. Existing listings are not deleted."
        className={`${actionClass} text-neon-red-400 hover:bg-neon-red-500/10 hover:text-neon-red-400`}
        disabled={!chosen.length} onClick={() => run("reject", chosenIndexes)}>
        <X className="size-4 shrink-0" aria-hidden="true" /><span>Reject</span>
      </Button>
    </div>
    </>}
    {(!focused || !chosen.length) && <div className="ml-auto flex flex-wrap items-center gap-1" role="group" aria-label="Whole review actions">
      <Button type="button" variant="ghost" aria-label={`Approve all eligible (${eligible.length})`}
        title="Approve all eligible additions and updates. Blocked items and removals are excluded."
        className="min-h-11 gap-1.5 px-2 text-xs font-medium normal-case not-italic text-neon-blue-400 hover:text-neon-blue-400"
        disabled={appUnavailable || !eligible.length} onClick={() => run("approve", eligible)}>
        <ListChecks className="size-4 shrink-0" aria-hidden="true" />Approve eligible <span className="tabular-nums">({eligible.length})</span>
      </Button>
      <Button type="button" variant="ghost" aria-label={`Reject and clear all blocked (${blocked.length})`}
        title="Reject and clear all blocked and conflicting suggestions. Existing listings are unaffected."
        className="min-h-11 gap-1.5 px-2 text-xs font-medium normal-case not-italic text-neon-red-400 hover:bg-neon-red-500/10 hover:text-neon-red-400"
        disabled={!blocked.length} onClick={() => run("reject", blocked)}>
        <ListX className="size-4 shrink-0" aria-hidden="true" />Clear blocked <span className="tabular-nums">({blocked.length})</span>
      </Button>
    </div>}
    </div>
    {feedback.error && <Alert status="error">{feedback.error}</Alert>}
    {feedback.message && <Alert status="success">{feedback.message}</Alert>}
  </footer>;
}
