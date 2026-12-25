import type { uploadPreviewPackImages, PreviewUploadedImage } from "../../lib/preview-packs/upload";
import { selectionParent, selectionStockFingerprint } from "../../lib/dealer-stock-sync/selection-batches";
import { completeSelectionBatch, loadSelectionBatchForApply } from "../../lib/dealer-stock-sync/selection-batch-store";
import { calculateExpiryDate } from "../../lib/listing-status";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Prisma } from "@prisma/client";
import { assertWorkerEnabled } from "../../lib/dealer-stock-sync/worker-guard";
import { applyFrozenPlan, type ApplyWriter } from "../../lib/dealer-stock-sync/apply";
import { scrapeFailureReason, type SourceCompleteness } from "../../lib/dealer-stock-sync/completeness";
import { dealerSyncBlockReason } from "../../lib/dealer-stock-sync/eligibility";
import { matchesStockFingerprint, type FingerprintSnapshot } from "../../lib/dealer-stock-sync/fingerprint";
import { loadStockSyncSnapshot } from "../../lib/dealer-stock-sync/snapshot";
import { ADMIN_SCOPED_LEASE_JOB_SQL, LEASE_JOB_SQL, SCOPED_LEASE_JOB_SQL } from "../../lib/dealer-stock-sync/lease";
import { partialRows, type PartialReview } from "../../lib/dealer-stock-sync/partial-review";
import { buildStockSyncPlan } from "../../lib/dealer-stock-sync/plan";
import { autoReview } from "../../lib/dealer-stock-sync/auto-review";
import { persistCompleteScrape, persistFailedScrape } from "../../lib/dealer-stock-sync/persist-report";
import { getDealerStockRegistryOption } from "../../lib/dealer-stock-sync/registry-catalog";
import { db } from "../../lib/db";
import { getDealer } from "./registry";
import { galleryRuns } from "../../lib/dealer-stock-sync/gallery";
import { attachGalleries } from "../../lib/dealer-stock-sync/gallery-attach";
import { dealerPhotoLimit } from "../../lib/listings/photo-limits";
import { removeMissingStock } from "./auto-remove";
import { takeDownManagedListing } from "./take-down";
import { liveReviewEvidence } from "./live-review-evidence";
import { withReviewEvidence } from "./reviewed-source";
import { inventoryFromReconciled } from "./to-inventory";
import type { PipelineResult } from "./types";

const LEASE_MS = 15 * 60 * 1000;
const APPLY_RETRY_START_WINDOW_MS = 30_000;

/** CLI calls omit this and keep assertWorkerEnabled. The jobs API passes a closed-over environment check. */
export type DealerStockSyncGuard = () => void;
/** Server-owned cleanup policy for images already persisted by the step API. */
export type DealerStockImageCleanup = (images: PreviewUploadedImage[]) => Promise<void>;

function safeError(error: unknown) {
  if (error instanceof Error && error.name === "StalePlanError") return error.message;
  return "Stock sync job failed.";
}

function failedScrapeReportId(result: unknown) {
  if (!result || typeof result !== "object" || (result as { status?: unknown }).status !== "FAILED") return null;
  const id = (result as { id?: unknown }).id;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    throw new Error("Stock sync job failed.");
  }
  return id;
}

function terminalJobData(result: unknown, finishedAt: Date) {
  const reportId = failedScrapeReportId(result);
  if (!reportId) return { status: "SUCCEEDED" as const, finishedAt, leaseExpiresAt: null, error: null };
  return { status: "FAILED" as const, finishedAt, leaseExpiresAt: null, error: "Stock sync job failed.", reportId };
}

function scrapeDiagnostics(result: PipelineResult) {
  return result.sourceResults.map((source) => ({
    sourceKey: source.sourceKey,
    status: source.status,
    count: source.vehicles.length,
  }));
}

function completenessFrom(result: PipelineResult): SourceCompleteness[] {
  return result.sourceResults.map((source) => ({
    status: source.status,
    vehicleCount: source.vehicles.length,
    advertisedCount: source.advertisedCount,
    pagesFetched: source.pagesFetched,
    detailMissing: source.detailMissing ?? 1,
    paginationUncertain: source.paginationUncertain !== false,
  }));
}

async function scrapeJob(
  job: LeasedJob,
  scrape: (registryKey: string) => Promise<PipelineResult>,
  guard: DealerStockSyncGuard = assertWorkerEnabled,
) {
  guard();
  const fenced = <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) => withLease(job, work, guard, 180_000);
  const binding = await db.dealerStockSourceBinding.findUnique({
    where: { id: job.bindingId },
    select: {
      registryKey: true,
      verifiedAt: true,
      dealerId: true,
      dealer: {
        select: {
          isAdminPreview: true,
          user: { select: { id: true, role: true, disabledAt: true, deletedAt: true, regionId: true } },
        },
      },
    },
  });
  if (!binding || !binding.verifiedAt || binding.dealerId !== job.dealerId ||
      (job.payload as {registryKey?: string}).registryKey !== binding.registryKey) throw new Error("Binding changed");
  const block = dealerSyncBlockReason({
    isAdminPreview: binding.dealer.isAdminPreview,
    role: binding.dealer.user.role,
    disabledAt: binding.dealer.user.disabledAt,
    deletedAt: binding.dealer.user.deletedAt,
  });
  if (block || !getDealerStockRegistryOption(binding.registryKey)) {
    await fenced((tx) =>
      persistFailedScrape(tx, {
        bindingId: job.bindingId,
        dealerId: job.dealerId,
        scrapeRunId: job.id,
        failureReason: block ?? "unknown-registry",
        jobId: job.id,
      }),
    );
    return;
  }
  const dealer = getDealer(binding.registryKey);
  if (dealer.status !== "confirmed" || !dealer.sources.some((source) => source.startUrl)) {
    await fenced((tx) =>
      persistFailedScrape(tx, {
        bindingId: job.bindingId,
        dealerId: job.dealerId,
        scrapeRunId: job.id,
        failureReason: "registry-not-runnable",
        jobId: job.id,
      }),
    );
    return;
  }
  const result = await scrape(binding.registryKey).catch(() => null);
  if (!result) {
    await fenced(tx => persistFailedScrape(tx, { bindingId: job.bindingId, dealerId: job.dealerId,
      scrapeRunId: job.id, jobId: job.id, failureReason: "source-failed" }));
    return;
  }
  const inventory = inventoryFromReconciled(result.reconciled);
  const keys = inventory.map(vehicle => vehicle.sourceIdentityKey);
  const uncertainIdentity = keys.some(key => !key) || new Set(keys).size !== keys.length ||
    result.reconciled.some(vehicle => vehicle.identityConflict);
  const incomplete = !result.canArchive || !inventory.length || result.sourceResults.length !== dealer.sources.length ||
    dealer.sources.some(config => {
      const source = result.sourceResults.find(s => s.sourceKey === config.key);
      return !source || source.dealerKey !== binding.registryKey || source.startUrl !== config.startUrl || source.error != null || source.pagesFetched < 1 ||
        (source.rawCount != null && source.rawCount !== source.vehicles.length) ||
        (source.advertisedCount != null && source.advertisedCount !== source.vehicles.length) ||
        (source.vehicles.length === 0 && source.advertisedCount !== 0);
    });
  const failure = scrapeFailureReason(completenessFrom(result)) ??
    (uncertainIdentity ? "identity-uncertain" : incomplete ? "partial-inventory" : null);
  if (failure) {
    await fenced(async tx => {
      let partialReview: PartialReview | undefined;
      const source = result.sourceResults[0];
      if (binding.registryKey === "bcc-cars" && failure === "pagination-uncertain" &&
        result.sourceResults.length === 1 && source?.status === "ok") {
        const issue = source.paginationIssue ?? { code: "unknown" as const, page: 1 };
        const rows: PartialReview["rows"] = [];
        if (!uncertainIdentity && source.detailMissing === 0 && inventory.length &&
          inventory.length === source.vehicles.length && !["legacy", "duplicate", "overlap", "changed"].includes(issue.code)) {
          const snapshot = await loadStockSyncSnapshot(job.dealerId, [], tx);
          if (snapshot?.binding.id === job.bindingId && snapshot.binding.registryKey === binding.registryKey && snapshot.binding.verifiedAt) {
            const projected = buildStockSyncPlan({ scrapeRunId: job.id, registryKey: binding.registryKey,
              regionId: snapshot.dealer.regionId, vehicles: inventory,
              identities: snapshot.identities, listings: snapshot.listings });
            rows.push(...partialRows(projected.actions, inventory));
          }
        }
        partialReview = { ...issue, code: issue.code as PartialReview["code"], rows };
      }
      const seen = keys.filter((key): key is string => Boolean(key));
      if (!partialReview) await tx.dealerStockSourceIdentity.updateMany({ where: { bindingId: job.bindingId, sourceIdentityKey: { in: seen } },
        data: { absenceCount: 0, lastSeenRunId: job.id } });
      return persistFailedScrape(tx, { bindingId: job.bindingId, dealerId: job.dealerId,
        scrapeRunId: job.id, failureReason: failure, jobId: job.id, diagnostics: scrapeDiagnostics(result), partialReview });
    });
    return;
  }
  await fenced(async (tx) => {
    let current = await loadStockSyncSnapshot(job.dealerId, [], tx);
    if (!current || current.binding.registryKey !== binding.registryKey || !current.binding.verifiedAt ||
      dealerSyncBlockReason({ ...current.dealer, role: current.dealer.role as "USER" | "DEALER" | "ADMIN" })) throw new Error("Binding changed during check");
    const plan = buildStockSyncPlan({
      scrapeRunId: job.id,
      registryKey: binding.registryKey,
      regionId: current.dealer.regionId,
      vehicles: inventory,
      identities: current.identities,
      listings: current.listings,
    });
    for (const action of plan.actions) {
      if (action.kind === "create") action.sourceImageUrls = action.sourceImageUrls?.slice(0, dealerPhotoLimit(current.dealer.tier));
    }
    const hash = galleryRuns.get(result);
    const gallery = hash ? await attachGalleries(tx,job.id,hash,current,plan.actions) : null;
    if (await removeMissingStock(tx, current, plan, job) || gallery?.changed) {
      const refreshed = await loadStockSyncSnapshot(job.dealerId, [], tx);
      if (!refreshed) throw new Error("Dealer changed during automatic removal");
      current = refreshed;
      plan.actions = plan.actions.filter(action => action.kind !== "unpublish");
    }
    // Extend only existing, unambiguously matched adverts after a complete scrape.
    const available = new Set(inventory.filter(row => row.availability === "available" && !row.isPoa && row.pricePence != null && row.pricePence > 0).map(row => row.sourceIdentityKey));
    const confirmed = plan.actions.filter(action => action.listingId && available.has(action.sourceIdentityKey) &&
      (action.kind === "unchanged" || action.kind === "update" ||
        (action.kind === "conflict" && ["absent-baseline", "dealer-edited"].includes(action.reason))));
    const expiresAt = calculateExpiryDate(new Date(Math.min(Date.parse(result.scrapeFinishedAt), Date.now())));
    if (confirmed.length && expiresAt.getTime() > Date.now()) {
      const extended = await tx.listing.updateMany({
        where: { id: { in: confirmed.map(action => action.listingId!) }, dealerId: job.dealerId,
          userId: current.dealer.userId, status: "LIVE", featured: false, soldAt: null, stockReviewHeld: false,
          ownerArchivedAt: null, retentionPurgedAt: null, previewPackId: null, expiresAt: { lt: expiresAt } },
        data: { expiresAt, lifecycleRevision: { increment: 1 } },
      });
      if (extended.count) {
        const refreshed = await loadStockSyncSnapshot(job.dealerId, [], tx);
        if (!refreshed) throw new Error("Dealer changed during stock check.");
        current = refreshed;
        for (const action of plan.actions) {
          const listing = current.listings.find(row => row.id === action.listingId);
          if (listing && action.kind === "update") action.lifecycleRevision = listing.lifecycleRevision;
        }
      }
    }
    const identities = [...current.identities];
    for (const patch of plan.patches) {
      const index = identities.findIndex((item) => item.sourceIdentityKey === patch.sourceIdentityKey);
      if (index === -1) identities.push(patch);
      else identities[index] = patch;
    }
    const evidence = liveReviewEvidence({
      reconciled: result.reconciled,
      capturedAt: result.scrapeFinishedAt,
    });
    const actions = withReviewEvidence(plan.actions, evidence, null).map((action) => {
      if (action.displayTitle?.trim()) return action;
      return {
        ...action,
        displayTitle: inventory.find((vehicle) => vehicle.sourceIdentityKey === action.sourceIdentityKey)?.title ??
          current.listings.find((listing) => listing.id === action.listingId)?.title ?? "Vehicle requiring review",
      };
    });
    const saved = await persistCompleteScrape(tx, {
      bindingId: job.bindingId,
      dealerId: job.dealerId,
      scrapeRunId: job.id,
      jobId: job.id,
      patches: plan.patches,
      inventoryCount: plan.inventoryCount,
      galleries: gallery?.summaries,
      snapshot: { ...current, identities, actions },
    });
    await autoReview(tx, job, saved, gallery?.summaries);
  });
}

type LeasedJob = Awaited<ReturnType<typeof db.dealerStockSyncJob.findUniqueOrThrow>>;

async function withLease<T>(
  job: LeasedJob,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
  guard: DealerStockSyncGuard = assertWorkerEnabled,
  timeoutMs: 30_000 | 180_000 = 30_000,
) {
  const retryStartDeadline = Date.now() + APPLY_RETRY_START_WINDOW_MS;
  // APPLY work is transaction-local; its prepared uploads stay outside this retry loop.
  const maxAttempts = job.kind === "APPLY" ? 3 : 1;
  for (let attempt = 1; ; attempt += 1) {
    const startedAt = Date.now();
    try {
      guard();
      const result = await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "DealerStockSourceBinding" WHERE "id" = ${job.bindingId} FOR UPDATE`;
        const binding = await tx.dealerStockSourceBinding.findUnique({ where: { id: job.bindingId } });
        if (!binding || binding.dealerId !== job.dealerId || !binding.verifiedAt ||
          (job.kind === "SCRAPE" && binding.registryKey !== (job.payload as { registryKey?: string }).registryKey)) {
          throw new Error("Source binding changed while the job was running");
        }
        const fence = await tx.dealerStockSyncJob.updateMany({
          where: { id: job.id, status: "LEASED", leaseOwner: job.leaseOwner, leaseExpiresAt: { gt: new Date() } },
          data: { leaseExpiresAt: new Date(Date.now() + LEASE_MS) },
        });
        if (fence.count !== 1) throw new Error("Lease lost");
        await tx.$queryRaw`SELECT "id" FROM "DealerProfile" WHERE "id" = ${job.dealerId} FOR UPDATE`;
        await tx.$queryRaw`SELECT "id" FROM "Listing" WHERE "dealerId" = ${job.dealerId} FOR UPDATE`;
        const result = await work(tx);
        await tx.dealerStockSyncJob.update({
          where: { id: job.id },
          data: terminalJobData(result, new Date()),
        });
        return result;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: timeoutMs });
      if (job.kind === "APPLY") console.info("Stock sync atomic transaction completed.", {
        jobId: job.id, elapsedMs: Date.now() - startedAt, timeoutMs, attempt, maxAttempts,
      });
      return result;
    } catch (error) {
      const failureCode = error instanceof Prisma.PrismaClientKnownRequestError &&
        ["P2028", "P2034", "P2002"].includes(error.code) ? error.code :
        error instanceof Error && error.name === "StalePlanError" ? "STALE_PLAN" : "UNKNOWN";
      const diagnostics = { jobId: job.id, elapsedMs: Date.now() - startedAt, timeoutMs, failureCode, attempt, maxAttempts };
      if (failureCode === "P2034" && attempt < maxAttempts && Date.now() < retryStartDeadline) {
        const retryDelayMs = 100 * attempt;
        console.warn("Stock sync atomic transaction retrying.", { ...diagnostics, retryDelayMs });
        await delay(retryDelayMs);
        if (Date.now() < retryStartDeadline) continue;
      }
      console.error("Stock sync atomic transaction failed.", diagnostics);
      throw error;
    }
  }
}

async function applyJob(
  job: LeasedJob,
  upload?: typeof uploadPreviewPackImages,
  guard: DealerStockSyncGuard = assertWorkerEnabled,
  cleanupPreparedImages?: DealerStockImageCleanup,
  transactionTimeoutMs: 30_000 | 180_000 = 30_000,
) {
  guard();
  if (!job.reportId) throw new Error("Missing report");
  const report = await db.dealerStockSyncReport.findUnique({ where: { id: job.reportId } });
  if (!report?.approvedById || report.status !== "APPROVED" || report.bindingId !== job.bindingId || report.dealerId !== job.dealerId) throw new Error("Missing approval");
  const payload = job.payload as { fingerprint?: string };
  if (payload.fingerprint !== report.fingerprint) throw new Error("Stale stock sync plan");
  const actions = (report.plan as { actions?: FingerprintSnapshot["actions"] }).actions ?? [];
  const isBatch = Boolean(selectionParent(report.plan));
  const snapshot = isBatch ? await loadSelectionBatchForApply(report, actions) : await loadStockSyncSnapshot(job.dealerId, actions);
  if (!snapshot || (!isBatch && !matchesStockFingerprint(snapshot, report.fingerprint))) throw new Error("Stale stock sync plan");
  const { prepareStockImages, cleanupStockImages } = await import("./stock-images");
  const cleanup = cleanupPreparedImages ?? cleanupStockImages;
  const staged = await prepareStockImages(snapshot, job.id, upload, cleanup);
  try {
    await withLease(job, async (tx) => {
      const freshReport = await tx.dealerStockSyncReport.findUniqueOrThrow({ where: { id: report.id } });
      if (freshReport.status !== "APPROVED" || freshReport.approvedById !== report.approvedById ||
          freshReport.fingerprint !== report.fingerprint || freshReport.bindingId !== job.bindingId ||
          freshReport.dealerId !== job.dealerId) throw new Error("Approval changed while photos were staged");
      const actor = await tx.user.findUnique({ where: { id: report.approvedById! }, select: { role: true, disabledAt: true, deletedAt: true } });
      if (!actor || actor.role !== "ADMIN" || actor.disabledAt || actor.deletedAt) throw new Error("Approver is unavailable");
      const fresh = await loadStockSyncSnapshot(job.dealerId, actions, tx);
      if (!fresh) throw new Error("Missing snapshot");
      const { claimManagedImportsForAttachment } = await import("../../lib/media/managed-import");
      await claimManagedImportsForAttachment(tx, staged.uploaded);
      await applyFrozenPlan({ client: tx as unknown as ApplyWriter, snapshot: fresh,
        storedFingerprint: report.fingerprint, stockFingerprint: selectionStockFingerprint(freshReport.plan, report.fingerprint), reportId: report.id, reportStatus: freshReport.status,
        actorId: report.approvedById!, jobId: job.id, now: new Date(), stagedImages: staged.images,
        takeDown: (request) => takeDownManagedListing(tx, request),
      });
      const { completeStockReviewSelection } = await import("../../lib/dealer-stock-sync/selection-completion");
      await completeStockReviewSelection(tx, freshReport);
      await completeSelectionBatch(tx, freshReport, fresh);
    }, guard, transactionTimeoutMs);
  } catch (error) {
    await cleanup(staged.uploaded);
    throw error;
  }
}

export async function leaseOneJob(
  owner: string = randomUUID(),
  now = new Date(),
  guard: DealerStockSyncGuard = assertWorkerEnabled,
  jobIds?: string[],
  adminId?: string,
) {
  guard();
  if (adminId !== undefined && (!adminId || !jobIds)) throw new Error("Administrator-scoped leases require job IDs.");
  if (jobIds && (jobIds.length === 0 || jobIds.length > 100 || jobIds.some(id => !/^[a-z0-9]{8,40}$/.test(id)))) throw new Error("Invalid job scope.");
  const sql = adminId ? ADMIN_SCOPED_LEASE_JOB_SQL : jobIds ? SCOPED_LEASE_JOB_SQL : LEASE_JOB_SQL;
  const rows = await db.$queryRawUnsafe<Array<{ id: string }>>(
    sql, owner, new Date(now.getTime() + LEASE_MS), ...(jobIds ? [jobIds] : []), ...(adminId ? [adminId] : []),
  );
  return rows[0] ? { id: rows[0].id, owner } : null;
}

export async function runLeasedJob(
  lease: { id: string; owner: string },
  scrape: (registryKey: string) => Promise<PipelineResult>,
  upload?: typeof uploadPreviewPackImages,
  guard: DealerStockSyncGuard = assertWorkerEnabled,
  cleanupPreparedImages?: DealerStockImageCleanup,
  execution: { applyTransactionTimeoutMs?: 180_000 } = {},
) {
  guard();
  const job = await db.dealerStockSyncJob.findUnique({ where: { id: lease.id } });
  if (!job || job.status !== "LEASED" || job.leaseOwner !== lease.owner || !job.leaseExpiresAt || job.leaseExpiresAt <= new Date()) return;
  const heartbeat = setInterval(() => {
    void db.dealerStockSyncJob.updateMany({ where: {
      id: job.id, status: "LEASED", leaseOwner: lease.owner, leaseExpiresAt: { gt: new Date() },
    }, data: { leaseExpiresAt: new Date(Date.now() + LEASE_MS) } }).catch(() => undefined);
  }, 60000);
  try {
    if (job.kind === "SCRAPE") await scrapeJob(job, scrape, guard);
    if (job.kind === "APPLY") await applyJob(job, upload, guard, cleanupPreparedImages, execution.applyTransactionTimeoutMs);
  } catch (error) {
    await db.dealerStockSyncJob.updateMany({ where: { id: job.id, status: "LEASED", leaseOwner: lease.owner, leaseExpiresAt: { gt: new Date() } },
      data: { status: "FAILED", finishedAt: new Date(), leaseExpiresAt: null, error: safeError(error) },
    });
  } finally { clearInterval(heartbeat); }
}
