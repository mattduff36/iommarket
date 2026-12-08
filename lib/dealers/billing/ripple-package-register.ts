import { bccFixedOffer } from "./fixed-onboarding-terms";
import { RIPPLE_CANONICAL_PRODUCTS } from "@/lib/payments/ripple-config";

type Tier = "STARTER" | "PRO";

function fixed(code: string, tier: Tier, firstDay: string, dealerSlug: string | null = null, dealerName: string | null = null) {
  return { code, firstDay, dealerSlug, dealerName, tier, monthlyPence: regularPence(tier), setupPence: 1, monthsFromSignup: 0 };
}

function regularPence(tier: Tier) {
  return RIPPLE_CANONICAL_PRODUCTS[tier === "STARTER" ? "starter" : "pro"].amountPence;
}

export const fixedRippleLinks = [
  fixed("97D6EF3CCC5A4BD6", "PRO", "2027-01-02"),
  fixed("C0B42DA1FA3D4125", "PRO", "2027-01-02", "van-mossel-motor-mall", "Van Mossel Motor Mall"),
  fixed("840EE73EA403437F", "PRO", "2027-01-02", "isle-of-man-motorcycles", "Isle of Man Motorcycles"),
  fixed("F29B7525A9874FD9", "PRO", "2027-03-03"),
  fixed("F20257BD4EF04EF0", "PRO", bccFixedOffer.firstDay, bccFixedOffer.dealerSlug, "BCC Cars"),
  fixed("F896AAFC17C3431D", "STARTER", "2027-01-02"),
  fixed("74BD864894044D03", "STARTER", "2027-03-03"),
];

// Only merchant-verified, active links belong in this register.
const delayedCodes: { code: string; tier: Tier; monthsFromSignup: number }[] = [
  { code: "BB930FFCDBF14D05", tier: "STARTER", monthsFromSignup: 1 },
  { code: "86A6066361944839", tier: "STARTER", monthsFromSignup: 2 },
  { code: "89B76DDE91424F74", tier: "STARTER", monthsFromSignup: 3 },
  { code: "430C26C2F20D40B0", tier: "STARTER", monthsFromSignup: 6 },
  { code: "BE3487CBA3C74EDF", tier: "STARTER", monthsFromSignup: 12 },
  { code: "59D530E89D1741AD", tier: "PRO", monthsFromSignup: 1 },
  { code: "23DB67085040454E", tier: "PRO", monthsFromSignup: 2 },
  { code: "A96783528F544947", tier: "PRO", monthsFromSignup: 3 },
  { code: "93FE7BBE8EB84B77", tier: "PRO", monthsFromSignup: 6 },
  { code: "C4073E1785C34A0C", tier: "PRO", monthsFromSignup: 12 },
];
export const rollingRippleLinks = delayedCodes.map(link => ({
  ...link, firstDay: null, dealerSlug: null, dealerName: null,
  monthlyPence: regularPence(link.tier), setupPence: 100,
}));

export function rollingPackage(code: string) {
  return rollingRippleLinks.find(link => link.code === code);
}
