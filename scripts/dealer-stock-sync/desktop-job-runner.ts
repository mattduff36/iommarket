import { DEALER_PRO_PHOTO_LIMIT } from "../../lib/listings/photo-limits";
import { DesktopJobError, type DesktopJobsClient, type DesktopLease } from "./desktop-jobs-client";
import type { CanonicalVehicle, PipelineResult } from "./types";

export interface DesktopEvent {
  type: "status" | "job" | "error" | "check";
  state: string;
  message: string;
  jobId?: string;
}
const VEHICLE_FIELDS = [
  "condition", "galleryComplete",
  "dealerKey", "sourceKey", "platform", "sourceVehicleId", "registration", "vin", "stockReference",
  "make", "model", "derivative", "year", "firstRegistrationDate", "mileage", "pricePence", "isPoa",
  "fuel", "transmission", "bodyType", "colour", "doors", "seats", "engineSize", "enginePower", "vehicleType",
  "description", "locationName", "detailUrl", "availability", "sourceCreatedAt", "sourceUpdatedAt", "scrapedAt",
] as const satisfies readonly (keyof CanonicalVehicle)[];

/** Explicit raw projection; the server alone builds the review, fingerprint and plan. */
export function desktopScrapeSubmission(result: PipelineResult) {
  if (result.sourceResults.length > 20 || result.sourceResults.reduce((sum, source) => sum + source.vehicles.length, 0) > 2_000) {
    throw new DesktopJobError("invalid-request");
  }
  const sourceResults = result.sourceResults.map(source => ({
    dealerKey: source.dealerKey, sourceKey: source.sourceKey, platform: source.platform,
    status: source.status, error: source.error ? "The source did not complete." : null,
    startUrl: source.startUrl, pagesFetched: source.pagesFetched,
    advertisedCount: source.advertisedCount, rawCount: source.rawCount,
    // Missing completeness evidence remains missing: never fabricate a complete scrape.
    paginationIssue: source.paginationIssue, detailMissing: source.detailMissing, paginationUncertain: source.paginationUncertain,
    vehicles: source.vehicles.map(vehicle => ({
      ...Object.fromEntries(VEHICLE_FIELDS.map(key => [key, vehicle[key]])),
      imageUrls: [...new Set(vehicle.imageUrls)].slice(0, DEALER_PRO_PHOTO_LIMIT),
      provenance: {
        startUrl: vehicle.provenance.startUrl,
        sourceKeys: [...vehicle.provenance.sourceKeys],
        rawIdentityHints: [...vehicle.provenance.rawIdentityHints],
      },
    })),
  }));
  const submission = { sourceResults, scrapeStartedAt: result.scrapeStartedAt, scrapeFinishedAt: result.scrapeFinishedAt };
  if (Buffer.byteLength(JSON.stringify(submission), "utf8") > 36 * 1024 * 1024 ||
      result.sourceResults.some(source => source.vehicles.some(v => v.description?.length > 4000))) {
    throw new DesktopJobError("invalid-request");
  }
  return submission;
}

export interface DesktopWatchOptions {
  client: DesktopJobsClient;
  scrape: (registryKey: string) => Promise<PipelineResult>;
  isStopped: () => boolean;
  emit: (event: DesktopEvent) => void;
  wait?: (ms: number) => Promise<void>;
  heartbeatMs?: number;
}

/** A stop drains both already leased jobs, including every approved photo step. */
export async function runDesktopWatch(options: DesktopWatchOptions): Promise<void> {
  const { client, scrape, isStopped, emit } = options;
  const jobEvent = (job: DesktopLease, state: string, message: string) =>
    emit({ type: "job", state, message, jobId: job.id });

  async function scrapeJob(job: DesktopLease) {
    let pendingHeartbeat: Promise<void> | undefined;
    let heartbeatFailure: unknown;
    let heartbeatFailed = false;
    const timer = setInterval(() => {
      if (pendingHeartbeat || heartbeatFailed) return;
      pendingHeartbeat = client.heartbeat(job).catch(error => {
        heartbeatFailed = true;
        heartbeatFailure = error;
      }).finally(() => { pendingHeartbeat = undefined; });
    }, options.heartbeatMs ?? 60_000);
    let result: PipelineResult | undefined;
    try {
      try { result = await scrape(job.registryKey); }
      catch { /* Only a fixed failure reason may leave this process. */ }
    } finally {
      clearInterval(timer);
      await pendingHeartbeat;
    }
    // A lost heartbeat may already have extended the lease. Stop; do not guess or retry.
    if (heartbeatFailed) throw heartbeatFailure;
    if (!result) {
      await client.fail(job, "source_unavailable");
      throw new DesktopJobError("job-failed");
    }
    let submission: ReturnType<typeof desktopScrapeSubmission>;
    try { submission = desktopScrapeSubmission(result); }
    catch {
      await client.fail(job, "incomplete");
      throw new DesktopJobError("job-failed");
    }
    let status: Awaited<ReturnType<DesktopJobsClient["submit"]>>;
    try { status = await client.submit(job, submission); }
    catch (error) {
      // A definite rejection has not saved a report. Finish this owned job so
      // the page can show failure; ambiguous transport outcomes stay untouched.
      if (error instanceof DesktopJobError && error.reason === "invalid-request") {
        await client.fail(job, "incomplete");
        throw new DesktopJobError("job-failed");
      }
      throw error;
    }
    if (status !== "succeeded") throw new DesktopJobError("job-failed");
    jobEvent(job, "processing-finished", "The scan was processed. Check Stock Reviews for the report and any required approval.");
  }

  async function processJob(job: DesktopLease) {
    jobEvent(job, "processing", "Processing a queued stock job.");
    try {
      if (job.kind === "SCRAPE") await scrapeJob(job);
      else {
        jobEvent(job, "staging-photos", "The server is preparing approved photos and applying the reviewed report.");
        let result: Awaited<ReturnType<DesktopJobsClient["step"]>>;
        do { result = await client.step(job); } while (result === "continue");
        if (result !== "succeeded") throw new DesktopJobError("job-failed");
        jobEvent(job, "applied", "iTrader confirmed that the approved stock report was applied.");
      }
      return true;
    } catch (error) {
      // A confirmed terminal failure belongs to this job, not the whole queue.
      // Uncertain writes and lost authorisation still require reconciliation.
      if (!(error instanceof DesktopJobError) || error.reason !== "job-failed") throw error;
      jobEvent(job, "job-failed", "This job failed. Continuing with the remaining queued jobs.");
      return false;
    }
  }

  // At most one auto-apply overlaps one scan. The server still serializes
  // a binding, and the client still paces all requests on one connection.
  let applying: Promise<void> | undefined;
  let failure: { error: unknown } | undefined;
  const stopped = () => isStopped() || Boolean(failure);
  async function drain() {
    await applying;
    applying = undefined;
    if (failure) throw failure.error;
  }

  emit({ type: "status", state: "ready", message: "Manual worker ready. Already queued jobs may be processed." });
  try {
    let prefetched: DesktopLease | null = null;
    while (prefetched || !stopped()) {
      const job: DesktopLease | null = prefetched ?? await client.lease(stopped);
      prefetched = null;
      if (!job) break;
      if (job.kind === "APPLY") await drain();
      const success = await processJob(job);
      if (!success || job.kind !== "SCRAPE" || !client.followUp || stopped()) continue;
      await drain();
      if (stopped()) break;
      const followUp = await client.followUp(job, stopped);
      if (followUp) {
        const next: Promise<DesktopLease | null> | undefined = client.nextScan?.(job, stopped);
        applying = processJob(followUp).then(() => undefined, error => { failure = { error }; });
        prefetched = await next ?? null;
      }
    }
  } finally {
    await drain();
  }
  emit({ type: "status", state: "stopped", message: "Worker stopped. No further job will be taken." });
}
