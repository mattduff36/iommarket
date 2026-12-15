import { rippleDayStart } from "@/lib/payments/dated-onboarding-calendar";
import { RIPPLE_CANONICAL_PRODUCTS } from "@/lib/payments/ripple-config";
import { bccFixedOffer, bccSignupOpen } from "./fixed-onboarding-terms";
import { firstChargeDate, localBillingDay } from "./schedule";
import type { OfferTerms } from "./types";
import { fixedRippleLinks, rollingRippleLinks } from "./ripple-package-register";

export const datedRipplePackages = fixedRippleLinks;

interface RippleOffer {
  code: string;
  name: string;
  terms: OfferTerms;
  firstDay: string | null;
  monthsFromSignup: number;
  dealerSlug: string | null;
  dealerName: string | null;
}

function packageTerms(product: typeof RIPPLE_CANONICAL_PRODUCTS.starter | typeof RIPPLE_CANONICAL_PRODUCTS.pro): OfferTerms {
  return {
    id: product.key, name: product.tier === "PRO" ? "Dealer Pro" : "Dealer Starter",
    tier: product.tier, monthlyPence: product.amountPence,
    freeMonths: 0, introMonths: 0, introPence: 0,
  };
}

export const rippleInvitationOffers: RippleOffer[] = [
  ...[...fixedRippleLinks, ...rollingRippleLinks].map(product => {
    const terms = packageTerms(RIPPLE_CANONICAL_PRODUCTS[product.tier === "PRO" ? "pro" : "starter"]);
    const interval = product.monthsFromSignup === 1 ? "1 month" : product.monthsFromSignup + " months";
    const when = product.firstDay ? "from " + localBillingDay(rippleDayStart(product.firstDay)) : "after " + interval;
    const name = terms.name + " subscription – " + when;
    return {
      ...product,
      name: name + (product.dealerName ? " · " + product.dealerName : ""),
      terms: { ...terms, id: product.code, name, freeMonths: product.monthsFromSignup },
    };
  }),
  ...[RIPPLE_CANONICAL_PRODUCTS.starter, RIPPLE_CANONICAL_PRODUCTS.pro].map(product => {
    const terms = packageTerms(product);
    return { code: product.code, name: terms.name + " · monthly from signup", terms,
      firstDay: null, monthsFromSignup: 0, dealerSlug: null, dealerName: null };
  }),
];

export function invitationSchedule(offer: RippleOffer, grant: Date | null, now: Date) {
  if (!offer.firstDay) return { mode: "signup" as const, fixedEnd: null };
  const first = rippleDayStart(offer.firstDay);
  if (grant && offer.dealerSlug !== bccFixedOffer.dealerSlug &&
      +firstChargeDate(offer.terms, "grant", grant, now) === +first)
    return { mode: "grant" as const, fixedEnd: grant };
  return { mode: "fixed" as const, fixedEnd: first };
}

export function offerAvailability(offer: RippleOffer, dealerSlug: string | undefined, grantEnd: Date | null | undefined, agreed: boolean, now: Date): string | null {
  if (!offer.firstDay && !offer.monthsFromSignup) return "Available through the dealer subscription checkout. Choose an onboarding offer for an invitation.";
  if (offer.dealerSlug && offer.dealerSlug !== dealerSlug) return "Reserved for " + offer.dealerName + ".";
  if (agreed && offer.dealerSlug !== bccFixedOffer.dealerSlug) return "Choose the payment link agreed for BCC Cars.";
  if (offer.dealerSlug === bccFixedOffer.dealerSlug && !bccSignupOpen(now)) return "The signup window for this offer is closed.";
  if (!offer.dealerSlug && offer.firstDay) {
    const reserved = datedRipplePackages.find(p => p.dealerSlug === dealerSlug && p.firstDay === offer.firstDay && p.tier === offer.terms.tier);
    if (reserved) return "Use the dedicated payment link for " + reserved.dealerName + " on this date.";
  }
  const first = offer.firstDay ? rippleDayStart(offer.firstDay) : firstChargeDate(offer.terms, "signup", null, now);
  if (first <= now) return "The first payment date has passed.";
  if (grantEnd && first < grantEnd) return "The first payment falls before this dealer’s free grant ends.";
  return null;
}
