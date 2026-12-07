import { isStagingOnlyFeatureEnabled } from "@/lib/deployment/environment";
import { PRODUCTION_PROJECT_REF } from "@/scripts/wipe-preview-marketplace/target";
import type { OfferTerms } from "./types";

import { bccFixedOffer } from "./fixed-onboarding-terms";

const products = [
  { code: "97D6EF3CCC5A4BD6", firstDay: "2027-01-02", dealerSlug: null },
  { code: "C0B42DA1FA3D4125", firstDay: "2027-01-02", dealerSlug: "van-mossel-motor-mall" },
  { code: "840EE73EA403437F", firstDay: "2027-01-02", dealerSlug: "isle-of-man-motorcycles" },
  { code: "F29B7525A9874FD9", firstDay: "2027-03-03", dealerSlug: null },
  { code: "F20257BD4EF04EF0", firstDay: bccFixedOffer.firstDay, dealerSlug: bccFixedOffer.dealerSlug },
].map(product => ({
  ...product,
  url: "https://portal.startyourripple.co.uk/card/codelabplatfdcf3a8/pay/" + product.code,
}));

export function isProductionDealerBillingTarget(env: Record<string, string | undefined> = process.env) {
  if (env.NODE_ENV !== "production" || env.VERCEL_ENV !== "production" ||
      (env.ITRADER_DEPLOYMENT_ROLE && env.ITRADER_DEPLOYMENT_ROLE !== "production") ||
      env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") !== "https://itrader.im" ||
      env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "") !== "https://" + PRODUCTION_PROJECT_REF + ".supabase.co") return false;
  const connections = [env.POSTGRES_URL, env.POSTGRES_URL_NON_POOLING, env.DATABASE_URL].filter(Boolean);
  return connections.length > 0 && connections.every(value => {
    try {
      const url = new URL(value!);
      return ["postgres:", "postgresql:"].includes(url.protocol) && url.pathname === "/postgres" &&
        (url.hostname === "db." + PRODUCTION_PROJECT_REF + ".supabase.co" ||
          (url.hostname.endsWith(".pooler.supabase.com") && decodeURIComponent(url.username) === "postgres." + PRODUCTION_PROJECT_REF));
    } catch { return false; }
  });
}

export function isLiveDealerOnboardingEnabled(env: Record<string, string | undefined> = process.env, dealerId?: string) {
  return isProductionDealerBillingTarget(env) && env.RIPPLE_LIVE_CHECKOUT_ENABLED === "1" && (env.RIPPLE_DEALER_ONBOARDING_ENABLED === "1" ||
    Boolean(dealerId && env.RIPPLE_DEALER_ONBOARDING_PILOT_ID === dealerId));
}

export function dealerBillingAvailable(dealerId?: string) {
  return isStagingOnlyFeatureEnabled() || isLiveDealerOnboardingEnabled(process.env, dealerId);
}

export function getOnboardingRippleLink(code: string | null | undefined) {
  return products.find(product => product.code === code?.toUpperCase()) ?? null;
}

export function resolveOnboardingRippleLink({dealerSlug, terms, firstDue}: {dealerSlug: string; terms: OfferTerms; firstDue: Date}) {
  if (terms.tier !== "PRO" || terms.monthlyPence !== 4999 || terms.introMonths || terms.freeMonths || !Number.isFinite(firstDue.getTime())) return null;
  const day = new Intl.DateTimeFormat("en-CA", {timeZone: "Europe/Isle_of_Man", year:"numeric", month:"2-digit", day:"2-digit"}).format(firstDue);
  const candidates = products.filter(product => product.firstDay === day);
  return candidates.find(product => product.dealerSlug === dealerSlug) ?? candidates.find(product => !product.dealerSlug) ?? null;
}
export const onboardingRippleFirstDays = [...new Set(products.filter(product => !product.dealerSlug).map(product => product.firstDay))];
