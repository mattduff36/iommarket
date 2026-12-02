import type { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { STAGING_ORIGIN } from "./staging-origin";
import { isApprovedStagingTestEmail } from "./staging-access-policy";
import { hashOnboardingToken, ONBOARDING_CLAIM_COOKIE } from "@/lib/dealers/onboarding/tokens";

// While a prepared dealer is being claimed, its temporary login still uses
// the placeholder email. Admit only the two invitation steps for that tester.
export async function canUseStagingDealerInvitation(request: NextRequest, authId?: string) {
  const path = request.nextUrl.pathname;
  const claim = path === "/dealer/onboarding/claim";
  if (!claim && (path !== "/dealer/onboarding/accept" || !authId)) return false;
  if (!["GET", "HEAD"].includes(request.method) &&
      !(request.method === "POST" && request.headers.has("next-action") &&
        request.headers.get("origin") === STAGING_ORIGIN)) return false;
  const token = claim ? request.nextUrl.searchParams.get("token") : request.cookies.get(ONBOARDING_CLAIM_COOKIE)?.value;
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
  const invite = await db.dealerOnboardingInvite.findUnique({
    where: { tokenHash: hashOnboardingToken(token) },
    select: { recipientEmailNorm: true, targetAuthUserId: true, status: true, expiresAt: true,
      user: { select: { disabledAt: true, deletedAt: true } } },
  });
  return Boolean(invite && !invite.user.disabledAt && !invite.user.deletedAt &&
    invite.expiresAt.getTime() > Date.now() &&
    ["SENT", "CLAIMING", "FINALIZING_AUTH"].includes(invite.status) &&
    isApprovedStagingTestEmail(invite.recipientEmailNorm) &&
    (claim || invite.targetAuthUserId === authId));
}
