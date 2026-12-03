import { describe, expect, it } from "vitest";
import { getOnboardingRippleLink, isLiveDealerOnboardingEnabled, resolveOnboardingRippleLink } from "@/lib/dealers/billing/ripple-links";
import { defaults } from "@/lib/dealers/billing/types";
import { PRODUCTION_PROJECT_REF as ref } from "@/scripts/wipe-preview-marketplace/target";

const target = { NODE_ENV:"production", VERCEL_ENV:"production", NEXT_PUBLIC_APP_URL:"https://itrader.im",
  NEXT_PUBLIC_SUPABASE_URL:"https://" + ref + ".supabase.co", POSTGRES_URL:"postgres://postgres@" + "db." + ref + ".supabase.co/postgres",
  RIPPLE_LIVE_CHECKOUT_ENABLED:"1", RIPPLE_DEALER_ONBOARDING_ENABLED:"1" };
const terms = defaults.templates[0];
describe("Dated dealer checkout configuration", () => {
  it("requires a verified production target and both switches", () => {
    expect(isLiveDealerOnboardingEnabled(target)).toBe(true);
    for (const override of [{VERCEL_ENV:"preview"}, {ITRADER_DEPLOYMENT_ROLE:"staging"}, {DATABASE_URL:"postgres://localhost/postgres"},
      {NEXT_PUBLIC_APP_URL:"https://itrader.dev"}, {POSTGRES_URL:""}, {RIPPLE_DEALER_ONBOARDING_ENABLED:"0"}, {RIPPLE_LIVE_CHECKOUT_ENABLED:"0"}])
      expect(isLiveDealerOnboardingEnabled({...target,...override})).toBe(false);
  });
  it("restricts a production pilot to the configured dealer", () => {
    const env = {...target, RIPPLE_DEALER_ONBOARDING_ENABLED:"0", RIPPLE_DEALER_ONBOARDING_PILOT_ID:"dealer-one"};
    expect(isLiveDealerOnboardingEnabled(env, "dealer-one")).toBe(true);
    expect(isLiveDealerOnboardingEnabled(env, "another")).toBe(false);
    expect(isLiveDealerOnboardingEnabled(env)).toBe(false);
    expect(isLiveDealerOnboardingEnabled({...env, VERCEL_ENV:"preview"}, "dealer-one")).toBe(false);
  });
  it("selects separate January links for each Van Mossel profile and honours the March date", () => {
    const select = (dealerSlug:string, day:string) => resolveOnboardingRippleLink({dealerSlug,terms,firstDue:new Date(day)})?.code;
    const codes = ["van-mossel-jacksons","van-mossel-motor-mall","isle-of-man-motorcycles"].map(slug => select(slug,"2027-01-02"));
    expect(new Set(codes).size).toBe(3);
    expect(codes.every(code => getOnboardingRippleLink(code)?.firstDay === "2027-01-02")).toBe(true);
    expect(getOnboardingRippleLink(select("any","2027-03-03"))?.firstDay).toBe("2027-03-03");
    expect(select("any","2027-03-04")).toBeUndefined();
    for (const invalid of [{monthlyPence:2499},{freeMonths:1},{introMonths:6}]) expect(resolveOnboardingRippleLink({
      dealerSlug:"any",terms:{...terms,...invalid},firstDue:new Date("2027-01-02")})).toBeNull();
  });
});
