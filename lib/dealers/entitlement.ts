import { isProductionDealerBillingTarget } from "./billing/ripple-links";
import { isStagingOnlyFeatureEnabled } from "@/lib/deployment/environment";
import { firstChargeDate, localBillingDay } from "./billing/schedule";
import { termsSchema } from "./billing/types";
import { history } from "./billing/repository";
import { db } from "@/lib/db";
import type {
  DealerTier,
  Prisma,
  SubscriptionSource,
  SubscriptionStatus,
} from "@prisma/client";
import {
  getDealerTierFromProviderPlanId,
} from "@/lib/payments/ripple-mapping";

interface DealerSubscriptionRecord {
  id: string;
  source: SubscriptionSource;
  status: SubscriptionStatus;
  cancelAtPeriodEnd?: boolean;
  currentPeriodEnd: Date | null;
  grantStartsAt: Date | null;
  grantEndsAt: Date | null;
  revokedAt: Date | null;
}

export interface DealerAccessSubject {
  role: "USER" | "DEALER" | "ADMIN";
  dealerProfile: { id: string; tier: DealerTier } | null;
}

interface GrantAccessInput {
  dealerId: string;
  adminId: string;
  durationDays: number;
  now?: Date;
}

const DEALER_ACCESS_ROLES = new Set(["DEALER", "ADMIN"]);
const MILLISECONDS_PER_DAY = 86_400_000;

export type AdminGrantState = "NONE" | "ACTIVE" | "EXPIRED" | "REVOKED";

export interface DealerEntitlement {
  subscriptionId: string;
  source: SubscriptionSource;
  tier: DealerTier;
  endsAt: Date | null;
}

export function hasDealerAccountAccess(
  user: DealerAccessSubject
): user is DealerAccessSubject & {
  dealerProfile: NonNullable<DealerAccessSubject["dealerProfile"]>;
} {
  return DEALER_ACCESS_ROLES.has(user.role) && user.dealerProfile !== null;
}

export function listingDealerMatchesActor(
  user: DealerAccessSubject,
  listing: { dealerId: string | null },
): user is DealerAccessSubject & {
  dealerProfile: NonNullable<DealerAccessSubject["dealerProfile"]>;
} {
  return (
    listing.dealerId !== null &&
    hasDealerAccountAccess(user) &&
    listing.dealerId === user.dealerProfile.id
  );
}

export function hasMismatchedDealerListing(
  user: DealerAccessSubject,
  listing: { dealerId: string | null },
) {
  return (
    listing.dealerId !== null &&
    hasDealerAccountAccess(user) &&
    listing.dealerId !== user.dealerProfile.id
  );
}

export async function hasOperationalDealerAccess(
  user: DealerAccessSubject,
  now = new Date(),
) {
  if (!hasDealerAccountAccess(user)) return false;
  if (user.role === "ADMIN") return true;
  return Boolean(await getCurrentDealerEntitlement(user, now));
}

export function listingHasDealerSellerAccess(
  user: DealerAccessSubject,
  listing: { dealerId: string | null }
): boolean {
  return listing.dealerId !== null && hasDealerAccountAccess(user);
}

export function effectiveListingDealerId(
  user: DealerAccessSubject,
  listing: { dealerId: string | null }
): string | null {
  return listingHasDealerSellerAccess(user, listing) ? listing.dealerId : null;
}

export function getAdminGrantState(
  grant: Pick<
    DealerSubscriptionRecord,
    "status" | "grantStartsAt" | "grantEndsAt" | "revokedAt"
  > | null,
  now = new Date()
): AdminGrantState {
  if (!grant) return "NONE";
  if (grant.revokedAt || grant.status === "CANCELLED") return "REVOKED";
  if (
    grant.status !== "ACTIVE" ||
    !grant.grantStartsAt ||
    !grant.grantEndsAt ||
    grant.grantStartsAt > now ||
    grant.grantEndsAt <= now
  ) {
    return "EXPIRED";
  }

  return "ACTIVE";
}

export function isPaidSubscriptionEntitled(
  subscription: Pick<
    DealerSubscriptionRecord,
    "status" | "cancelAtPeriodEnd" | "currentPeriodEnd"
  >,
  now = new Date()
) {
  if (subscription.status !== "ACTIVE") return false;
  return (
    subscription.currentPeriodEnd !== null && subscription.currentPeriodEnd > now
  );
}

export function getPaidSubscriptionEntitlementWhere(
  now = new Date()
): Prisma.SubscriptionWhereInput {
  return {
    source: "PAYMENT",
    status: "ACTIVE",
    currentPeriodEnd: { gt: now },
  };
}

export function isActiveDealerSubscription(
  subscription: DealerSubscriptionRecord,
  now = new Date()
) {
  if (subscription.source === "PAYMENT") {
    return isPaidSubscriptionEntitled(subscription, now);
  }

  return getAdminGrantState(subscription, now) === "ACTIVE";
}

export async function getDealerEntitlement(
  dealerId: string,
  tier: DealerTier,
  now = new Date()
): Promise<DealerEntitlement | null> {
  const [paidSubscriptions, adminGrant] = await Promise.all([
    db.subscription.findMany({
      where: {
        dealerId,
        ...getPaidSubscriptionEntitlementWhere(now),
      },
      select: { id: true, source: true, currentPeriodEnd: true, providerPlanId: true },
    }),
    db.subscription.findFirst({
      where: {
        dealerId,
        source: "ADMIN_GRANT",
        status: "ACTIVE",
        revokedAt: null,
        grantStartsAt: { lte: now },
        grantEndsAt: { gt: now },
      },
      select: { id: true, source: true, grantEndsAt: true },
    }),
  ]);

  const paidSubscription = paidSubscriptions
    .map((subscription) => ({
      subscription,
      tier: getDealerTierFromProviderPlanId(subscription.providerPlanId),
    }))
    .filter((row): row is { subscription: (typeof paidSubscriptions)[number]; tier: DealerTier } => row.tier !== null)
    .sort((left, right) => Number(right.tier === "PRO") - Number(left.tier === "PRO"))[0];
  if (paidSubscription) {
    return {
      subscriptionId: paidSubscription.subscription.id,
      source: paidSubscription.subscription.source,
      tier: paidSubscription.tier,
      endsAt: paidSubscription.subscription.currentPeriodEnd,
    };
  }
  if (paidSubscriptions.length > 0) return null;
  if (!adminGrant) return null;

  return {
    subscriptionId: adminGrant.id,
    source: adminGrant.source,
    tier,
    endsAt: adminGrant.grantEndsAt,
  };
}

export async function getCurrentDealerEntitlement(
  user: DealerAccessSubject,
  now = new Date()
) {
  if (!hasDealerAccountAccess(user)) return null;

  return getDealerEntitlement(user.dealerProfile.id, user.dealerProfile.tier, now);
}

export async function grantAdminDealerAccess(
  tx: Prisma.TransactionClient,
  input: GrantAccessInput
) {
  const now = input.now ?? new Date();
  const staging = isStagingOnlyFeatureEnabled();
  if (staging) await tx.$queryRaw`SELECT id FROM "DealerProfile" WHERE id = ${input.dealerId} FOR UPDATE`;
  const paidSubscription = await tx.subscription.findFirst({
    where: {
      dealerId: input.dealerId,
      ...getPaidSubscriptionEntitlementWhere(now),
    },
    select: { id: true },
  });
  if (paidSubscription) {
    return { kind: "paid-access-preserved" as const, subscription: paidSubscription };
  }

  const existingGrant = await tx.subscription.findFirst({
    where: {
      ...((staging || isProductionDealerBillingTarget()) && { NOT: { id: { startsWith: "billing-bridge-" } } }),
      dealerId: input.dealerId,
      source: "ADMIN_GRANT",
      status: "ACTIVE",
    },
    select: {
      id: true,
      grantEndsAt: true,
      grantStartsAt: true,
    },
  });
  const isExtending = Boolean(
    existingGrant?.grantEndsAt && existingGrant.grantEndsAt > now
  );
  const startsAt = isExtending ? existingGrant?.grantStartsAt ?? now : now;
  const extensionBase = isExtending ? existingGrant?.grantEndsAt ?? now : now;
  const endsAt = new Date(
    extensionBase.getTime() + input.durationDays * MILLISECONDS_PER_DAY
  );

  const subscriptionData = {
    paymentProvider: "ADMIN" as const,
    source: "ADMIN_GRANT" as const,
    status: "ACTIVE" as const,
    currentPeriodEnd: endsAt,
    grantStartsAt: startsAt,
    grantEndsAt: endsAt,
    grantedByAdminId: input.adminId,
    revokedAt: null,
  };

  const subscription = existingGrant
    ? await tx.subscription.update({
        where: { id: existingGrant.id },
        data: subscriptionData,
      })
    : await tx.subscription.create({
        data: {
          dealerId: input.dealerId,
          ...subscriptionData,
        },
      });

  if (staging) {
    const scheduled = await tx.dealerBillingOffer.findFirst({
      where: { dealerId: input.dealerId, rippleLinkCode: null, paidCount: 0, status: { in: ["ARRANGED", "FAILED"] }, nextDue: { lt: endsAt } },
    });
    if (scheduled) {
      const due = firstChargeDate(termsSchema.parse(scheduled.terms), "grant", endsAt, now);
      await tx.dealerBillingOffer.update({
        where: { id: scheduled.id },
        data: {
          status: "ARRANGED", firstDue: due, nextDue: due,
          history: [...history(scheduled.history), { at: now.toISOString(), message: "Manual grant extended; first collection moved to " + localBillingDay(due) + "." }],
        },
      });
      const bridge = { dealerId: input.dealerId, source: "ADMIN_GRANT" as const, paymentProvider: "DEV" as const,
        status: "ACTIVE" as const, grantStartsAt: now, grantEndsAt: due, currentPeriodEnd: due, revokedAt: null };
      const id = "billing-bridge-" + scheduled.id;
      await tx.subscription.upsert({ where: { id }, create: { id, ...bridge }, update: bridge });
    }
  }

  return {
    kind: isExtending ? ("extended" as const) : ("granted" as const),
    subscription,
  };
}

export async function revokeAdminDealerAccess(
  tx: Prisma.TransactionClient,
  dealerId: string,
  now = new Date()
) {
  const staging = isStagingOnlyFeatureEnabled();
  if (staging) await tx.$queryRaw`SELECT id FROM "DealerProfile" WHERE id = ${dealerId} FOR UPDATE`;
  return tx.subscription.updateMany({
    where: {
      ...((staging || isProductionDealerBillingTarget()) && { NOT: { id: { startsWith: "billing-bridge-" } } }),
      dealerId,
      source: "ADMIN_GRANT",
      status: "ACTIVE",
    },
    data: {
      status: "CANCELLED",
      revokedAt: now,
    },
  });
}
