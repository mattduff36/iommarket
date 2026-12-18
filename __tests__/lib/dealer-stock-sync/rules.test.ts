import { describe, expect, it, vi } from "vitest";
import { removeMissingStock } from "@/scripts/dealer-stock-sync/auto-remove";
import { takeDownManagedListing } from "@/scripts/dealer-stock-sync/take-down";
vi.mock("@/scripts/dealer-stock-sync/take-down", () => ({ takeDownManagedListing: vi.fn() }));
import { scrapeFailureReason } from "@/lib/dealer-stock-sync/completeness";
import { isEligibleDealer } from "@/lib/dealer-stock-sync/eligibility";
import { fingerprintSnapshot, type FingerprintSnapshot } from "@/lib/dealer-stock-sync/fingerprint";
import { chooseLeasableJob, LEASE_JOB_SQL } from "@/lib/dealer-stock-sync/lease";
import { buildStockSyncPlan } from "@/lib/dealer-stock-sync/plan";
import { foundingManagedSlug } from "@/lib/dealer-stock-sync/legacy-identity";
import { assertWorkerEnabled } from "@/lib/dealer-stock-sync/worker-guard";
import type { InventoryVehicle, SyncIdentity, SyncListing } from "@/lib/dealer-stock-sync/types";

function listing(overrides: Partial<SyncListing> = {}): SyncListing {
  return {
    id: "listing-1",
    status: "LIVE",
    price: 1_000_000,
    mileage: 10_000,
    featured: false,
    expiresAt: "2026-12-01T00:00:00.000Z",
    soldAt: null,
    lifecycleRevision: 3,
    photoRevision: 2,
    reviewSourceIdentity: "sourceVehicleId:1",
    slug: null,
    previewPackId: null,
    openRevision: false,
    ...overrides,
  };
}

function identity(overrides: Partial<SyncIdentity> = {}): SyncIdentity {
  return {
    sourceIdentityKey: "sourceVehicleId:1",
    listingId: "listing-1",
    absenceCount: 0,
    lastAbsenceRunId: null,
    lastSeenRunId: "previous",
    baselinePricePence: 1_000_000,
    baselineMileage: 10_000,
    ...overrides,
  };
}

function vehicle(overrides: Partial<InventoryVehicle> = {}): InventoryVehicle {
  return {
    sourceIdentityKey: "sourceVehicleId:1",
    availability: "available",
    isPoa: false,
    pricePence: 1_000_000,
    mileage: 10_000,
    importable: true,
    skipReason: null,
    title: "2019 Mercedes A Class",
    description: "A complete description used only when creating a new listing.",
    categorySlug: "car",
    attributes: { make: "Mercedes" },
    ownedImages: [],
    remoteImageCount: 2,
    ...overrides,
  };
}

function plan(overrides: Partial<Parameters<typeof buildStockSyncPlan>[0]> = {}) {
  return buildStockSyncPlan({
    scrapeRunId: "run-1",
    registryKey: "franklins",
    regionId: "region-1",
    vehicles: [],
    identities: [identity()],
    listings: [listing()],
    ...overrides,
  });
}

describe("dealer stock sync rules", () => {
  it("keeps a used vehicle with no published mileage blocked on each new admin scrape", () => {
    const skoda = vehicle({ sourceIdentityKey: "sourceVehicleId:172212408-1", condition: "USED",
      mileage: null, importable: false, skipReason: "missing-required-attr" });
    for (const scrapeRunId of ["after-preview-refresh", "next-admin-scrape"]) {
      const result = plan({ scrapeRunId, registryKey: "van-mossel-motor-mall", vehicles: [skoda], identities: [], listings: [] });
      expect(result.actions).toEqual([expect.objectContaining({ kind: "blocked",
        sourceIdentityKey: skoda.sourceIdentityKey, reason: "missing-required-attr", section: "new" })]);
    }
  });
  it("reviews explicit condition changes even when price and mileage stay unchanged", () => {
    const result = plan({ vehicles: [vehicle({ condition: "USED" })], listings: [listing({ condition: "NEW" })] });
    expect(result.actions[0]).toMatchObject({ kind: "update", conditionChange: { before: "NEW", after: "USED" } });
    const unknown = plan({ vehicles: [vehicle()], listings: [listing({ condition: "NEW" })] });
    expect(unknown.actions[0].kind).toBe("unchanged");
  });
  it("freezes source photos for approval and holds unmatched existing stock", () => {
    const sourceImageUrls = ["https://dealer.example/vehicle.jpg"];
    const next = vehicle({ sourceIdentityKey: "sourceVehicleId:2", sourceImageUrls });
    const ready = plan({ vehicles: [next], listings: [], identities: [] });
    expect(ready.actions[0]).toMatchObject({ kind: "create", sourceImageUrls, ownedImages: [] });
    const unmatched = plan({ vehicles: [next], listings: [listing({ reviewSourceIdentity: null, title: next.title! })], identities: [] });
    expect(unmatched.actions[0]).toMatchObject({ kind: "blocked", reason: "possible-duplicate-listing", listingId: null });
    const unrelated = plan({ vehicles: [next], listings: [listing({ reviewSourceIdentity: null, title: "Audi A5" })], identities: [] });
    expect(unrelated.actions[0]).toMatchObject({ kind: "create", sourceIdentityKey: next.sourceIdentityKey });
  });

  it("keeps an ordinary dealer revision untouched when the live fields match", () => {
    const live = listing({ openRevision: true, condition: "USED" });
    const matched = plan({ vehicles: [vehicle({ condition: "USED" })], listings: [live] });
    expect(matched.actions[0]).toMatchObject({ kind: "unchanged" });
    const different = plan({ vehicles: [vehicle({ condition: "NEW" })], listings: [live] });
    expect(different.actions[0]).toMatchObject({ kind: "blocked", reason: "pending-revision" });
  });

  it("requires a priced source for a matched live advert and for renewal", () => {
    for (const status of ["LIVE", "EXPIRED"]) {
      const source = vehicle({ isPoa: true, importable: false, skipReason: "poa" });
      const result = plan({ vehicles: [source], listings: [listing({ status, automaticallyExpired: true })] });
      expect(result.actions[0]).toMatchObject({ kind: "blocked", reason: "poa" });
    }
    const renewal = plan({ vehicles: [vehicle({ pricePence: 800_000 })], listings: [listing({ status: "EXPIRED", automaticallyExpired: true })] });
    expect(renewal.actions[0]).toMatchObject({ kind: "update", renewal: true,
      changes: [{ field: "price", before: 1_000_000, after: 800_000 }] });
  });

  it("does not change prices from invalid source records", () => {
    const result = plan({ vehicles: [vehicle({ importable: false, skipReason: "invalid-price", pricePence: -1 })] });
    expect(result.actions[0]).toMatchObject({ kind: "blocked", reason: "invalid-price" });
    expect(result.patches[0]?.absenceCount).toBe(0);
  });

  it("fails closed for zero, partial, failed, detail, and pagination uncertainty", () => {
    expect(scrapeFailureReason([{ status: "ok", vehicleCount: 0, advertisedCount: null, pagesFetched: 1, detailMissing: 0, paginationUncertain: false }])).toBe("zero-inventory");
    expect(scrapeFailureReason([{ status: "ok", vehicleCount: 2, advertisedCount: 5, pagesFetched: 1, detailMissing: 0, paginationUncertain: false }])).toBe("partial-inventory");
    expect(scrapeFailureReason([{ status: "failed", vehicleCount: 2, advertisedCount: null, pagesFetched: 1, detailMissing: 0, paginationUncertain: false }])).toBe("source-failed");
    expect(scrapeFailureReason([{ status: "ok", vehicleCount: 2, advertisedCount: null, pagesFetched: 1, detailMissing: 1, paginationUncertain: false }])).toBe("detail-uncertain");
    expect(scrapeFailureReason([{ status: "ok", vehicleCount: 2, advertisedCount: null, pagesFetched: 1, detailMissing: 0, paginationUncertain: true }])).toBe("pagination-uncertain");
  });

  it("executes the first removal in the transaction and rejects stale or conflicting evidence", async () => {
    const audit = vi.fn();
    const tx = { dealerStockSyncAudit: { create: audit } } as unknown as Parameters<typeof removeMissingStock>[0];
    const current = { dealer: { userId: "owner" }, listings: [listing({ userId: "owner" })] } as FingerprintSnapshot;
    const job = { id: "run-1", createdById: "admin" };
    const missing = plan();
    await expect(removeMissingStock(tx, current, missing, { ...job, id: "other" })).rejects.toThrow();
    await expect(removeMissingStock(tx, current, { ...missing, patches: [...missing.patches,
      identity({ sourceIdentityKey: "other", lastSeenRunId: job.id })] }, job)).rejects.toThrow();
    expect(takeDownManagedListing).not.toHaveBeenCalled();
    expect(await removeMissingStock(tx, current, missing, job)).toBe(true);
    expect(takeDownManagedListing).toHaveBeenCalledWith(tx, expect.objectContaining({ listingId: "listing-1", expectedRevision: 3 }));
    expect(audit).toHaveBeenCalledOnce();
    vi.mocked(takeDownManagedListing).mockRejectedValueOnce(new Error("stale"));
    await expect(removeMissingStock(tx, current, missing, job)).rejects.toThrow("stale");
    expect(audit).toHaveBeenCalledOnce();
  });

  it("removes on the first confirmed absence and ignores a retry of the same run", () => {
    const once = plan();
    expect(once.actions.some((action) => action.kind === "unpublish")).toBe(true);
    expect(once.patches[0]?.absenceCount).toBe(1);
    const retried = plan({
      identities: [identity({ absenceCount: 1, lastAbsenceRunId: "run-1" })],
    });
    expect(retried.patches[0]?.absenceCount).toBe(1);
    const twice = plan({ identities: [identity({ absenceCount: 1, lastAbsenceRunId: "run-0" })] });
    expect(twice.actions.some((action) => action.kind === "unpublish")).toBe(true);
  });

  it("resets absence when the vehicle reappears and preserves sold listings, revisions and dealer edits", () => {
    const back = plan({ vehicles: [vehicle()] });
    expect(back.patches[0]?.absenceCount).toBe(0);
    expect(back.actions.some((action) => action.kind === "unpublish")).toBe(false);

    const sold = plan({ listings: [listing({ status: "SOLD", soldAt: "2026-01-01T00:00:00.000Z" })] });
    expect(sold.actions).toContainEqual(expect.objectContaining({ kind: "blocked", reason: "sold-preserved" }));

    const revision = plan({
      vehicles: [vehicle({ pricePence: 900_000 })],
      listings: [listing({ openRevision: true })],
    });
    expect(revision.actions).toContainEqual(expect.objectContaining({ reason: "pending-revision" }));

    const edited = plan({ vehicles: [vehicle({ pricePence: 900_000 })], listings: [listing({ price: 800_000 })] });
    expect(edited.actions).toContainEqual(expect.objectContaining({ kind: "conflict", reason: "dealer-edited" }));

  });

  it("archives a still-missing taken-down advert and requests review when its stock number returns", () => {
    const listings = [listing({ status: "TAKEN_DOWN" })];
    const missing = plan({ listings, identities: [identity({ absenceCount: 3 })] });
    expect(missing.actions).toEqual([{ kind: "unchanged", sourceIdentityKey: "sourceVehicleId:1", listingId: "listing-1" }]);
    expect(missing.patches[0]?.absenceCount).toBe(4);
    const returned = plan({ listings, identities: missing.patches, vehicles: [vehicle()], scrapeRunId: "run-2" });
    expect(returned.actions).toMatchObject([{ kind: "blocked", reason: "manual-taken-down", section: "other" }]);
    expect(returned.patches[0]).toMatchObject({ absenceCount: 0, lastSeenRunId: "run-2" });
  });

  it("treats a returned automatic removal as a fresh create, including on repeat scans", () => {
    const listings = [listing({ status: "TAKEN_DOWN", stockRemoved: true })];
    const back = plan({ listings, vehicles: [vehicle({ sourceImageUrls: ["https://example.com/a.jpg"] })] });
    expect(back.actions[0]?.kind).toBe("create");
    expect(back.patches[0]?.listingId).toBeNull();
    expect(plan({ listings, identities: back.patches, vehicles: [vehicle({ sourceImageUrls: ["https://example.com/a.jpg"] })] }).actions[0]?.kind).toBe("create");
  });

  it("removes absent featured live stock on the first complete check", () => {
    const expired = plan({ listings: [listing({ featured: true, status: "EXPIRED", automaticallyExpired: true })] });
    expect(expired.actions).toContainEqual(expect.objectContaining({ kind: "unchanged" }));
    const first = plan({ listings: [listing({ featured: true })] });
    expect(first.actions).toContainEqual(expect.objectContaining({ kind: "unpublish" }));
    const featured = plan({
      identities: [identity({ absenceCount: 1, lastAbsenceRunId: "run-0" })],
      listings: [listing({ featured: true })],
    });
    expect(featured.actions).toContainEqual(expect.objectContaining({ kind: "unpublish", absenceCount: 2 }));
  });

  it("records a field change only against the imported baseline and blocks a missing baseline", () => {
    const changed = plan({ vehicles: [vehicle({ pricePence: 900_000, mileage: 11_000 })] });
    const update = changed.actions.find((action) => action.kind === "update");
    expect(update && update.kind === "update" ? update.changes : []).toEqual([
      { field: "price", before: 1_000_000, after: 900_000 },
      { field: "mileage", before: 10_000, after: 11_000 },
    ]);
    const missingBaseline = plan({
      vehicles: [vehicle({ pricePence: 900_000 })],
      identities: [identity({ baselinePricePence: null, baselineMileage: null })],
    });
    expect(missingBaseline.actions).toContainEqual(expect.objectContaining({ reason: "absent-baseline" }));
    expect(missingBaseline.patches[0]?.baselinePricePence).toBe(1_000_000);
  });

  it("holds sold stock when the match is stale, the identity changes, or only soldAt is set", () => {
    const stale = plan({
      vehicles: [vehicle({ pricePence: 900_000, title: "2019 Mercedes A Class" })],
      listings: [listing({ status: "SOLD", soldAt: "2026-01-01T00:00:00.000Z", title: "2019 Mercedes A Class" })],
    });
    expect(stale.actions).toContainEqual(
      expect.objectContaining({ kind: "blocked", reason: "sold-preserved", listingId: "listing-1" }),
    );
    expect(stale.actions.some((action) => action.kind === "update" || action.kind === "create")).toBe(false);
    expect(stale.patches[0]?.listingId).toBe("listing-1");

    const changedIdentity = plan({
      vehicles: [vehicle({ sourceIdentityKey: "sourceVehicleId:99", title: "2019  mercedes, A-Class!" })],
      identities: [identity()],
      listings: [
        listing({
          status: "SOLD",
          soldAt: "2026-01-01T00:00:00.000Z",
          title: "2019 Mercedes A Class",
          reviewSourceIdentity: "sourceVehicleId:1",
        }),
      ],
    });
    expect(changedIdentity.actions).toContainEqual(
      expect.objectContaining({
        kind: "blocked",
        reason: "possible-duplicate-listing",
        sourceIdentityKey: "sourceVehicleId:99",
        listingId: null,
      }),
    );
    expect(changedIdentity.actions.some((action) => action.kind === "create")).toBe(false);
    expect(changedIdentity.patches.find((patch) => patch.sourceIdentityKey === "sourceVehicleId:99")?.listingId).toBeNull();

    const soldAtOnly = plan({
      vehicles: [vehicle({ sourceIdentityKey: "sourceVehicleId:99", title: "2019 Mercedes A Class" })],
      identities: [],
      listings: [
        listing({
          status: "LIVE",
          soldAt: "2026-02-01T00:00:00.000Z",
          title: "2019 Mercedes A-Class",
          reviewSourceIdentity: null,
        }),
      ],
    });
    expect(soldAtOnly.actions).toContainEqual(
      expect.objectContaining({ kind: "blocked", reason: "possible-duplicate-listing", listingId: null }),
    );
    expect(soldAtOnly.actions.some((action) => action.kind === "create" || action.kind === "update")).toBe(false);
    expect(soldAtOnly.patches[0]?.listingId).toBeNull();

    const unrelated = plan({
      vehicles: [vehicle({ sourceIdentityKey: "sourceVehicleId:2", title: "2018 Ford Focus", sourceImageUrls: ["https://dealer.example/focus.jpg"] })],
      identities: [],
      listings: [
        listing({
          status: "SOLD",
          soldAt: "2026-01-01T00:00:00.000Z",
          title: "2019 Mercedes A Class",
          reviewSourceIdentity: null,
        }),
      ],
    });
    expect(unrelated.actions[0]).toMatchObject({ kind: "create", sourceIdentityKey: "sourceVehicleId:2", title: "2018 Ford Focus" });
  });

  it("does not create a second listing for a legacy managed slug or a composite identity", () => {
    const key = "sourceVehicleId:99";
    const legacy = plan({
      vehicles: [vehicle({ sourceIdentityKey: key })],
      identities: [],
      listings: [listing({ id: "legacy", reviewSourceIdentity: null, slug: foundingManagedSlug("franklins", key) })],
    });
    expect(legacy.actions.some((action) => action.kind === "create")).toBe(false);
    expect(legacy.patches[0]?.listingId).toBe("legacy");

    const composite = plan({
      vehicles: [vehicle({ sourceIdentityKey: null })],
      identities: [],
      listings: [],
    });
    expect(composite.actions).toContainEqual(expect.objectContaining({ reason: "unstable-identity" }));
    expect(composite.patches).toHaveLength(0);
  });

  it("treats duplicate source rows as blocked and keeps reserved cars in the present set", () => {
    const duplicates = plan({
      vehicles: [vehicle(), vehicle()],
      identities: [],
      listings: [],
    });
    expect(duplicates.actions).toContainEqual(expect.objectContaining({ reason: "duplicate-source" }));
    const reserved = plan({
      vehicles: [vehicle({ availability: "reserved", isPoa: false, pricePence: null, importable: false, skipReason: "reserved" })],
    });
    expect(reserved.actions.some((action) => action.kind === "unchanged" || action.kind === "conflict")).toBe(true);
    expect(reserved.patches[0]?.absenceCount).toBe(0);
  });

  it("refuses a second lease while one is active and reclaims an expired lease", () => {
    const now = new Date("2026-06-19T05:00:00.000Z");
    const queued = { id: "queued", bindingId: "binding", status: "QUEUED" as const, leaseExpiresAt: null, createdAt: "2026-06-19T04:00:00.000Z" };
    const active = { id: "active", bindingId: "binding", status: "LEASED" as const, leaseExpiresAt: "2026-06-19T05:10:00.000Z", createdAt: "2026-06-19T03:00:00.000Z" };
    expect(chooseLeasableJob([queued, active], now)).toBeNull();
    expect(chooseLeasableJob([{ ...active, leaseExpiresAt: "2026-06-19T04:00:00.000Z" }], now)?.id).toBe("active");
    expect(LEASE_JOB_SQL).toContain("FOR UPDATE OF binding, candidate SKIP LOCKED");
  });

  it("changes the fingerprint when a dealer edits the listing", () => {
    const base = {
      dealer: {
        id: "dealer",
        userId: "user",
        regionId: "region",
        tier: "PRO",
        isAdminPreview: false,
        role: "DEALER",
        disabledAt: null,
        deletedAt: null,
      },
      binding: { id: "binding", registryKey: "franklins", enabled: true, verifiedAt: "2026-06-01T00:00:00.000Z" },
      activeListingCount: 1,
      listingCap: 100,
      listings: [listing()],
      identities: [identity()],
      actions: plan({ vehicles: [vehicle({ pricePence: 900_000 })] }).actions,
    } satisfies FingerprintSnapshot;
    const edited = { ...base, listings: [listing({ price: 800_000 })] };
    expect(fingerprintSnapshot(base)).not.toBe(fingerprintSnapshot(edited));
  });

  it("blocks a new sold vehicle as seen source-sold and still counts a real absence", () => {
    const photos = ["https://dealer.example/sold.jpg"];
    const sold = vehicle({
      sourceIdentityKey: "sourceVehicleId:sold",
      availability: "sold",
      title: "2020 Ford Focus",
      sourceImageUrls: photos,
    });
    const created = plan({ vehicles: [sold], identities: [], listings: [] });
    expect(created.actions).toContainEqual(expect.objectContaining({
      kind: "blocked",
      reason: "source-sold",
      section: "new",
      sourceIdentityKey: "sourceVehicleId:sold",
      listingId: null,
    }));
    expect(created.actions.some((action) => action.kind === "create")).toBe(false);
    expect(created.patches[0]).toMatchObject({
      sourceIdentityKey: "sourceVehicleId:sold",
      absenceCount: 0,
      lastAbsenceRunId: null,
      lastSeenRunId: "run-1",
    });

    const matched = plan({ vehicles: [vehicle({ availability: "sold" })] });
    expect(matched.actions[0]).toMatchObject({ kind: "unpublish", absenceCount: 0, reason: "source-sold", listingId: "listing-1" });
    expect(matched.patches[0]).toMatchObject({ absenceCount: 0, lastSeenRunId: "run-1", listingId: "listing-1" });

    const absent = plan({ vehicles: [] });
    expect(absent.patches[0]?.absenceCount).toBe(1);
    expect(absent.actions.some((action) => action.kind === "unpublish")).toBe(true);
  });

  it("excludes preview, disabled, deleted, and non-dealer accounts", () => {
    expect(isEligibleDealer({ isAdminPreview: false, role: "DEALER", disabledAt: null, deletedAt: null })).toBe(true);
    expect(isEligibleDealer({ isAdminPreview: true, role: "DEALER", disabledAt: null, deletedAt: null })).toBe(false);
    expect(isEligibleDealer({ isAdminPreview: false, role: "ADMIN", disabledAt: null, deletedAt: null })).toBe(false);
    expect(isEligibleDealer({ isAdminPreview: false, role: "DEALER", disabledAt: "2026-01-01", deletedAt: null })).toBe(false);
    expect(isEligibleDealer({ isAdminPreview: false, role: "DEALER", disabledAt: null, deletedAt: "2026-01-01" })).toBe(false);
  });

  it("requires worker opt-in and a verified environment; production defaults off", () => {
    expect(() => assertWorkerEnabled({})).toThrow(/DEALER_STOCK_SYNC_WORKER/);
    expect(() =>
      assertWorkerEnabled({
        DEALER_STOCK_SYNC_WORKER: "1",
        DEALER_STOCK_SYNC_TARGET: "production",
        DATABASE_URL: "postgres://example.test/db",
      }),
    ).toThrow(/disabled in production/);
    expect(() =>
      assertWorkerEnabled({
        DEALER_STOCK_SYNC_WORKER: "1",
        DEALER_STOCK_SYNC_TARGET: "preview",
        DATABASE_URL: "postgres://example.test/snlqivvogfqesxpbjiei",
      }),
    ).toThrow(/authentication environment/);
  });
});
