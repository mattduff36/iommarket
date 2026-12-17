import { db } from "@/lib/db";
import { checkRateLimit, rateLimitActionError } from "@/lib/rate-limit";
import { z } from "zod";
import { billingEmailUrl, deliverBillingEmail } from "../billing/delivery";
import { isLiveDealerOnboardingEnabled } from "../billing/ripple-links";
import { createOnboardingToken, hashOnboardingToken, ONBOARDING_CLAIM_COOKIE_MAX_AGE_SECONDS } from "./tokens";

const binding = z.object({
  id: z.string(), current: z.string(), original: z.string(),
  recipient: z.string(), target: z.string(), dealerId: z.string(),
});
type Binding = z.infer<typeof binding>;
const originalKey = (hash: string) => "dealer.invitation." + hash;
const proofKey = (hash: string) => "dealer.reverify.v2." + hash;

// The original link can request another inbox check after an interrupted session.
// It must never become a recovery credential when the owner follows a proof.
export async function findVerification(hash: string, verification: boolean) {
  const key = verification ? proofKey(hash) : originalKey(hash);
  const row = await db.siteSetting.findUnique({ where: { key } });
  const parsed = binding.safeParse(row?.value);
  if (!parsed.success) return null;
  const link = parsed.data;
  const invite = await db.dealerOnboardingInvite.findUnique({
    where: { id: link.id }, include: { campaign: { select: { key: true } } },
  });
  if (!invite || invite.tokenHash !== link.current || invite.recipientEmailNorm !== link.recipient ||
      invite.targetAuthUserId !== link.target || invite.dealerId !== link.dealerId || invite.revokedAt) return null;
  return { invite, link };
}

export async function prepareVerificationLink(invite: {
  id: string; tokenHash: string; recipientEmailNorm: string; dealerId: string; targetAuthUserId: string;
}, original: string, store: Pick<typeof db, "siteSetting"> = db) {
  const token = "verify_" + createOnboardingToken();
  const key = proofKey(hashOnboardingToken(token));
  const value: Binding = {
    id: invite.id, original, current: invite.tokenHash, recipient: invite.recipientEmailNorm,
    target: invite.targetAuthUserId, dealerId: invite.dealerId,
  };
  const href = billingEmailUrl("/dealer/onboarding/claim?token=" + encodeURIComponent(token));
  await store.siteSetting.create({ data: { key, value } });
  return { key, href };
}

export async function requestVerification(invite: {
  id: string; tokenHash: string; recipientEmailNorm: string; dealerId: string; targetAuthUserId: string;
}, original: string) {
  if (!isLiveDealerOnboardingEnabled(process.env, invite.dealerId))
    return { error: "Your invitation remains open. Contact iTrader to verify the account owner email." };
  const limited = rateLimitActionError(await checkRateLimit("dealer-reverify:" + invite.id, {
    policy: "dealer-reverify", windowMs: 60_000, maxRequests: 1,
  }), "Check your inbox or wait a minute before requesting another link.");
  if (limited) return { error: limited };
  const {key, href} = await prepareVerificationLink(invite, original);
  await deliverBillingEmail(invite.recipientEmailNorm, {
    subject: "Verify your iTrader account email",
    text: "Use this link once to continue your dealer invitation. If you did not request this, ignore this email. " + href,
  }, key, invite.dealerId);
  return { verificationSent: true as const };
}

// No time limit on the email. Only the browser session created at redemption times out.
export async function redeemVerification(hash: string, link: Binding, now: Date) {
  const session = createOnboardingToken();
  const current = hashOnboardingToken(session);
  return db.$transaction(async tx => {
    const result = await tx.dealerOnboardingInvite.updateMany({
      where: {
        id: link.id, dealerId: link.dealerId, tokenHash: link.current, recipientEmailNorm: link.recipient,
        targetAuthUserId: link.target, revokedAt: null, status: { in: ["SENT", "EXPIRED", "CLAIMING"] },
        OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
      },
      data: {
        leaseToken: null, leaseExpiresAt: null, tokenHash: current, status: "SENT",
        expiresAt: new Date(+now + ONBOARDING_CLAIM_COOKIE_MAX_AGE_SECONDS * 1000),
      },
    });
    if (result.count !== 1) return null;
    await tx.siteSetting.delete({ where: { key: proofKey(hash) } });
    const key = originalKey(link.original);
    const value = { ...link, current };
    await tx.siteSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
    return session;
  });
}
