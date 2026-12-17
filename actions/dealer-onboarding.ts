"use server";

import { findVerification, requestVerification, redeemVerification } from "@/lib/dealers/onboarding/reverify";
import { billingCampaignAvailable, isBillingCampaign } from "@/lib/dealers/billing/campaign";
import { hasFreshOnboardingSession } from "@/lib/dealers/onboarding/session-cutoff";
import { redirect } from "next/navigation";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import { rateLimitActionError } from "@/lib/rate-limit-result";
import { captureException } from "@/lib/monitoring";
import { journeyUnknownResult } from "@/lib/forms/journey-public-error";
import { onboardingPublicMessage } from "@/lib/forms/known-domain-messages";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { resolveOnboardingOrigin } from "@/lib/dealers/onboarding/deployment-origin";
import {
  commitOnboardingClaim,
  markOnboardingCompleted,
  OnboardingClaimError,
} from "@/lib/dealers/onboarding/activate";
import {
  findAuthUserByEmail,
  generateDealerRecoveryLink,
  invalidateDealerAuthSessions,
  revokeAuthUserSessions,
  updateAuthUserEmail,
} from "@/lib/dealers/onboarding/auth-admin";
import {
  readOnboardingClaimCookie,
  writeOnboardingClaimCookie,
} from "@/lib/dealers/onboarding/claim-cookie";
import { buildOnboardingRedirectUrl } from "@/lib/dealers/onboarding/recovery-link";
import { displayOnboardingStatus } from "@/lib/dealers/onboarding/statuses";
import {
  createLeaseToken,
  hashOnboardingToken,
  ONBOARDING_LEASE_MS,
  onboardingTokenMatches,
  sanitizeOnboardingError,
} from "@/lib/dealers/onboarding/tokens";
import {
  onboardingAcceptanceSchema,
  onboardingClaimSchema,
} from "@/lib/validations/dealer-onboarding";

const CLAIM_RATE = { windowMs: 10 * 60_000, maxRequests: 8 };

export async function beginDealerOnboardingClaim(input: { token: string }):Promise<{error?:string;verificationSent?:boolean;resumeBilling?:boolean;data?:{actionLink:string}}> {
  const parsed = onboardingClaimSchema.safeParse(input);
  if (!parsed.success) return { error: "This invitation link is not valid." };
  const tokenHash = hashOnboardingToken(parsed.data.token);
  const bootstrapRateError = rateLimitActionError(
    await checkRateLimit(`dealer-onboarding-bootstrap:${tokenHash}`, {
      ...CLAIM_RATE,
      policy: "dealer-onboarding-bootstrap",
    }),
    "Too many attempts. Wait a few minutes and try again.",
  );
  if (bootstrapRateError) return { error: bootstrapRateError };

  try {
    const direct = await db.dealerOnboardingInvite.findUnique({ where: { tokenHash }, include: { campaign: { select: {key:true} } } });
    const now = new Date();
    const proof = parsed.data.token.startsWith("verify_");
    const linked = direct ? null : await findVerification(tokenHash, proof);
    const invite = direct ?? linked?.invite;
    if (!invite || invite.revokedAt || (direct && !onboardingTokenMatches(parsed.data.token, invite.tokenHash))) {
      return { error: "This invitation link is not valid." };
    }
    if (!billingCampaignAvailable(invite.campaign?.key, invite.dealerId)) return {error:"This billing invitation is currently unavailable."};
    const billing = isBillingCampaign(invite.campaign?.key);
    if (billing && !await db.dealerBillingOffer.count({
      where:{claimId:invite.id,dealerId:invite.dealerId,...(invite.status === "COMPLETED" ? {} : {status:"INVITED"})},
    })) return {error:"This billing invitation is unavailable."};
    if (invite.status === "COMPLETED" && billing) {
      // A used invitation may resume normal sign-in, never grant another recovery session.
      return { resumeBilling: true };
    }
    const displayed = displayOnboardingStatus(invite.status, invite.expiresAt, now);
    let claimToken = parsed.data.token;
    if (linked || displayed === "EXPIRED") {
      if (!["SENT", "EXPIRED", "CLAIMING"].includes(invite.status) ||
          (invite.leaseExpiresAt && invite.leaseExpiresAt > now))
        return { error: "Please contact iTrader to verify your account owner email." };
      const latest = await db.dealerBillingOffer.findFirst({
        where: { dealerId: invite.dealerId }, orderBy: { createdAt: "desc" }, select: { status: true },
      });
      if (latest?.status === "ON_HOLD") return { error: "Invitations are paused for this dealer." };
      if (!linked || !proof) return await requestVerification(invite, tokenHash);
      const session = await redeemVerification(tokenHash, linked.link, now);
      if (!session) return { error: "Open your original invitation to verify your email again." };
      claimToken = session;
    } else if (
      invite.status !== "SENT" &&
      invite.status !== "CLAIMING" &&
      invite.status !== "FINALIZING_AUTH"
    ) {
      return { error: "This invitation is no longer valid." };
    }

    const recovery = await generateRecoveryForInvite(invite);
    if (recovery.authUserId !== invite.targetAuthUserId) {
      return { error: "This invitation does not match the dealer account." };
    }
    if (invite.status !== "FINALIZING_AUTH") {
      const claim = await db.dealerOnboardingInvite.updateMany({
        where: { id: invite.id, status: { in: ["SENT", "CLAIMING"] }, tokenHash: hashOnboardingToken(claimToken) },
        data: { status: "CLAIMING", claimedAt: invite.claimedAt ?? now },
      });
      if (claim.count !== 1) return { error: "This invitation is no longer valid." };
    }
    await writeOnboardingClaimCookie(claimToken);
    return { data: { actionLink: recovery.actionLink } };
  } catch (error) {
    await captureException({
      source: "SERVER",
      error,
      action: "beginDealerOnboardingClaim",
      route: "/dealer/onboarding/claim",
      requestPath: "/dealer/onboarding/claim",
    });
    return { error: "Unable to continue this invitation. Try the email link again." };
  }
}

export async function completeDealerOnboardingClaim(input: {
  password: string;
  confirmPassword: string;
  ageAttested: boolean;
  accountPoliciesAccepted: boolean;
  dealerPoliciesAccepted: boolean;
}) {
  const parsed = onboardingAcceptanceSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.flatten().fieldErrors };

  const cookieToken = await readOnboardingClaimCookie();
  if (!cookieToken || cookieToken.length < 32) {
    return { error: "Open the invitation email and continue securely again." };
  }
  const tokenHash = hashOnboardingToken(cookieToken);
  const submitRateError = rateLimitActionError(
    await checkRateLimit(`dealer-onboarding-submit:${tokenHash}`, {
      ...CLAIM_RATE,
      policy: "dealer-onboarding-submit",
    }),
    "Too many attempts. Wait a few minutes and try again.",
  );
  if (submitRateError) return { error: submitRateError };

  const invite = await db.dealerOnboardingInvite.findUnique({ where: { tokenHash }, include: { campaign: { select: {key:true} } } });
  if (!invite || !onboardingTokenMatches(cookieToken, invite.tokenHash)) {
    return { error: "This invitation link is not valid." };
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || user.id !== invite.targetAuthUserId) {
    return { error: "This secure link does not match the invitation." };
  }
  if (invite.status === "REVOKED" || invite.status === "EXPIRED") {
    return { error: "This invitation is no longer valid." };
  }

  const now = new Date();
  let signedIn = false;
  const leaseToken = invite.status === "COMPLETED" ? null : createLeaseToken();
  try {
    if (!billingCampaignAvailable(invite.campaign?.key, invite.dealerId)) return {error:"This billing invitation is currently unavailable."};
    const billing = isBillingCampaign(invite.campaign?.key);
    if (billing && !await db.dealerBillingOffer.count({where:{claimId:invite.id}})) return {error:"This billing invitation is unavailable."};
    if (leaseToken && billing) {
      const owner = await findAuthUserByEmail(invite.recipientEmailNorm);
      if (owner && owner.id !== invite.targetAuthUserId) {
        throw new OnboardingClaimError("That email address is already used by another account.");
      }
    }
    if (leaseToken) {
      const outcome = await runSerializable((tx) =>
        commitOnboardingClaim(tx, {
          inviteId: invite.id,
          tokenHash,
          leaseToken,
          now,
          leaseExpiresAt: new Date(now.getTime() + ONBOARDING_LEASE_MS),
          recipientEmailNorm: invite.recipientEmailNorm,
          actorUserId: invite.userId,
        }),
      );
      if (outcome.kind !== "already-complete") {
        await renewOnboardingLease(invite.id, leaseToken);
        const passwordResult = await supabase.auth.updateUser({
          password: parsed.data.password,
        });
        if (passwordResult.error) {
          await releaseOnboardingLease(invite.id, leaseToken);
          return { error: "Choose a stronger password, then try again." };
        }
        await renewOnboardingLease(invite.id, leaseToken);
        const updatedAuth = await updateAuthUserEmail({
          authUserId: invite.targetAuthUserId,
          email: invite.recipientEmailNorm,
        });
        if (
          updatedAuth.id !== invite.targetAuthUserId ||
          updatedAuth.email.trim().toLowerCase() !== invite.recipientEmailNorm
        ) {
          await releaseOnboardingLease(invite.id, leaseToken);
          throw new OnboardingClaimError("Unable to confirm the dealer email address.");
        }
      }
    }

    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.access_token) {
      throw new Error("Unable to finish signing out the old session.");
    }
    if (leaseToken) await renewOnboardingLease(invite.id, leaseToken);
    await revokeAuthUserSessions(session.access_token);
    await invalidateDealerAuthSessions(invite.targetAuthUserId);
    const signedOut = await supabase.auth.signOut({ scope: "global" });
    if (signedOut.error) {
      throw new Error("Unable to finish signing out the old session.");
    }
    if (invite.status !== "COMPLETED") {
      await runSerializable((tx) =>
        markOnboardingCompleted(tx, {
          inviteId: invite.id,
          userId: invite.userId,
          dealerId: invite.dealerId,
          targetAuthUserId: invite.targetAuthUserId,
          actorUserId: invite.userId,
          now: new Date(),
        }),
      );
    }
    if (!billing) return { data: { completed: true as const } };
    // Activation is durable. A temporary sign-in failure can use ordinary password login.
    try {
      const login = await supabase.auth.signInWithPassword({
        email: invite.recipientEmailNorm,
        password: parsed.data.password,
      });
      signedIn = !login.error && await hasFreshOnboardingSession(
        supabase.auth, login.data.session, invite.targetAuthUserId,
      );
    } catch {
      signedIn = false;
    }
  } catch (error) {
    const known = onboardingPublicMessage(error);
    if (known) return { error: known };
    const lastError = sanitizeOnboardingError(error);
    if (leaseToken) {
      await db.dealerOnboardingInvite.updateMany({
        where: {
          id: invite.id,
          leaseToken,
          status: { in: ["CLAIMING", "FINALIZING_AUTH"] },
        },
        data: { lastError, leaseToken: null, leaseExpiresAt: null },
      }).catch(() => undefined);
    }
    return journeyUnknownResult({
      error,
      journey: "dealer-admin",
      action: "completeDealerOnboardingClaim",
      route: "/dealer/onboarding/accept",
      kind: "write",
      message: "We couldn't confirm that this dealer account was activated. Check the invitation before submitting again.",
      userId: invite.userId,
      tags: { inviteId: invite.id },
    });
  }
  redirect(signedIn ? "/dealer/billing-offer" : "/sign-in?next=%2Fdealer%2Fbilling-offer");
}

async function generateRecoveryForInvite(invite: {
  status: string;
  originalEmail: string;
  recipientEmailNorm: string;
  targetAuthUserId: string;
}) {
  const emails = invite.status === "FINALIZING_AUTH"
    ? [invite.recipientEmailNorm, invite.originalEmail]
    : [invite.originalEmail];
  let lastError: unknown;
  for (const email of emails) {
    try {
      const recovery = await generateDealerRecoveryLink({
        email,
        redirectTo: buildOnboardingRedirectUrl(resolveOnboardingOrigin().origin),
      });
      if (recovery.authUserId === invite.targetAuthUserId) return recovery;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Unable to start secure account claim.");
}

async function renewOnboardingLease(inviteId: string, leaseToken: string) {
  const renewed = await db.dealerOnboardingInvite.updateMany({
    where: {
      id: inviteId,
      leaseToken,
      status: { in: ["CLAIMING", "FINALIZING_AUTH"] },
    },
    data: { leaseExpiresAt: new Date(Date.now() + ONBOARDING_LEASE_MS) },
  });
  if (renewed.count !== 1) {
    throw new OnboardingClaimError(
      "This invitation is already being completed. Wait a moment and try again.",
    );
  }
}

async function releaseOnboardingLease(inviteId: string, leaseToken: string) {
  await db.dealerOnboardingInvite.updateMany({
    where: {
      id: inviteId,
      leaseToken,
      status: { in: ["CLAIMING", "FINALIZING_AUTH"] },
    },
    data: { leaseToken: null, leaseExpiresAt: null },
  }).catch(() => undefined);
}

async function runSerializable<T>(callback: (tx: Prisma.TransactionClient) => Promise<T>) {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await db.$transaction(callback, { isolationLevel: "Serializable" });
    } catch (error) {
      lastError = error;
      if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        (error.code !== "P2034" && !isActiveAdminGrantUniqueConflict(error)) ||
        attempt === 1
      ) {
        throw error;
      }
    }
  }
  throw lastError;
}

function isActiveAdminGrantUniqueConflict(
  error: Prisma.PrismaClientKnownRequestError,
) {
  if (error.code !== "P2002" || error.meta?.modelName !== "Subscription") {
    return false;
  }
  const target = error.meta.target;
  return target === "Subscription_active_admin_grant_dealerId_key" ||
    (Array.isArray(target) && target.length === 1 && target[0] === "dealerId");
}
