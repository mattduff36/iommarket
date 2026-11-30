import { type ListingStatus, Prisma } from "@prisma/client";
import { LISTING_DURATION_DAYS } from "../listing-status";
import { db } from "@/lib/db";
import { transitionListingStatus } from "@/lib/listings/status-events";

export function liveListingWhere(now = new Date()): Prisma.ListingWhereInput {
  return {
    status: "LIVE",
    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
  };
}

export function liveOrSoldListingWhere(
  includeSold: boolean,
  now = new Date()
): Prisma.ListingWhereInput {
  if (includeSold) {
    return {
      OR: [liveListingWhere(now), { status: "SOLD" }],
    };
  }
  return liveListingWhere(now);
}

export function isListingEffectivelyExpired(input: {
  status: ListingStatus;
  expiresAt: Date | null;
}): boolean {
  return (
    input.status === "EXPIRED" ||
    (input.status === "LIVE" &&
      input.expiresAt !== null &&
      input.expiresAt.getTime() <= Date.now())
  );
}

let lastExpirySweepAt = 0;
const EXPIRY_SWEEP_INTERVAL_MS = 60_000;
const EXPIRY_SWEEP_BATCH_SIZE = 200;

export async function expireStaleLiveListings(options?: {
  force?: boolean;
}): Promise<number> {
  const nowMs = Date.now();
  if (
    !options?.force &&
    nowMs - lastExpirySweepAt < EXPIRY_SWEEP_INTERVAL_MS
  ) {
    return 0;
  }
  lastExpirySweepAt = nowMs;

  const staleListings = await db.listing.findMany({
    where: {
      status: "LIVE",
      expiresAt: { lte: new Date(nowMs) },
    },
    select: { id: true, lifecycleRevision: true, featured: true },
    orderBy: { expiresAt: "asc" },
    take: EXPIRY_SWEEP_BATCH_SIZE,
  });

  const featuredIds = staleListings.filter(listing => listing.featured).map(listing => listing.id);
  // Featured runs to the original deadline. At rollover only the standard advert continues.
  if (featuredIds.length) await db.$executeRaw`
    UPDATE "Listing" l
    SET featured = false, "expiresAt" = sightings.deadline,
        "lifecycleRevision" = l."lifecycleRevision" + 1, "updatedAt" = CURRENT_TIMESTAMP
    FROM (
      SELECT i."listingId", d.id AS dealer_id, d."userId" AS owner_id,
        LEAST((a->'review'->>'capturedAt')::timestamptz, r."createdAt" AT TIME ZONE 'UTC')
          + ${LISTING_DURATION_DAYS} * interval '1 day' AS deadline
      FROM "DealerStockSourceIdentity" i
      JOIN "DealerStockSourceBinding" b ON b.id = i."bindingId" AND b."dealerId" = i."dealerId"
      JOIN "DealerProfile" d ON d.id = b."dealerId"
      JOIN "User" u ON u.id = d."userId"
      JOIN "DealerStockSyncReport" r ON r."scrapeRunId" = i."lastSeenRunId" AND r."bindingId" = b.id
      CROSS JOIN LATERAL jsonb_array_elements(r.plan->'actions') a
      WHERE i."listingId" IN (${Prisma.join(featuredIds)}) AND b."verifiedAt" IS NOT NULL AND NOT d."isAdminPreview" AND u.role = 'DEALER'
        AND u."disabledAt" IS NULL AND u."deletedAt" IS NULL AND i."absenceCount" = 0
        AND r.status <> 'FAILED' AND a->>'listingId' = i."listingId"
        AND a->>'sourceIdentityKey' = i."sourceIdentityKey" AND a->'review'->>'availability' = 'available'
        AND jsonb_typeof(a->'review'->'pricePence') = 'number' AND (a->'review'->'pricePence') > '0'::jsonb
        AND NOT (COALESCE(a->'review'->'flags','[]'::jsonb) ? 'price-on-application')
        AND (a->>'kind' IN ('unchanged','update') OR
          (a->>'kind' = 'conflict' AND a->>'reason' IN ('dealer-edited','absent-baseline')))
    ) sightings
    WHERE l.id = sightings."listingId" AND l."dealerId" = sightings.dealer_id AND l."userId" = sightings.owner_id
      AND l.featured AND l.status = 'LIVE' AND l."expiresAt" <= CURRENT_TIMESTAMP AND sightings.deadline > CURRENT_TIMESTAMP
      AND l."soldAt" IS NULL AND l."ownerArchivedAt" IS NULL AND l."retentionPurgedAt" IS NULL
      AND l."previewPackId" IS NULL AND NOT l."stockReviewHeld"
      AND NOT EXISTS (SELECT FROM "ListingRevision" v WHERE v."listingId" = l.id AND v.status IN ('DRAFT','PENDING'))
  `;

  let updated = 0;
  for (const listing of staleListings) {
    try {
      await transitionListingStatus({
        listingId: listing.id,
        action: "EXPIRE",
        expectedRevision: listing.lifecycleRevision,
        actor: { id: null, role: "SYSTEM" },
        source: "SYSTEM",
        notes: "Listing expired automatically after expiry date",
      });
      updated += 1;
    } catch {
      // Best effort sweep; do not fail request paths.
    }
  }

  return updated;
}
