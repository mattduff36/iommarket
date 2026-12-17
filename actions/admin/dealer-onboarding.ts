"use server";

import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { dealerBillingAvailable } from "@/lib/dealers/billing/ripple-links";
import { isBillingCampaign } from "@/lib/dealers/billing/campaign";
import { requireRole } from "@/lib/auth";
import { logAdminAction } from "@/lib/admin/audit";
import { checkRateLimit } from "@/lib/rate-limit";
import { rateLimitActionError } from "@/lib/rate-limit-result";
import { captureException } from "@/lib/monitoring";
import { buildDealerOnboardingEmail } from "@/lib/email/dealer-onboarding";
import { sendStrictResendEmail } from "@/lib/email/send-strict";
import {
  findAuthUserByEmail,
  invalidateDealerAuthSessions,
} from "@/lib/dealers/onboarding/auth-admin";
import { ensureOnboardingCampaign } from "@/lib/dealers/onboarding/campaign-record";
import { resolveOnboardingOrigin } from "@/lib/dealers/onboarding/deployment-origin";
import { isOnboardingEligibleDealer } from "@/lib/dealers/onboarding/eligible-dealers";
import { planPromotionGrant } from "@/lib/dealers/onboarding/grant-plan";
import { buildOnboardingClaimUrl } from "@/lib/dealers/onboarding/recovery-link";
import {
  getOnboardingTestAccount,
  hasOnboardingTestProvenance,
} from "@/lib/dealers/onboarding/test-accounts";
import {
  canResendOnboardingInvite,
  canRevokeOnboardingInvite,
  LIVE_ONBOARDING_STATUSES,
} from "@/lib/dealers/onboarding/statuses";
import {
  createOnboardingToken,
  hashOnboardingToken,
  ONBOARDING_INVITE_TTL_MS,
  sanitizeOnboardingError,
} from "@/lib/dealers/onboarding/tokens";
import {
  onboardingInviteIdSchema,
  sendDealerOnboardingSchema,
} from "@/lib/validations/dealer-onboarding";

const SEND_RATE = { windowMs: 10 * 60_000, maxRequests: 10 };

export async function sendDealerOnboardingInvite(input: {
  dealerId: string;
  recipientEmail: string;
}) {
  const admin = await requireRole("ADMIN");
  const parsed = sendDealerOnboardingSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.flatten().fieldErrors };
  const sendRateError = rateLimitActionError(
    await checkRateLimit(`dealer-onboarding-send:${admin.id}`, {
      ...SEND_RATE,
      policy: "dealer-onboarding-send",
    }),
    "Too many onboarding emails. Wait a few minutes and try again.",
  );
  if (sendRateError) return { error: sendRateError };

  const recipientEmailNorm = parsed.data.recipientEmail.trim().toLowerCase();
  try {
    const prepared = await prepareInvite({
      dealerId: parsed.data.dealerId,
      recipientEmailNorm,
      adminId: admin.id,
    });
    if ("error" in prepared) return { error: prepared.error };

    const claimUrl = buildOnboardingClaimUrl(
      resolveOnboardingOrigin().origin,
      prepared.token,
    );
    const email = buildDealerOnboardingEmail({
      dealerName: prepared.dealerName,
      claimUrl,
      expiresAt: prepared.expiresAt,
      preparedEmail: prepared.preparedIdentityEmail,
    });

    let sent: { id: string };
    try {
      sent = await sendStrictResendEmail({
        to: recipientEmailNorm,
        idempotencyKey: "dealer-account-" + prepared.inviteId + "-" + prepared.attempt,
        subject: email.subject,
        text: email.text,
        html: email.html,
        headers: {
          "X-Entity-Ref-ID": `dealer-onboarding-${prepared.inviteId}-${prepared.expiresAt.getTime()}`,
        },
      });
    } catch (error) {
      const lastError = sanitizeOnboardingError(error);
      await db.dealerOnboardingInvite.update({
        where: { id: prepared.inviteId, tokenHash: prepared.pendingHash, sendAttemptCount: prepared.attempt,
          status: prepared.preserve ? prepared.previousStatus : "SEND_FAILED" },
        data: prepared.preserve ? { lastError } : { status: "SEND_FAILED", lastError },
      });
      await db.dealerOnboardingInviteEvent.create({
        data: {
          inviteId: prepared.inviteId,
          fromStatus: prepared.previousStatus,
          toStatus: "SEND_FAILED",
          actorUserId: admin.id,
          source: "ADMIN",
          metadata: { reason: lastError },
        },
      });
      return {
        error:
          "The invitation email was not sent. No acceptance has been recorded.",
      };
    }

    try {
      await db.$transaction(async (tx) => {
        await tx.dealerOnboardingInvite.update({
          where: { id: prepared.inviteId, tokenHash: prepared.pendingHash, sendAttemptCount: prepared.attempt,
            status: prepared.preserve ? prepared.previousStatus : "SEND_FAILED" },
          data: {
            tokenHash: hashOnboardingToken(prepared.token),
            expiresAt: prepared.expiresAt,
            status: "SENT",
            sentAt: new Date(),
            resendMessageId: sent.id,
            lastError: null,
          },
        });
        await tx.dealerPromotionCampaign.update({
          where: { id: prepared.campaignId },
          data: { lockedAt: prepared.campaignLockedAt ?? new Date() },
        });
        await tx.dealerOnboardingInviteEvent.create({
          data: {
            inviteId: prepared.inviteId,
            fromStatus: prepared.previousStatus,
            toStatus: "SENT",
            actorUserId: admin.id,
            source: "ADMIN",
            metadata: { resendMessageId: sent.id },
          },
        });
      });
    } catch (error) {
      await captureException({
        source: "SERVER",
        error,
        action: "sendDealerOnboardingInvite",
        route: "/admin/dealer-onboarding",
        requestPath: "/admin/dealer-onboarding",
        userId: admin.id,
        tags: { inviteId: prepared.inviteId },
      });
      return {
        error:
          "The invitation email was sent, but its status was not saved. Refresh this page before sending again.",
      };
    }

    await logAdminAction({
      adminId: admin.id,
      action: prepared.resent
        ? "RESEND_DEALER_ONBOARDING_INVITE"
        : "SEND_DEALER_ONBOARDING_INVITE",
      entityType: "DealerOnboardingInvite",
      entityId: prepared.inviteId,
      details: {
        dealerId: parsed.data.dealerId,
        recipientEmailNorm,
        campaignEndsAt: prepared.campaignEndsAt.toISOString(),
      },
    });
    revalidatePath("/admin/dealer-onboarding");
    revalidatePath("/admin/dealers");
    return { data: { inviteId: prepared.inviteId, status: "SENT" as const } };
  } catch (error) {
    await captureException({
      source: "SERVER",
      error,
      action: "sendDealerOnboardingInvite",
      route: "/admin/dealer-onboarding",
      requestPath: "/admin/dealer-onboarding",
      userId: admin.id,
      tags: { dealerId: parsed.data.dealerId },
    });
    return { error: "Unable to prepare the dealer invitation." };
  }
}

export async function revokeDealerOnboardingInvite(input: {
  inviteId: string;
}) {
  const admin = await requireRole("ADMIN");
  const parsed = onboardingInviteIdSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.flatten().fieldErrors };

  try {
    const invite = await db.dealerOnboardingInvite.findUnique({
      where: { id: parsed.data.inviteId },include:{campaign:{select:{key:true}}},
    });
    if (!invite) return { error: "Invitation not found." };
    if (isBillingCampaign(invite.campaign?.key)) return {error:"Withdraw this invitation in Dealer billing."};
    if (!canRevokeOnboardingInvite(invite.status)) {
      return { error: "This invitation can no longer be revoked." };
    }
    await invalidateDealerAuthSessions(invite.targetAuthUserId);
    const now = new Date();
    await db.$transaction(async (tx) => {
      const revoked = await tx.dealerOnboardingInvite.updateMany({
        where: { id: invite.id, status: invite.status },
        data: {
          status: "REVOKED",
          revokedAt: now,
          tokenHash: hashOnboardingToken(createOnboardingToken()),
          leaseToken: null,
          leaseExpiresAt: null,
        },
      });
      if (revoked.count !== 1) {
        throw new Error("Invitation changed before it could be revoked.");
      }
      await tx.dealerOnboardingInviteEvent.create({
        data: {
          inviteId: invite.id,
          fromStatus: invite.status,
          toStatus: "REVOKED",
          actorUserId: admin.id,
          source: "ADMIN",
        },
      });
    });
    await logAdminAction({
      adminId: admin.id,
      action: "REVOKE_DEALER_ONBOARDING_INVITE",
      entityType: "DealerOnboardingInvite",
      entityId: invite.id,
      details: { dealerId: invite.dealerId },
    });
    revalidatePath("/admin/dealer-onboarding");
    return { data: { status: "REVOKED" as const } };
  } catch (error) {
    await captureException({
      source: "SERVER",
      error,
      action: "revokeDealerOnboardingInvite",
      route: "/admin/dealer-onboarding",
      requestPath: "/admin/dealer-onboarding",
      userId: admin.id,
    });
    return { error: "Unable to revoke the invitation." };
  }
}

async function prepareInvite(input: {
  dealerId: string;
  recipientEmailNorm: string;
  adminId: string;
}) {
  if (dealerBillingAvailable() && await db.dealerBillingOffer.count({where:{dealerId:input.dealerId,status:{in:["INVITED","ARRANGED","ACTIVE","FAILED","ON_HOLD"]}}})) {
    return {error:"Manage this dealer's billing invitation in Dealer billing."};
  }
  const campaign = await ensureOnboardingCampaign(input.adminId);
  const enabledPacks = await db.dealerPreviewPack.findMany({
    where: { enabled: true },
    select: { dealerKey: true },
  });
  const dealer = await db.dealerProfile.findUnique({
    where: { id: input.dealerId },
    include: {
      user: {
        select: {
          id: true,
          email: true,
          authUserId: true,
          role: true,
          disabledAt: true,
          deletedAt: true,
        },
      },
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
    },
  });
  if (
    !dealer ||
    !isOnboardingEligibleDealer(
      dealer,
      enabledPacks.map((pack) => pack.dealerKey),
      process.env.VERCEL_ENV,
    )
  ) {
    return { error: "Choose an active dealer account." };
  }

  const now = new Date();
  const existing = await db.dealerOnboardingInvite.findFirst({
    where: {
      dealerId: dealer.id,
      status: { in: [...LIVE_ONBOARDING_STATUSES, "EXPIRED"] },
    },
  });
  if(existing && existing.campaignId !== campaign.id) return {error:"Resolve the existing onboarding invitation first."};
  const preparedIdentityEmail = (existing?.originalEmail ?? dealer.user.email).trim();
  const grant = planPromotionGrant({
    subscriptions: dealer.subscriptions,
    now,
    campaignId: campaign.id,
    preparedEmail: preparedIdentityEmail,
  });
  if ("blocked" in grant) {
    return {
      error:
        grant.blocked === "paid-subscription"
          ? "This dealer has a paid subscription, so onboarding was not sent."
          : grant.blocked === "promotion-ended"
            ? "Complimentary Pro access has ended."
            : "This dealer has conflicting complimentary access, so onboarding was not sent.",
    };
  }

  const localOwner = await db.user.findFirst({
    where: {
      email: { equals: input.recipientEmailNorm, mode: "insensitive" },
      NOT: { id: dealer.userId },
    },
    select: { id: true },
  });
  if (localOwner)
    return { error: "That email address is already used by another account." };

  const authOwner = await findAuthUserByEmail(input.recipientEmailNorm);
  if (authOwner && authOwner.id !== dealer.user.authUserId) {
    return { error: "That email address is already used by another account." };
  }
  const foundingAuth = await findAuthUserByEmail(dealer.user.email);
  if (
    !foundingAuth ||
    foundingAuth.id !== dealer.user.authUserId ||
    (foundingAuth.email ?? "").trim().toLowerCase() !==
      dealer.user.email.trim().toLowerCase()
  ) {
    return { error: "This dealer account cannot be invited." };
  }
  const testAccount = getOnboardingTestAccount(
    dealer.user.email,
    process.env.VERCEL_ENV,
  );
  if (
    testAccount &&
    !hasOnboardingTestProvenance(foundingAuth.appMetadata, testAccount)
  ) {
    return { error: "This dealer account cannot be invited." };
  }

  const token = createOnboardingToken();
  const tokenHash = hashOnboardingToken(token);
  const expiresAt = new Date(now.getTime() + ONBOARDING_INVITE_TTL_MS);
  if (existing?.status === "FINALIZING_AUTH") {
    return { error: "This dealer has already started activation." };
  }
  if (
    existing &&
    !canResendOnboardingInvite(existing.status, existing.expiresAt, now)
  ) {
    return { error: "This invitation can no longer be sent." };
  }

  const preserve = existing && existing.recipientEmailNorm === input.recipientEmailNorm &&
    ["SENT","EXPIRED"].includes(existing.status);
  if (existing?.status === "CLAIMING" && existing.leaseExpiresAt && existing.leaseExpiresAt > now)
    return { error: "Account activation is in progress." };
  const lockedCampaign = await lockCampaignForSend(campaign);
  if (!lockedCampaign.ok) return { error: lockedCampaign.error };

  try {
    const invite = existing
      ? await db.dealerOnboardingInvite.update({
          where: { id: existing.id, tokenHash: existing.tokenHash, status: existing.status, updatedAt: existing.updatedAt },
          data: preserve ? {
            sendAttemptCount: { increment: 1 },
          } : {
            recipientEmailNorm: input.recipientEmailNorm,
            tokenHash,
            expiresAt,
            status: "SEND_FAILED",
            campaignStartsAt: campaign.startsAt,
            campaignEndsAt: campaign.endsAt,
            campaignTier: "PRO",
            lastError: null,
            leaseToken: null,
            leaseExpiresAt: null,
            sendAttemptCount: { increment: 1 },
          },
        })
      : await db.dealerOnboardingInvite.create({
          data: {
            campaignId: campaign.id,
            userId: dealer.userId,
            dealerId: dealer.id,
            targetAuthUserId: dealer.user.authUserId,
            originalEmail: dealer.user.email,
            recipientEmailNorm: input.recipientEmailNorm,
            tokenHash,
            expiresAt,
            status: "SEND_FAILED",
            campaignStartsAt: campaign.startsAt,
            campaignEndsAt: campaign.endsAt,
            campaignTier: "PRO",
            sendAttemptCount: 1,
            createdByAdminId: input.adminId,
          },
        });
    return {
      token,
      preserve,
      pendingHash: preserve ? existing.tokenHash : tokenHash,
      attempt: invite.sendAttemptCount,
      inviteId: invite.id,
      campaignId: lockedCampaign.id,
      campaignLockedAt: lockedCampaign.lockedAt,
      campaignStartsAt: lockedCampaign.startsAt,
      campaignEndsAt: lockedCampaign.endsAt,
      expiresAt,
      dealerName: dealer.name,
      preparedIdentityEmail,
      previousStatus: existing?.status ?? "SEND_FAILED",
      resent: Boolean(existing),
    };
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return { error: "That dealer or email already has an open invitation." };
    }
    throw error;
  }
}

async function lockCampaignForSend(campaign: {
  id: string;
  lockedAt: Date | null;
  startsAt: Date;
  endsAt: Date;
}): Promise<
  | {
      ok: true;
      id: string;
      lockedAt: Date;
      startsAt: Date;
      endsAt: Date;
    }
  | { ok: false; error: string }
> {
  if (campaign.lockedAt) {
    return {
      ok: true,
      id: campaign.id,
      lockedAt: campaign.lockedAt,
      startsAt: campaign.startsAt,
      endsAt: campaign.endsAt,
    };
  }
  const lockedAt = new Date();
  const locked = await db.dealerPromotionCampaign.updateMany({
    where: {
      id: campaign.id,
      lockedAt: null,
      startsAt: campaign.startsAt,
      endsAt: campaign.endsAt,
    },
    data: { lockedAt },
  });
  if (locked.count !== 1) {
    return {
      ok: false,
      error: "The launch campaign changed. Refresh and try again.",
    };
  }
  return {
    ok: true,
    id: campaign.id,
    lockedAt,
    startsAt: campaign.startsAt,
    endsAt: campaign.endsAt,
  };
}
