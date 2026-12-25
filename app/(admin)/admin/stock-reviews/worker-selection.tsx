"use client";
import { createContext, useContext, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useStockSnapshotRefresh } from "./use-stock-snapshot";
import { enqueueDealerStockScrape } from "@/actions/admin/dealer-stock-sync";
import type { StockWorkerControl } from "./worker-context";
export type StockDealer = { id: string; name: string; logoUrl?: string | null; stockHiddenFromPublic?: boolean };
export function useDealerSelection(dealers: StockDealer[], controls: StockWorkerControl, hasQueuedWork = false, queuedJobIds: string[] = []) {
  const router = useRouter();
  const reloadSnapshot = useStockSnapshotRefresh();
  const [selected, setSelected] = useState<string[]>([]);
  const [autoReview, setAutoReview] = useState(false);
  const [message, setMessage] = useState("");
  const eligible = selected.filter(id => dealers.some(dealer => dealer.id === id));
  const canAct = (controls.canCommand || (Boolean(controls.requestRun) && !controls.online && !controls.pending)) && (controls.running || eligible.length > 0 || (hasQueuedWork && !autoReview));
  function startOrStop() {
    if (!canAct) return;
    if (controls.running) { controls.command("stop"); return; }
    const target = controls.target;
    const chosen = dealers.filter(dealer => eligible.includes(dealer.id));
    if (controls.requestRun) {
      void controls.requestRun(async () => {
        setMessage("");
        const ids: string[] = [];
        const queuedDealers: string[] = [];
        const failures: string[] = [];
        try {
          for (const dealer of chosen) {
            try {
              const result = await enqueueDealerStockScrape({ dealerId: dealer.id, ...(autoReview && { autoReview }) });
              if (result.error) failures.push(`${dealer.name}: ${result.error}`);
              else if (result.data?.jobId) { ids.push(result.data.jobId); queuedDealers.push(dealer.id); }
            } catch { failures.push(`${dealer.name}: request outcome is uncertain. Check run history before trying again.`); }
          }
          if (queuedDealers.length) setAutoReview(false);
          setSelected(current => current.filter(id => !queuedDealers.includes(id)));
          setMessage(`${chosen.length && !ids.length ? "No dealer scans were queued. " : ""}${failures.join(" ")}`.trim());
          return chosen.length ? ids : queuedJobIds;
        } finally { if (reloadSnapshot) reloadSnapshot(); else router.refresh(); }
      });
      return;
    }
    if (!controls.tryAcquire()) return;
    setMessage("");
    void (async () => {
      const queued: string[] = [];
      const failures: string[] = [];
      try {
        for (const dealer of chosen) {
          try {
            const result = await enqueueDealerStockScrape({ dealerId: dealer.id, ...(autoReview && { autoReview }) });
            if (result.error) failures.push(`${dealer.name}: ${result.error}`);
            else queued.push(dealer.id);
          } catch {
            failures.push(`${dealer.name}: request outcome is uncertain. Check run history before trying again.`);
          }
        }
        if (queued.length) setAutoReview(false);
        setSelected(current => current.filter(id => !queued.includes(id)));
        if (!queued.length && !(hasQueuedWork && chosen.length === 0)) { setMessage(`No dealer scans were queued. ${failures.join(" ")}`); return; }
        const outcome = await controls.dispatch("start", target);
        const issue = outcome === "ok" ? "" : outcome === "uncertain"
          ? "Start outcome is uncertain. Check the worker before retrying."
          : "The worker was not started. Check the connection before retrying.";
        setMessage([...failures, issue].filter(Boolean).join(" "));
      } finally { controls.release(); if (reloadSnapshot) reloadSnapshot(); else router.refresh(); }
    })();
  }
  return { autoReview, setAutoReview, selected: eligible, message, canAct, startOrStop,
    toggle: (id: string) => { if (!controls.pending) setSelected(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id]); },
    selectAll: () => { if (!controls.pending) setSelected(dealers.map(dealer => dealer.id)); },
    clear: () => { if (!controls.pending) setSelected([]); },
  };
}
const SelectionContext = createContext<ReturnType<typeof useDealerSelection> | null>(null);
export function StockDealerSelectionProvider({ value, children }: { value: ReturnType<typeof useDealerSelection>; children: ReactNode }) {
  return <SelectionContext.Provider value={value}>{children}</SelectionContext.Provider>;
}
export function useStockDealerSelection() {
  const value = useContext(SelectionContext);
  if (!value) throw new Error("Dealer selection requires the stock dashboard.");
  return value;
}
