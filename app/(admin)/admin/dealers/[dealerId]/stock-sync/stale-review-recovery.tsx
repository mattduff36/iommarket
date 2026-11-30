"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { enqueueDealerStockScrape } from "@/actions/admin/dealer-stock-sync";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useOptionalStockWorkerControl } from "../../../stock-reviews/worker-context";
import { useStockSnapshotRefresh } from "../../../stock-reviews/use-stock-snapshot";

export function StaleStockReviewRecovery({ dealerId }: { dealerId: string }) {
  const worker = useOptionalStockWorkerControl();
  const refresh = useStockSnapshotRefresh();
  const router = useRouter();
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [queued, setQueued] = useState(false);
  const [error, setError] = useState("");
  async function run() {
    if (!worker?.requestRun || lock.current || queued) return;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      await worker.requestRun(async () => {
        try {
          const result = await enqueueDealerStockScrape({ dealerId });
          if (!result.data) {
            setError(result.error ?? "Could not queue a fresh check.");
            return [];
          }
          setQueued(true);
          if (refresh) refresh(); else router.refresh();
          return result.data.jobId ? [result.data.jobId] : [];
        } catch {
          setError("The request outcome is uncertain. Check the dealer queue before trying again.");
          return [];
        }
      });
    } catch {
      setError("The worker request outcome is uncertain. Check the dealer queue before trying again.");
    } finally {
      lock.current = false;
      setPending(false);
    }
  }
  return <div className="shrink-0 space-y-2 rounded-lg border border-border bg-surface p-3">
    <p className="text-sm text-text-secondary">This saved review is out of date. Marking it out of date did not remove any listings. Run a fresh check for this dealer to review their current stock.</p>
    <Button type="button" size="sm" className="min-h-11" onClick={() => void run()}
      disabled={queued || pending || !worker?.requestRun || worker.pending || worker.stopping}>
      {queued ? "Fresh dealer check queued" : "Run fresh dealer check"}
    </Button>
    {error && <Alert status="error">{error}</Alert>}
  </div>;
}
