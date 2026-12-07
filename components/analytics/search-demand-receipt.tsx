"use client";
import { useEffect } from "react";
import { consumeSearchSubmission } from "@/lib/analytics/search-submission";

export function SearchDemandReceipt({ id, recordAction }: { id: string; recordAction: () => Promise<void> }) {
  useEffect(() => {
    if (consumeSearchSubmission(id)) void recordAction().catch(() => { /* Measurement can be interrupted by navigation. */ });
  }, [id, recordAction]);
  return null;
}
