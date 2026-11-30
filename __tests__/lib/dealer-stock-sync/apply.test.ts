import { describe, expect, it, vi } from "vitest";
import { applyFrozenPlan, type ApplyWriter } from "@/lib/dealer-stock-sync/apply";
import { fingerprintSnapshot, matchesStockFingerprint, type FingerprintSnapshot } from "@/lib/dealer-stock-sync/fingerprint";
import type { PlanAction } from "@/lib/dealer-stock-sync/types";

function snapshot(actions: PlanAction[], listingPrice = 1_000_000): FingerprintSnapshot {
  return {
    dealer: {
      id: "dealer",
      userId: "user",
      regionId: "region",
      tier: "STARTER",
      isAdminPreview: false,
      role: "DEALER",
      disabledAt: null,
      deletedAt: null,
    },
    binding: { id: "binding", registryKey: "franklins", enabled: true, verifiedAt: "2026-06-01T00:00:00.000Z" },
    activeListingCount: 1,
    listingCap: 30,
    listings: [
      {
        id: "listing-1",
        status: "LIVE",
        price: listingPrice,
        mileage: 10_000,
        featured: false,
        expiresAt: "2026-12-01T00:00:00.000Z",
        soldAt: null,
        lifecycleRevision: 4,
        photoRevision: 2,
        reviewSourceIdentity: "sourceVehicleId:1",
        slug: null,
        previewPackId: null,
        openRevision: false,
      },
    ],
    identities: [
      {
        sourceIdentityKey: "sourceVehicleId:1",
        listingId: "listing-1",
        absenceCount: 0,
        lastAbsenceRunId: null,
        lastSeenRunId: "run",
        baselinePricePence: 1_000_000,
        baselineMileage: 10_000,
      },
    ],
    actions,
  };
}

function writer() {
  const updateMany = vi.fn(async (_args: { where: object; data: object }) => ({ count: 1 }));
  const create = vi.fn(async () => ({ id: "created" }));
  return {
    calls: { updateMany, create },
    client: {
      listing: { updateMany, create },
      listingAttributeValue: { updateMany, createMany: vi.fn(async () => ({ count: 1 })) },
      listingImage: { createMany: vi.fn(async () => ({ count: 1 })) },
      listingStatusEvent: { create: vi.fn(async () => ({ id: "event" })) },
      category: { findFirst: vi.fn(async () => ({ id: "car" })) },
      region: { findFirst: vi.fn(async () => ({ id: "region" })) },
      attributeDefinition: { findMany: vi.fn(async () => [
        { id: "make", slug: "make", required: true },
        { id: "model", slug: "model", required: true },
      ]) },
      dealerStockSourceIdentity: { updateMany },
      dealerStockSyncReport: { updateMany },
      dealerStockSyncAudit: { create: vi.fn(async () => ({ id: "audit" })) },
    } satisfies ApplyWriter,
  };
}

const update: PlanAction = {
  kind: "update",
  sourceIdentityKey: "sourceVehicleId:1",
  listingId: "listing-1",
  lifecycleRevision: 4,
  photoRevision: 2,
  featured: false,
  changes: [{ field: "price", before: 1_000_000, after: 900_000 }],
};

describe("applyFrozenPlan", () => {
  it("restores a reviewed automatic expiry for 60 days from the sighting", async () => {
    const plan = snapshot([{ ...update, renewal: true, review: {
      displayTitle: "Vehicle", flags: [], pricePence: 900_000, mileage: null, year: null, categorySlug: null,
      sourceUrl: null, safePhotoUrls: [], availability: "available", provenance: [], sourceHash: "hash",
      capturedAt: "2026-11-01T12:00:00Z", coverageWarning: null, capacityWarning: null,
    } }]);
    Object.assign(plan.listings[0]!, { status: "EXPIRED", automaticallyExpired: true });
    const { client } = writer();
    const request = { client, snapshot: plan, storedFingerprint: fingerprintSnapshot(plan), reportId: "r",
      reportStatus: "APPROVED", actorId: "admin", jobId: "j", now: new Date("2026-11-30"), takeDown: vi.fn() };
    await applyFrozenPlan(request);
    expect(client.listing.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "LIVE", featured: false, price: 900_000, expiresAt: new Date("2026-12-31T12:00:00Z") }),
    }));
    expect(client.dealerStockSourceIdentity.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ baselinePricePence: 900_000 }),
    }));
    await expect(applyFrozenPlan({ ...request, now: new Date("2027-01-01") })).rejects.toThrow();
    plan.actions[0]!.review!.pricePence = null;
    await expect(applyFrozenPlan({ ...request, storedFingerprint: fingerprintSnapshot(plan) })).rejects.toThrow();
  });

  it("recognises round-tripped and legacy reviews while rejecting changed prices and conditions", () => {
    const scanner = snapshot([{ ...update, review: {
      displayTitle: "Test vehicle", condition: undefined, flags: [], pricePence: 900_000, mileage: null,
      year: null, categorySlug: null, sourceUrl: null, safePhotoUrls: [], availability: "available",
      provenance: ["stock"], sourceHash: "test", capturedAt: "2026-11-23T01:00:00.000Z",
      coverageWarning: null, capacityWarning: null,
    } }]);
    const stored: FingerprintSnapshot = JSON.parse(JSON.stringify(scanner));
    const original = fingerprintSnapshot(scanner);
    expect(fingerprintSnapshot(stored)).toBe(original);
    const legacy = JSON.parse(JSON.stringify(scanner));
    legacy.actions[0].review.condition = null; // Old serializer emitted explicit undefined as null.
    const previous = fingerprintSnapshot(legacy);
    expect(previous).not.toBe(original);
    expect(matchesStockFingerprint(stored, previous)).toBe(true);
    stored.listings[0]!.price += 1;
    expect(matchesStockFingerprint(stored, previous)).toBe(false);
    stored.listings[0]!.price -= 1;
    stored.actions[0]!.review!.condition = "NEW";
    expect(matchesStockFingerprint(stored, previous)).toBe(false);
  });
  it("normalizes new stock at the final write boundary without modifying approved evidence", async () => {
    const action: PlanAction = {
      kind: "create", sourceIdentityKey: "sourceVehicleId:2", listingId: null,
      title: "2018 Volkswagen Golf GTI", description: "A complete description for a new listing.",
      pricePence: 500_000, categorySlug: "car", attributes: { make: "VW", model: "GOLF GTI" },
      ownedImages: [{
        publicId: "iommarket/listings/dealer/listing/1",
        url: "https://res.cloudinary.com/demo/image/upload/v1/iommarket/listings/dealer/listing/1.jpg",
        provider: "CLOUDINARY", width: 1200, height: 800, order: 0,
      }], changes: [],
    };
    const current = snapshot([action]);
    const { client } = writer();
    const fingerprint = fingerprintSnapshot(current);
    await applyFrozenPlan({
      client, snapshot: current, storedFingerprint: fingerprint, reportId: "report",
      reportStatus: "APPROVED", actorId: "admin", jobId: "job",
      now: new Date("2026-06-19T05:00:00.000Z"), takeDown: vi.fn(),
    });
    expect(client.listingAttributeValue.createMany).toHaveBeenCalledWith({
      data: [
        { listingId: "created", attributeDefinitionId: "make", value: "Volkswagen" },
        { listingId: "created", attributeDefinitionId: "model", value: "Golf GTI" },
      ],
    });
    expect(action.attributes).toEqual({ make: "VW", model: "GOLF GTI" });
    expect(fingerprintSnapshot(current)).toBe(fingerprint);
  });

  it("accepts distinct same-title stock only for the reviewed candidates and an unlinked source identity", async () => {
    const action: Extract<PlanAction, { kind: "create" }> = { kind: "create", sourceIdentityKey: "sourceVehicleId:new", listingId: null,
      title: "2018 Ford Focus", description: "Vehicle details", pricePence: 500000,
      categorySlug: "car", attributes: { make: "Ford", model: "Focus" }, ownedImages: [{
        publicId: "iommarket/listings/dealer/listing/1", url: "https://res.cloudinary.com/demo/image/upload/v1/iommarket/listings/dealer/listing/1.jpg",
        provider: "CLOUDINARY", width: 1200, height: 800, order: 0 }], changes: [], confirmedDistinctFrom: ["listing-1"] };
    const current = snapshot([action]);
    const sold = { ...current.listings[0]!, status: "SOLD", title: action.title };
    current.listings = [sold];
    const { client } = writer();
    const apply = () => applyFrozenPlan({ client, snapshot: current, storedFingerprint: fingerprintSnapshot(current),
      reportId: "report", reportStatus: "APPROVED", actorId: "admin", jobId: "job", now: new Date(), takeDown: vi.fn() });
    await apply();
    expect(client.listing.create).toHaveBeenCalledTimes(1);
    current.listings.push({ ...sold, id: "another-sold" });
    await expect(apply()).rejects.toThrow(/possible duplicate/);
    current.listings = [{ ...sold, reviewSourceIdentity: action.sourceIdentityKey }];
    await expect(apply()).rejects.toThrow(/possible duplicate/);
    expect(client.listing.create).toHaveBeenCalledTimes(1);
  });
  it("rejects an older approved creation plan that duplicates sold stock", async () => {
    const current = snapshot([{ kind: "create", sourceIdentityKey: "changed-source", listingId: null,
      title: "2018 Ford Focus", description: "Vehicle details", pricePence: 500000,
      categorySlug: "car", attributes: {}, ownedImages: [], changes: [] }]);
    current.listings[0] = { ...current.listings[0], status: "SOLD", soldAt: "2026-01-01T00:00:00Z", title: "2018 Ford-Focus" };
    const { client, calls } = writer();
    await expect(applyFrozenPlan({ client, snapshot: current, storedFingerprint: fingerprintSnapshot(current),
      reportId: "old-report", reportStatus: "APPROVED", actorId: "admin", jobId: "job", now: new Date(), takeDown: vi.fn(),
    })).rejects.toThrow(/possible duplicate listing/);
    expect(calls.create).not.toHaveBeenCalled();
    expect(calls.updateMany).not.toHaveBeenCalled();
  });

  it("rejects a stale snapshot before writing listings", async () => {
    const current = snapshot([update], 800_000);
    const stored = fingerprintSnapshot(snapshot([update]));
    const { client, calls } = writer();
    await expect(
      applyFrozenPlan({
        client,
        snapshot: current,
        storedFingerprint: stored,
        reportId: "report",
        reportStatus: "APPROVED",
        actorId: "admin",
        jobId: "job",
        now: new Date("2026-06-19T05:00:00.000Z"),
        takeDown: vi.fn(),
      }),
    ).rejects.toThrow(/stale/i);
    expect(calls.updateMany).not.toHaveBeenCalled();
  });

  it("updates price without rewriting content fields and refuses superseded or over-cap plans", async () => {
    const current = snapshot([update]);
    const { client, calls } = writer();
    const result = await applyFrozenPlan({
      client,
      snapshot: current,
      storedFingerprint: fingerprintSnapshot(current),
      reportId: "report",
      reportStatus: "APPROVED",
      actorId: "admin",
      jobId: "job",
      now: new Date("2026-06-19T05:00:00.000Z"),
      takeDown: vi.fn(),
    });
    expect(result.status).toBe("applied");
    const callsList = calls.updateMany.mock.calls as unknown as Array<
      [{ data: Record<string, unknown> }]
    >;
    const data = callsList[0]?.[0].data ?? {};
    expect(data.price).toBe(900_000);
    expect(callsList.some(([call]) => call.data.baselinePricePence === 900_000)).toBe(true);
    expect(data).not.toHaveProperty("title");
    expect(data).not.toHaveProperty("description");
    expect(data).not.toHaveProperty("featured");
    expect(data).not.toHaveProperty("expiresAt");

    await expect(
      applyFrozenPlan({
        client,
        snapshot: current,
        storedFingerprint: fingerprintSnapshot(current),
        reportId: "report",
        reportStatus: "SUPERSEDED",
        actorId: "admin",
        jobId: "job",
        now: new Date(),
        takeDown: vi.fn(),
      }),
    ).rejects.toThrow(/no longer be applied/i);

    const createSnapshot = snapshot([
      {
        kind: "create",
        sourceIdentityKey: "sourceVehicleId:2",
        listingId: null,
        title: "2018 Ford Focus",
        description: "A complete description used only when creating a new listing.",
        pricePence: 500_000,
        categorySlug: "car",
        attributes: {},
        ownedImages: [
          {
            publicId: "listings/dealer/listing/1",
            url: "https://res.cloudinary.com/demo/image/upload/v1/listings/dealer/listing/1.jpg",
            provider: "CLOUDINARY",
            width: 1200,
            height: 800,
            order: 0,
          },
        ],
        changes: [],
      },
    ]);
    createSnapshot.activeListingCount = 30;
    await expect(
      applyFrozenPlan({
        client,
        snapshot: createSnapshot,
        storedFingerprint: fingerprintSnapshot(createSnapshot),
        reportId: "report",
        reportStatus: "APPROVED",
        actorId: "admin",
        jobId: "job",
        now: new Date(),
        takeDown: vi.fn(),
      }),
    ).rejects.toThrow(/cap/i);
  });

  it("keeps sold listings behind the live lifecycle race guard", async () => {
    const current = snapshot([update]);
    const { client, calls } = writer();
    const applied = await applyFrozenPlan({
      client,
      snapshot: current,
      storedFingerprint: fingerprintSnapshot(current),
      reportId: "report",
      reportStatus: "APPROVED",
      actorId: "admin",
      jobId: "job",
      now: new Date("2026-06-19T05:00:00.000Z"),
      takeDown: vi.fn(),
    });
    expect(applied.status).toBe("applied");
    const listingUpdate = calls.updateMany.mock.calls[0]?.[0] as { where: Record<string, unknown> };
    expect(listingUpdate.where).toMatchObject({
      id: "listing-1",
      status: "LIVE",
      lifecycleRevision: 4,
      photoRevision: 2,
      featured: false,
    });

    calls.updateMany.mockReset();
    calls.updateMany.mockResolvedValueOnce({ count: 0 });
    calls.create.mockClear();
    await expect(
      applyFrozenPlan({
        client,
        snapshot: current,
        storedFingerprint: fingerprintSnapshot(current),
        reportId: "report",
        reportStatus: "APPROVED",
        actorId: "admin",
        jobId: "job",
        now: new Date("2026-06-19T05:00:00.000Z"),
        takeDown: vi.fn(),
      }),
    ).rejects.toThrow(/stale/i);
    expect(calls.create).not.toHaveBeenCalled();

    const held = snapshot([
      {
        kind: "blocked",
        sourceIdentityKey: "sourceVehicleId:99",
        listingId: "listing-1",
        reason: "sold-preserved",
        section: "new",
      },
    ]);
    held.listings = [{ ...held.listings[0], status: "SOLD", soldAt: "2026-01-01T00:00:00.000Z", title: "2019 Mercedes A Class" }];
    const heldWriter = writer();
    const heldResult = await applyFrozenPlan({
      client: heldWriter.client,
      snapshot: held,
      storedFingerprint: fingerprintSnapshot(held),
      reportId: "report",
      reportStatus: "APPROVED",
      actorId: "admin",
      jobId: "job",
      now: new Date("2026-06-19T05:00:00.000Z"),
      takeDown: vi.fn(),
    });
    expect(heldResult.status).toBe("applied");
    expect(heldWriter.calls.create).not.toHaveBeenCalled();
    expect(
      heldWriter.calls.updateMany.mock.calls.some(([call]) => {
        const where = (call as { where?: { status?: string } }).where;
        return where?.status === "LIVE";
      }),
    ).toBe(false);
  });

  it("is idempotent when the report was already applied", async () => {
    const current = snapshot([update]);
    const { client, calls } = writer();
    const result = await applyFrozenPlan({
      client,
      snapshot: current,
      storedFingerprint: fingerprintSnapshot(current),
      reportId: "report",
      reportStatus: "APPLIED",
      actorId: "admin",
      jobId: "job",
      now: new Date(),
      takeDown: vi.fn(),
    });
    expect(result.status).toBe("already-applied");
    expect(calls.create).not.toHaveBeenCalled();
  });
});
