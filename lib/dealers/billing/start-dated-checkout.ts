import { addRippleCustomerDetails } from "@/lib/payments/ripple-customer-details";
import { db } from "@/lib/db";
import { createRippleReference, parseRippleReference } from "@/lib/payments/ripple-reference";
import { bccSignupOpen, isBccFixedOffer } from "./fixed-onboarding-terms";
import { dealerCheckoutQuote } from "./checkout";
import { checkPaid, endOfGrant, lockDealer, OfferError } from "./commands";
import { getOnboardingRippleLink, isLiveDealerOnboardingEnabled, resolveOnboardingRippleLink } from "./ripple-links";
import { history } from "./repository";
import { firstChargeDate } from "./schedule";
import { termsSchema } from "./types";

export class DatedCheckoutPending extends Error {}

export async function startDatedCheckout(dealerId: string, userId: string, offerId: string, confirmation: string) {
  if (!isLiveDealerOnboardingEnabled(process.env, dealerId)) throw new OfferError("Checkout is unavailable.");
  return db.$transaction(async tx => {
    const dealer = await lockDealer(tx, dealerId);
    const offer = await tx.dealerBillingOffer.findFirst({where:{dealerId}, orderBy:{createdAt:"desc"}});
    if (dealer.userId !== userId || !offer || offer.id !== offerId) throw new OfferError("Review your current invitation.");
    if (offer.rippleSignupId && ["ARRANGED", "ACTIVE"].includes(offer.status)) return null;
    if (offer.rippleSignupId || Boolean(offer.rippleCheckoutStartedAt) !== Boolean(offer.rippleMerchantReference))
      throw new DatedCheckoutPending();
    const now = new Date();
    if (isBccFixedOffer(dealer.slug, offer.fixedEnd) && !bccSignupOpen(now)) throw new OfferError("The signup deadline has passed.");
    const storedLink = getOnboardingRippleLink(offer.rippleLinkCode);
    if (offer.status !== "INVITED" || !storedLink)
      throw new OfferError("Ask iTrader to update your invitation.");
    const rolling = storedLink.monthsFromSignup > 0;
    if (rolling ? offer.mode !== "signup" || offer.fixedEnd !== null :
      !offer.fixedEnd || offer.fixedEnd <= now || (offer.mode !== "grant" && offer.mode !== "fixed"))
      throw new OfferError("Ask iTrader to update your invitation.");
    if (offer.claimId && !(await tx.dealerOnboardingInvite.count({where:{id:offer.claimId, userId, dealerId, status:"COMPLETED"}})))
      throw new OfferError("Finish setting up your dealer account first.");
    await checkPaid(tx, dealerId, now);
    const grant = await endOfGrant(tx, dealerId, now);
    const terms = termsSchema.parse(offer.terms);
    const mode = rolling ? "signup" : offer.mode === "grant" ? "grant" : "fixed";
    const firstDue = firstChargeDate(terms, mode, offer.fixedEnd, now);
    if ((mode === "grant" && grant?.getTime() !== offer.fixedEnd?.getTime()) ||
        (grant && grant > (offer.fixedEnd ?? firstDue)))
      throw new OfferError("Your free access has changed. Request an updated offer.");
    const quote = dealerCheckoutQuote(terms, mode, offer.fixedEnd, now);
    const link = resolveOnboardingRippleLink({dealerSlug:dealer.slug, terms, firstDue, mode});
    if (!link || offer.rippleLinkCode !== link.code || quote.confirmation !== confirmation)
      throw new OfferError("Review your current payment schedule before continuing.");
    // A copied Ripple link may still be payable after the browser session ends.
    if (offer.rippleCheckoutStartedAt) throw new DatedCheckoutPending();
    if (await tx.paymentWebhookInbox.findFirst({
      where: { linkCode: link.code, customerEmailNorm:offer.contact.trim().toLowerCase(),
        eventType:"payment.received", status:{in:["FAILED","PENDING","PROCESSING"]} }, select:{id:true},
    })) throw new DatedCheckoutPending();
    const reference = createRippleReference({purpose:"dealer_onboarding", targetId:offer.id, linkCode:link.code});
    const claims = parseRippleReference(reference, link.code);
    if (claims?.purpose !== "dealer_onboarding" || claims.targetId !== offer.id) throw new OfferError("Contact iTrader to review this checkout.");
    await tx.dealerBillingOffer.update({where:{id:offer.id}, data:{expiresAt:new Date(Math.max(+offer.expiresAt,+now + 30 * 60_000)), rippleMerchantReference:reference, rippleCheckoutStartedAt:now,
      history: [...history(offer.history), { at: now.toISOString(),
        message: "Ripple checkout started. Quoted first collection " + firstDue.toISOString() + ".",
      }]}});
    await tx.paymentCheckoutAttempt.create({ data: {
      kind: "DEALER_SUBSCRIPTION", dealerId, userId, merchantReference: reference,
      productCode: link.code, amountPence: link.setupPence, currency: "gbp", tier: link.tier,
      environment: "production", createdAt: now,
      expiresAt: new Date(+now + 30 * 60_000),
    } });
    const url = new URL(link.url);
    url.searchParams.set("reference", reference);
    addRippleCustomerDetails(url, { dealerName: dealer.name, accountName: null, email: offer.contact });
    return {url:url.href, reference, code:link.code};
  });
}
