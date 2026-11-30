"use client";

import type { LiveStockJob } from "./worker-dashboard";

export function stockJobFinished(job: LiveStockJob) {
  return ["SUCCEEDED", "FAILED", "CANCELLED"].includes(job.status);
}

function scanReviewSuffix(job: LiveStockJob): string | null {
  const count = job.reviewListingCount;
  if (job.status !== "SUCCEEDED" || job.kind !== "SCRAPE" || job.reportStatus !== "PENDING_REVIEW" ||
      count == null || !Number.isSafeInteger(count) || count < 0) return null;
  return count === 0 ? "- no new changes" : `- ${count} ${count === 1 ? "listing" : "listings"} for review`;
}

export function stockJobOutcome(job: LiveStockJob) {
  if (job.status === "FAILED" || job.reportStatus === "FAILED") return `${job.dealerName}: task failed — check the saved result`;
  if (job.status === "CANCELLED") return `${job.dealerName}: task cancelled`;
  if (job.reportStatus === "APPLIED") return `${job.dealerName}: finished — stock update applied`;
  if (job.reportStatus === "APPROVED") return `${job.dealerName}: finished — report approved, awaiting application`;
  const suffix = scanReviewSuffix(job);
  if (suffix !== null) return `${job.dealerName}: Success ${suffix}`;
  if (job.status === "SUCCEEDED" && job.reportStatus === "PENDING_REVIEW") return `${job.dealerName}: Success - check the saved result`;
  return `${job.dealerName}: finished — check the saved result`;
}
