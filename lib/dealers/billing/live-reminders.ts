import { noticeStart } from "./notice-schedule";
import { lastDelivery } from "./invitation-delivery";
import { onboardingRecipient } from "./contact";
import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { dealerBillingEmail } from "@/lib/email/dealer-billing";
import { event, lockDealer, OfferError } from "./commands";
import { billingEmailUrl, deliverBillingEmail } from "./delivery";
import { reminderFor } from "./reminders";
import { history, loadSettings, offerView } from "./repository";
import {
  isLiveDealerOnboardingEnabled,
  resolveOnboardingRippleLink,
} from "./ripple-links";
import { firstChargeDate } from "./schedule";
import type { BillingSettings } from "./types";

export async function sendLiveBillingReminder(
  dealerId: string,
  id: string,
  settings: BillingSettings,
) {
  if (!isLiveDealerOnboardingEnabled(process.env, dealerId)) return false;
  return db.$transaction(
    async (tx) => {
      const dealer = await lockDealer(tx, dealerId);
      await tx.$queryRaw`SELECT id FROM "DealerBillingOffer" WHERE id = ${id} AND "dealerId" = ${dealerId} FOR UPDATE`;
      const offer = await tx.dealerBillingOffer.findFirst({
        where: { id, dealerId, rippleLinkCode: { not: null } },
      });
      if (
        !offer ||
        !offer.rippleLinkCode ||
        (offer.status !== "INVITED" && offer.status !== "ARRANGED")
      )
        return false;
      const now = new Date();
      const waiting = offer.status === "INVITED";
      const delivery = lastDelivery(offer.history);
      if (waiting && (offer.rippleCheckoutStartedAt || offer.rippleSignupId || offer.rippleMerchantReference ||
          (delivery && !["accepted","delivered"].includes(delivery.state))))
        return false;
      if (waiting && offer.claimId && offer.dealerId !== dealerId) return false;
      if (!waiting && (!offer.rippleSignupId || offer.rippleLastEventType==="subscription.paused")) return false;
      const view = offerView(offer);
      if (
        view.mode !== "signup" && (!offer.fixedEnd || (waiting && offer.fixedEnd <= now))
      )
        return false;
      const firstDue = waiting
        ? firstChargeDate(view.terms, view.mode, offer.fixedEnd, now)
        : offer.firstDue;
      if (!waiting && offer.nextDue && +offer.nextDue!==+(offer.firstDue??0)) return false;
      if (
        !firstDue ||
        resolveOnboardingRippleLink({
          dealerSlug: dealer.slug,
          terms: view.terms,
          firstDue,
          mode: view.mode,
        })?.code !== offer.rippleLinkCode
      )
        return false;
      const claim =
        waiting && offer.claimId
          ? await tx.dealerOnboardingInvite.findUniqueOrThrow({
              where: { id: offer.claimId },
              select: { recipientEmailNorm: true, status: true, dealerId:true, revokedAt:true },
            })
          : null;
      if (
        claim &&
        !["SENT", "EXPIRED", "COMPLETED"].includes(
          claim.status,
        )
      )
        return false;
      const recipient = onboardingRecipient(dealer.user.email, offer, claim?.recipientEmailNorm);
      if (!recipient || (claim && (claim.revokedAt || (claim.dealerId && claim.dealerId!==dealerId) || recipient.toLowerCase() !== claim.recipientEmailNorm))) return false;
      const notice = reminderFor(offer, settings, now, true, recipient);
      if (!notice) return false;
      const href = !waiting
        ? billingEmailUrl("/dealer/subscription")
        : !claim || claim.status === "COMPLETED"
          ? billingEmailUrl("/dealer/billing-offer")
          : undefined;
      const mail = dealerBillingEmail(
        { ...offer, dealerName: dealer.name },
        waiting ? "signupReminder" : "firstPayment",
        now,
        href,
      );
      // The dealer lock serialises admin, cron and withdrawal. The provider key covers
      // retries when Resend accepted the message but the transaction did not commit.
      const key = createHash("sha256")
        .update(JSON.stringify([id, notice, recipient]))
        .digest("hex");
      await deliverBillingEmail(recipient, mail, "dealer-reminder-" + key, dealerId);
      await tx.dealerBillingOffer.update({
        where: { id },
        data: { history: [...history(offer.history), event(notice, now)] },
      });
      return true;
    },
    { timeout: 15000 },
  );
}

export async function processLiveBillingReminders() {
  let additional={sent:0,failed:0};
  if (!isLiveDealerOnboardingEnabled()) return { sent: 0, failed: 0 };
  const {processMembershipNotices,onboardingNoticesEnabled}=await import("./membership-notices");
  if (process.env.DEALER_MEMBERSHIP_MAIL === "1" || onboardingNoticesEnabled())
    additional=await processMembershipNotices();
  const signupStart=noticeStart("signup");
  const scheduledSignup=signupStart!==null && signupStart<=Date.now();
  const settings = await loadSettings();
  const now = new Date();
  const due = (days: number) => ({
    gte: now,
    lte: new Date(now.getTime() + days * 86400000),
  });
  const candidates = await db.dealerBillingOffer.findMany({
    where: {
      dealer: {
        isAdminPreview: false,
        user: { role: "DEALER", disabledAt: null, deletedAt: null },
      },
      rippleLinkCode: { not: null },
      OR: [
        ...(!scheduledSignup && settings.signupEmails
          ? [
              {
                status: "INVITED" as const,
                rippleCheckoutStartedAt: null,
                rippleSignupId: null,
                expiresAt: due(settings.signupReminderDays),
              },
            ]
          : []),
        ...(settings.paymentEmails
          ? [
              {
                status: "ARRANGED" as const,
                rippleSignupId: { not: null },
                firstDue: due(settings.paymentReminderDays),
              },
            ]
          : []),
      ],
    },
    select: { id: true, dealerId: true },
  });
  let sent = 0,
    failed = 0;
  for (const offer of candidates) {
    try {
      if (await sendLiveBillingReminder(offer.dealerId, offer.id, settings))
        sent++;
    } catch (error) {
      if (!(error instanceof OfferError)) failed++;
    }
  }
  return {sent:sent+additional.sent,failed:failed+additional.failed};
}
