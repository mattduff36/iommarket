import { isProductionDealerBillingTarget, getOnboardingRippleLink } from "@/lib/dealers/billing/ripple-links";
import { history } from "@/lib/dealers/billing/repository";
import { applyDatedRippleSetup } from "./dated-onboarding-webhook";
import { eventFromMinimizedPayload, type RippleMinimizedPayload } from "./ripple-contract";
import { getRippleClientId } from "./ripple-config";
import { uniqueObservedAttempt } from "./observed-attempt";
import { runPaymentSerializable } from "./transaction";

type Checkout = { offerId: string; email: string; paymentJobRef: string } & (
  | { source: "hosted return" | "scheduled recovery"; attemptId: string; userId: string; dealerId: string; merchantReference: string; productCode: string }
  | { source: "operator replay"; receiptId: string; adminId?: string }
);

/** Call only after verifying the signed return session, or independently observing the payer's return. */
export async function reconcileDatedSetup(input: Checkout, rehearsal = false) {
  if (!isProductionDealerBillingTarget() || !/^\d{10,30}$/.test(input.paymentJobRef)) return "review";
  return runPaymentSerializable<"review" | "waiting" | "confirmed">(async tx => {
    await tx.$queryRaw`SELECT id FROM "PaymentWebhookInbox" WHERE "paymentReference" = ${input.paymentJobRef} FOR UPDATE`;
    const receipts = await tx.paymentWebhookInbox.findMany({ where: { paymentReference: input.paymentJobRef }, take: 2 });
    if (!receipts.length) return "waiting";
    if (receipts.length !== 1) return "review";
    const row = receipts[0];
    if (input.source === "operator replay" && input.receiptId !== row.id) return "review";
    if (["PENDING", "PROCESSING"].includes(row.status)) return "waiting";
    await tx.$queryRaw`SELECT id FROM "DealerBillingOffer" WHERE id = ${input.offerId} FOR UPDATE`;
    const offer = await tx.dealerBillingOffer.findUnique({ where: { id: input.offerId }, include: { dealer: { select: { userId: true } } } });
    const email = input.email.trim().toLowerCase();
    if (!offer || !email || offer.contact.trim().toLowerCase() !== email || row.customerEmailNorm !== email ||
        !offer.rippleMerchantReference || !offer.rippleCheckoutStartedAt) return "review";
    if (input.source !== "operator replay" && (offer.dealer.userId !== input.userId || offer.dealerId !== input.dealerId ||
        offer.rippleMerchantReference !== input.merchantReference || offer.rippleLinkCode !== input.productCode)) return "review";
    const event = eventFromMinimizedPayload({ minimized: row.minimizedPayload as unknown as RippleMinimizedPayload, customerEmailNorm: email });
    const link = getOnboardingRippleLink(event.linkCode);
    if (!link || row.linkCode !== link.code || offer.rippleLinkCode !== link.code ||
        row.eventType !== "payment.received" || event.type !== "payment.received" ||
        !event.signupId || event.signupId.length > 255 || event.providerPaymentId !== input.paymentJobRef ||
        event.clientId !== getRippleClientId() || row.clientId !== event.clientId ||
        row.amountPence !== link.setupPence || event.amount !== link.setupPence || row.currency !== "gbp" || event.currency !== "gbp" ||
        row.recurring !== true || event.recurring !== true || +row.eventTimestamp !== Number(event.eventTimestamp) ||
        row.merchantReference !== event.providerReference || (event.providerReference && event.providerReference !== offer.rippleMerchantReference))
      return "review";
    if (row.status === "PROCESSED") return offer.rippleSignupId === event.signupId ? "confirmed" : "review";
    if (row.status !== "FAILED" || event.providerReference || offer.status !== "INVITED" || offer.rippleSignupId) return "review";
    if (input.source !== "operator replay") {
      const attempt = await uniqueObservedAttempt(tx, input.paymentJobRef);
      if (!attempt || attempt.id !== input.attemptId || attempt.kind !== "DEALER_SUBSCRIPTION" ||
          attempt.dealerId !== offer.dealerId || attempt.userId !== offer.dealer.userId ||
          attempt.user.email.trim().toLowerCase() !== email || attempt.merchantReference !== offer.rippleMerchantReference ||
          attempt.productCode !== link.code || attempt.amountPence !== link.setupPence || attempt.tier !== link.tier ||
          +attempt.createdAt !== +offer.rippleCheckoutStartedAt || row.eventTimestamp > attempt.expiresAt ||
          +row.eventTimestamp > Date.now() + 5000) return "review";
    }
    // Ripple can timestamp a payment to seconds while the database keeps checkout milliseconds.
    const afterSecond = new Date(Math.floor(+row.eventTimestamp / 1000) * 1000 + 1000);
    const candidates = await tx.dealerBillingOffer.count({ where: { status: "INVITED", rippleLinkCode: link.code,
      contact: { equals: email, mode: "insensitive" }, rippleCheckoutStartedAt: { lt: afterSecond }, expiresAt: { gt: row.eventTimestamp } } });
    if (candidates !== 1) return "review";
    await applyDatedRippleSetup(tx, offer, event, link);
    const updated = await tx.dealerBillingOffer.findUniqueOrThrow({ where: { id: offer.id } });
    const now = new Date();
    await tx.dealerBillingOffer.update({ where: { id: offer.id }, data: { history: [
      ...history(updated.history), { at: now.toISOString(), message: "Matched verified Ripple receipt " + row.id + " by CashFlow payment reference and payer email (" + input.source + ")." },
    ] } });
    await tx.paymentWebhookInbox.update({ where: { id: row.id }, data: {
      status: "PROCESSED", attemptCount: { increment: 1 }, processedAt: now, lastErrorCode: null,
    } });
    if (input.source === "operator replay" && input.adminId) {
      await tx.adminAuditLog.create({ data: { adminId: input.adminId, action: "RECONCILE_DEALER_SETUP",
        entityType: "DealerBillingOffer", entityId: offer.id, details: { receiptId: row.id, portalVerified: true } } });
    }
    if (rehearsal) throw new Error("REPLAY_REHEARSED");
    return "confirmed";
  }, 3, 20000);
}
