import { rippleDayStart } from "@/lib/payments/dated-onboarding-calendar";
import { RIPPLE_CANONICAL_PRODUCTS } from "@/lib/payments/ripple-config";
import { bccFixedOffer, bccSignupOpen } from "./fixed-onboarding-terms";
import { localBillingDay } from "./schedule";
import type { OfferTerms } from "./types";

export const datedRipplePackages = [
  { code: "97D6EF3CCC5A4BD6", firstDay: "2027-01-02", dealerSlug: null, dealerName: null },
  { code: "C0B42DA1FA3D4125", firstDay: "2027-01-02", dealerSlug: "van-mossel-motor-mall", dealerName: "Van Mossel Motor Mall" },
  { code: "840EE73EA403437F", firstDay: "2027-01-02", dealerSlug: "isle-of-man-motorcycles", dealerName: "Isle of Man Motorcycles" },
  { code: "F29B7525A9874FD9", firstDay: "2027-03-03", dealerSlug: null, dealerName: null },
  { code: "F20257BD4EF04EF0", firstDay: bccFixedOffer.firstDay, dealerSlug: bccFixedOffer.dealerSlug, dealerName: "BCC Cars" },
];

interface RippleOffer {
  code: string;
  name: string;
  terms: OfferTerms;
  firstDay: string | null;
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

const pro = packageTerms(RIPPLE_CANONICAL_PRODUCTS.pro);
export const rippleInvitationOffers: RippleOffer[] = [
  ...datedRipplePackages.map(product => {
    const day = localBillingDay(rippleDayStart(product.firstDay));
    return {
      ...product,
      name: `Dealer Pro subscription – from ${day}${product.dealerName ? " · " + product.dealerName : ""}`,
      terms: { ...pro, id: product.code, name: "Dealer Pro subscription – from " + day },
    };
  }),
  ...[RIPPLE_CANONICAL_PRODUCTS.starter, RIPPLE_CANONICAL_PRODUCTS.pro].map(product => {
    const terms = packageTerms(product);
    return { code: product.code, name: terms.name + " · monthly from signup", terms,
      firstDay: null, dealerSlug: null, dealerName: null };
  }),
];

export function offerAvailability(offer: RippleOffer, dealerSlug: string | undefined, grantEnd: Date | null | undefined, agreed: boolean, now: Date): string | null {
  if (!offer.firstDay) return "Available through the dealer subscription checkout. Invitations use a dated payment link.";
  if (offer.dealerSlug && offer.dealerSlug !== dealerSlug) return "Reserved for " + offer.dealerName + ".";
  if (agreed && offer.dealerSlug !== bccFixedOffer.dealerSlug) return "Choose the payment link agreed for BCC Cars.";
  if (offer.dealerSlug === bccFixedOffer.dealerSlug && !bccSignupOpen(now)) return "The signup window for this offer is closed.";
  if (!offer.dealerSlug) {
    const reserved = datedRipplePackages.find(p => p.dealerSlug === dealerSlug && p.firstDay === offer.firstDay);
    if (reserved) return "Use the dedicated payment link for " + reserved.dealerName + " on this date.";
  }
  const first = rippleDayStart(offer.firstDay);
  if (first <= now) return "The first payment date has passed.";
  if (grantEnd && first < grantEnd) return "The first payment falls before this dealer’s free grant ends.";
  return null;
}
