import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { getResendClient } from "@/lib/email/client";
import { dealerBillingEmail } from "@/lib/email/dealer-billing";
import { MailRejected } from "@/lib/email/send-strict";
import { prepareVerificationLink } from "../onboarding/reverify";
import { checkPaid, lockDealer, OfferError } from "./commands";
import { onboardingRecipient } from "./contact";
import { billingEmailUrl, deliverBillingEmail } from "./delivery";
import { deliveryEvent, lastDelivery, providerState } from "./invitation-delivery";
import { history, offerView } from "./repository";
import { isLiveDealerOnboardingEnabled, resolveOnboardingRippleLink } from "./ripple-links";
import { firstChargeDate } from "./schedule";

const stale = "The invitation changed. Refresh and review the current offer.";

// The offer history is the durable queue. Only an explicit admin action starts
// delivery. No raw claim link is persisted or recovered by a scheduled job.
export async function queueResend(dealerId: string, offerId: string, expected: string) {
  return db.$transaction(async (tx) => {
    await lockDealer(tx, dealerId);
    const offer = await tx.dealerBillingOffer.findFirst({
      where: { dealerId },
      orderBy: { createdAt: "desc" },
    });
    if (
      !offer ||
      offer.id !== offerId ||
      offer.updatedAt.toISOString() !== expected ||
      offer.status !== "INVITED" ||
      !offer.rippleLinkCode ||
      !isLiveDealerOnboardingEnabled(process.env, dealerId) ||
      offer.rippleCheckoutStartedAt ||
      offer.rippleSignupId ||
      offer.rippleMerchantReference
    )
      throw new OfferError(stale);
    const now = new Date();
    if (offer.mode !== "signup" && (!offer.fixedEnd || offer.fixedEnd <= now))
      throw new OfferError("Review current plans before reissuing this offer.");
    if (lastDelivery(offer.history)?.state === "queued" && +now - +offer.updatedAt < 60000)
      throw new OfferError("Delivery is still queued. Refresh in a minute.");
    const jobId = randomUUID();
    await tx.dealerBillingOffer.update({
      where: { id: offerId },
      data: {
        history: [...history(offer.history), deliveryEvent(jobId, "queued")],
      },
    });
    return { dealerId, offerId, jobId };
  });
}

export async function dispatchInvitation(job: {
  dealerId: string;
  offerId: string;
  jobId: string;
  claimPath?: string;
}) {
  const { dealerId, offerId, jobId } = job;
  if (!isLiveDealerOnboardingEnabled(process.env, dealerId)) throw new OfferError(stale);
  return db.$transaction(
    async (tx) => {
      const dealer = await lockDealer(tx, dealerId);
      const offer = await tx.dealerBillingOffer.findFirst({
        where: { dealerId },
        orderBy: { createdAt: "desc" },
      });
      if (!offer || offer.id !== offerId) throw new OfferError(stale);
      const queued = lastDelivery(offer.history);
      if (queued?.id !== jobId || queued.state !== "queued") throw new OfferError(stale);
      const log = history(offer.history);
      const save = async (entry: ReturnType<typeof deliveryEvent>) => {
        await tx.dealerBillingOffer.update({ where: { id: offerId }, data: { history: [...log, entry] } });
      };
      const now = new Date();
      try {
        if (
          offer.status !== "INVITED" ||
          !offer.rippleLinkCode ||
          offer.rippleCheckoutStartedAt ||
          offer.rippleSignupId ||
          offer.rippleMerchantReference
        )
          throw new OfferError(stale);
        await checkPaid(tx, dealerId, now);
        const { terms, mode } = offerView(offer);
        if (mode !== "signup" && (!offer.fixedEnd || offer.fixedEnd <= now))
          throw new OfferError("Review current plans before reissuing this offer.");
        const firstDue = firstChargeDate(terms, mode, offer.fixedEnd, now);
        if (
          resolveOnboardingRippleLink({ dealerSlug: dealer.slug, terms, mode, firstDue })?.code !==
          offer.rippleLinkCode
        )
          throw new OfferError("Check the registered billing terms before resending.");
        const claim = offer.claimId
          ? await tx.dealerOnboardingInvite.findUnique({ where: { id: offer.claimId } })
          : null;
        const recipient = onboardingRecipient(dealer.user.email, offer, claim?.recipientEmailNorm);
        if (
          !recipient ||
          (offer.claimId && !claim) ||
          (claim &&
            (claim.dealerId !== dealerId ||
              claim.userId !== dealer.userId ||
              claim.targetAuthUserId !== dealer.user.authUserId ||
              claim.revokedAt ||
              !["SENT", "EXPIRED", "COMPLETED"].includes(claim.status) ||
              claim.recipientEmailNorm !== recipient))
        )
          throw new OfferError("Check the invitation and account owner before resending.");
        let href = billingEmailUrl("/dealer/billing-offer");
        if (claim && claim.status !== "COMPLETED") {
          // Same-recipient retries never rotate the working link on provider failure.
          href = job.claimPath
            ? billingEmailUrl(job.claimPath)
            : (await prepareVerificationLink(claim, claim.tokenHash, tx)).href;
        }
        const mail = dealerBillingEmail({ ...offer, dealerName: dealer.name }, "invitation", now, href);
        const receipt = await deliverBillingEmail(recipient, mail, "dealer-invitation-" + jobId, dealerId);
        if (!receipt?.id) throw new Error("Missing receipt");
        await save(deliveryEvent(jobId, "accepted", receipt.id));
        return {};
      } catch (error) {
        const rejected = error instanceof MailRejected || error instanceof OfferError;
        await save(deliveryEvent(jobId, rejected ? "failed" : "unknown"));
        return {
          error:
            error instanceof OfferError
              ? error.publicMessage
              : rejected
                ? "Email delivery failed. Check the recipient before retrying."
                : "Delivery is unconfirmed. Check the inbox before retrying.",
        };
      }
    },
    { timeout: 20000 },
  );
}

export async function checkInvitationDelivery(dealerId: string, offerId: string) {
  if (!isLiveDealerOnboardingEnabled(process.env, dealerId)) throw new OfferError(stale);
  const offer = await db.dealerBillingOffer.findFirstOrThrow({
    where: { id: offerId, dealerId, status: "INVITED" },
  });
  const last = lastDelivery(offer.history);
  if (!last?.providerId || !offer.rippleLinkCode) throw new OfferError(stale);
  const receipt = await getResendClient()?.emails.get(last.providerId);
  if (!receipt?.data || receipt.data.id !== last.providerId)
    throw new OfferError("Could not confirm delivery with the email provider.");
  const state = providerState(receipt.data.last_event);
  if (last.state === state) return;
  const saved = await db.dealerBillingOffer.updateMany({
    where: { id: offer.id, updatedAt: offer.updatedAt, status: "INVITED" },
    data: { history: [...history(offer.history), deliveryEvent(last.id, state, last.providerId)] },
  });
  if (!saved.count) throw new OfferError(stale);
}
