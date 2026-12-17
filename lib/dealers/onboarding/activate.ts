import { billingCampaignAvailable, isBillingCampaign } from "@/lib/dealers/billing/campaign";
import type { Prisma } from "@prisma/client";
import { recordAcceptance } from "@/lib/policy/acceptance";
import { ONBOARDING_PRO_ENDS_AT, planPromotionGrant, type PromotionGrantSnapshot } from "@/lib/dealers/onboarding/grant-plan";
import { buildOnboardingPolicySnapshot } from "@/lib/dealers/onboarding/policy-snapshot";

type ClaimClient = Prisma.TransactionClient;

export class OnboardingClaimError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OnboardingClaimError";
  }
}

export async function commitOnboardingClaim(
  tx: ClaimClient,
  input: {
    inviteId: string;
    tokenHash: string;
    leaseToken: string;
    now: Date;
    leaseExpiresAt: Date;
    recipientEmailNorm: string;
    actorUserId: string;
  },
) {
  const invite = await tx.dealerOnboardingInvite.findUnique({
    where: { id: input.inviteId },
    include:{campaign:{select:{key:true}}},
  });
  if (!invite || invite.tokenHash !== input.tokenHash) {
    throw new OnboardingClaimError("This invitation link is no longer valid.");
  }
  if (!billingCampaignAvailable(invite.campaign?.key, invite.dealerId)) throw new OnboardingClaimError("This billing invitation is currently unavailable.");
  if (invite.recipientEmailNorm !== input.recipientEmailNorm) {
    throw new OnboardingClaimError("This invitation link is no longer valid.");
  }
  if (invite.status === "COMPLETED") return { kind: "already-complete" as const };
  if (invite.status === "REVOKED" || invite.status === "EXPIRED") {
    throw new OnboardingClaimError("This invitation is no longer valid.");
  }
  if (invite.status === "FINALIZING_AUTH") {
    const resumed = await tx.dealerOnboardingInvite.updateMany({
      where: {
        id: invite.id,
        tokenHash: input.tokenHash,
        status: "FINALIZING_AUTH",
        OR: [
          { leaseExpiresAt: null },
          { leaseExpiresAt: { lt: input.now } },
          { leaseToken: input.leaseToken },
        ],
      },
      data: {
        leaseToken: input.leaseToken,
        leaseExpiresAt: input.leaseExpiresAt,
        lastError: null,
      },
    });
    if (resumed.count !== 1) {
      throw new OnboardingClaimError(
        "This invitation is already being completed. Wait a moment and try again.",
      );
    }
    return { kind: "resume" as const };
  }

  if (invite.expiresAt.getTime() <= input.now.getTime()) {
    throw new OnboardingClaimError("Open your original invitation to verify your email and continue.");
  }
  if (invite.status !== "SENT" && invite.status !== "CLAIMING") {
    throw new OnboardingClaimError("This invitation is no longer valid.");
  }

  const claimed = await tx.dealerOnboardingInvite.updateMany({
    where: {
      id: invite.id,
      tokenHash: input.tokenHash,
      status: { in: ["SENT", "CLAIMING"] },
      expiresAt: { gt: input.now },
      OR: [
        { leaseExpiresAt: null },
        { leaseExpiresAt: { lt: input.now } },
        { leaseToken: input.leaseToken },
      ],
    },
    data: {
      status: "CLAIMING",
      leaseToken: input.leaseToken,
      leaseExpiresAt: input.leaseExpiresAt,
      claimedAt: invite.claimedAt ?? input.now,
    },
  });
  if (claimed.count !== 1) {
    throw new OnboardingClaimError(
      "This invitation is already being completed. Wait a moment and try again.",
    );
  }

  const dealer = await tx.dealerProfile.findUnique({
    where: { id: invite.dealerId },
    include: {
      user: { select: { id: true, authUserId: true, email: true, role: true, disabledAt: true, deletedAt: true } },
      subscriptions: {
        select: {
          id: true,
          source: true,
          status: true,
          grantStartsAt: true,
          grantEndsAt: true,
          revokedAt: true,
          currentPeriodEnd: true,
          promotionCampaignId: true,
        },
      },
      listings: { select: { id: true, userId: true, dealerId: true } },
    },
  });
  if (
    !dealer ||
    dealer.isAdminPreview ||
    dealer.userId !== invite.userId ||
    dealer.user.id !== invite.userId ||
    dealer.user.authUserId !== invite.targetAuthUserId ||
    dealer.user.role !== "DEALER" ||
    dealer.user.disabledAt ||
    dealer.user.deletedAt ||
    dealer.listings.some(
      (listing) => listing.userId !== dealer.userId || listing.dealerId !== dealer.id,
    )
  ) {
    throw new OnboardingClaimError("This dealer account can no longer be claimed.");
  }

  const emailOwner = await tx.user.findFirst({
    where: {
      email: { equals: input.recipientEmailNorm, mode: "insensitive" },
      NOT: { id: dealer.userId },
    },
    select: { id: true },
  });
  if (emailOwner) {
    throw new OnboardingClaimError("That email address is already used by another account.");
  }

  const billing = isBillingCampaign(invite.campaign?.key) ? await tx.dealerBillingOffer.findUnique({where:{claimId:invite.id}}) : null;
  if (isBillingCampaign(invite.campaign?.key) && !billing) throw new OnboardingClaimError("This billing invitation is unavailable.");
  if(billing && (billing.status !== "INVITED")) throw new OnboardingClaimError("This billing invitation is no longer available.");
  if (billing && (billing.dealerId !== dealer.id || dealer.subscriptions.some(s =>
    s.source === "PAYMENT" && s.status === "ACTIVE" && s.currentPeriodEnd && s.currentPeriodEnd > input.now
  ))) throw new OnboardingClaimError("This dealer account no longer qualifies for the offer.");
  const grant = billing || input.now>=ONBOARDING_PRO_ENDS_AT ? {kind:"billing" as const,subscriptionId:null,startsAt:input.now,endsAt:billing?.fixedEnd??null} : planPromotionGrant({
    subscriptions: dealer.subscriptions as PromotionGrantSnapshot[],
    now: input.now,
    campaignId: invite.campaignId,
    preparedEmail: invite.originalEmail,
  });
  if ("blocked" in grant) {
    throw new OnboardingClaimError(
      grant.blocked === "paid-subscription"
        ? "This dealer already has a paid subscription."
        : grant.blocked === "promotion-ended"
          ? "Complimentary Pro access has ended."
          : "This dealer has conflicting complimentary access. Contact iTrader support.",
    );
  }

  await tx.user.update({
    where: { id: dealer.userId },
    data: { email: input.recipientEmailNorm },
  });
  const updatedUser = await tx.user.findUnique({
    where: { id: dealer.userId },
    select: { id: true, authUserId: true, email: true },
  });
  if (
    updatedUser?.id !== dealer.userId ||
    updatedUser.authUserId !== invite.targetAuthUserId ||
    updatedUser.email.toLowerCase() !== input.recipientEmailNorm
  ) {
    throw new OnboardingClaimError("This dealer account can no longer be claimed.");
  }

  await recordAcceptance(tx, {
    userId: dealer.userId,
    acceptanceType: "AGE_18",
    source: "ONBOARDING",
  });
  await recordAcceptance(tx, {
    userId: dealer.userId,
    acceptanceType: "ACCOUNT_BUNDLE",
    source: "ONBOARDING",
  });
  await recordAcceptance(tx, {
    userId: dealer.userId,
    acceptanceType: "PRIVACY_NOTICE",
    source: "ONBOARDING",
  });
  await recordAcceptance(tx, {
    userId: dealer.userId,
    acceptanceType: "DEALER_BUNDLE",
    source: "ONBOARDING",
  });

  // A billing claim only establishes the owner. Apply its package after payment setup.
  if (!billing) await tx.dealerProfile.update({
    where: { id: dealer.id },
    data: { tier: "PRO" },
  });

  if (grant.kind === "create") {
    await tx.subscription.create({
      data: {
        dealerId: dealer.id,
        paymentProvider: "ADMIN" as const,
        source: "ADMIN_GRANT" as const,
        status: "ACTIVE" as const,
        currentPeriodEnd: grant.endsAt,
        grantStartsAt: grant.startsAt,
        grantEndsAt: grant.endsAt,
        revokedAt: null,
        promotionCampaignId: invite.campaignId,
        grantedByAdminId: invite.createdByAdminId,
      },
    });
  }
  if (grant.kind === "reconcile") {
    const reconciled = await tx.subscription.updateMany({
      where: {
        id: grant.subscriptionId,
        dealerId: dealer.id,
        source: "ADMIN_GRANT",
        status: "ACTIVE",
        revokedAt: null,
      },
      data: {
        currentPeriodEnd: grant.endsAt,
        grantEndsAt: grant.endsAt,
        promotionCampaignId: invite.campaignId,
      },
    });
    if (reconciled.count !== 1) {
      throw new OnboardingClaimError(
        "This dealer's complimentary access changed during activation. Try again.",
      );
    }
  }

  const finalized = await tx.dealerOnboardingInvite.updateMany({
    where: { id: invite.id, status: "CLAIMING", leaseToken: input.leaseToken },
    data: { status: "FINALIZING_AUTH", finalizingAt: input.now, lastError: null },
  });
  if (finalized.count !== 1) {
    throw new OnboardingClaimError("This invitation changed during activation. Try again.");
  }

  await tx.dealerOnboardingInviteEvent.create({
    data: {
      inviteId: invite.id,
      fromStatus: invite.status,
      toStatus: "FINALIZING_AUTH",
      actorUserId: input.actorUserId,
      source: "CLAIM",
      policySnapshot: buildOnboardingPolicySnapshot(input.now),
      metadata: {
        preservedUserId: dealer.userId,
        preservedAuthUserId: invite.targetAuthUserId,
        preservedDealerId: dealer.id,
        listingCount: dealer.listings.length,
        grantAction: grant.kind,
        grantSubscriptionId: grant.kind === "create" ? null : grant.subscriptionId,
        grantStartsAt: grant.startsAt.toISOString(),
        grantEndsAt: grant.endsAt?.toISOString() ?? null,
        preservedExistingGrant: grant.kind === "preserve" || grant.kind === "reconcile",
      },
    },
  });

  return { kind: "finalizing" as const };
}

export async function markOnboardingCompleted(
  tx: ClaimClient,
  input: {
    inviteId: string;
    userId: string;
    dealerId: string;
    targetAuthUserId: string;
    actorUserId: string;
    now: Date;
  },
) {
  const completed = await tx.dealerOnboardingInvite.updateMany({
    where: {
      id: input.inviteId,
      userId: input.userId,
      dealerId: input.dealerId,
      targetAuthUserId: input.targetAuthUserId,
      status: "FINALIZING_AUTH",
    },
    data: {
      status: "COMPLETED",
      completedAt: input.now,
      leaseToken: null,
      leaseExpiresAt: null,
      lastError: null,
    },
  });
  if (completed.count !== 1) {
    const current = await tx.dealerOnboardingInvite.findUnique({
      where: { id: input.inviteId },
      select: { status: true },
    });
    if (current?.status === "COMPLETED") return { already: true as const };
    throw new OnboardingClaimError("Unable to finish dealer onboarding.");
  }
  await tx.dealerOnboardingInviteEvent.create({
    data: {
      inviteId: input.inviteId,
      fromStatus: "FINALIZING_AUTH",
      toStatus: "COMPLETED",
      actorUserId: input.actorUserId,
      source: "AUTH",
      metadata: { authEmailUpdated: true },
    },
  });
  return { already: false as const };
}
