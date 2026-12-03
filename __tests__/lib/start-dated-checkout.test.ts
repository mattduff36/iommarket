import { beforeEach, expect, it, vi } from "vitest";
import { defaults } from "@/lib/dealers/billing/types";
import { dealerCheckoutQuote } from "@/lib/dealers/billing/checkout";
import { DatedCheckoutPending, startDatedCheckout } from "@/lib/dealers/billing/start-dated-checkout";
import { installRippleTestEnv } from "./ripple-test-env";

const calls = vi.hoisted(() => ({ enabled:vi.fn(), lock:vi.fn(), paid:vi.fn(), grant:vi.fn(), offer:vi.fn(), update:vi.fn(), claim:vi.fn() }));
vi.mock("@/lib/dealers/billing/ripple-links", async original => ({...await original<object>(), isLiveDealerOnboardingEnabled:calls.enabled}));
vi.mock("@/lib/dealers/billing/commands", () => ({lockDealer:calls.lock, checkPaid:calls.paid, endOfGrant:calls.grant, OfferError:Error}));
vi.mock("@/lib/db", () => ({db:{$transaction:(work: (tx:object)=>unknown) => work({dealerBillingOffer:{findFirst:calls.offer,update:calls.update},dealerOnboardingInvite:{count:calls.claim}})}}));
const end = new Date("2027-01-01T23:59:00Z");
const terms = defaults.templates[0];
const offer = {id:"o",mode:"grant",status:"INVITED",claimId:"claim",terms,fixedEnd:end,expiresAt:end,rippleLinkCode:"97D6EF3CCC5A4BD6"};
const quote = dealerCheckoutQuote(terms,"grant",end,new Date("2026-12-03")).confirmation;
const launch = (confirmation=quote) => startDatedCheckout("d","u","o",confirmation);
beforeEach(() => {
  vi.resetAllMocks();vi.useFakeTimers();vi.setSystemTime(new Date("2026-12-03"));installRippleTestEnv();
  calls.enabled.mockReturnValue(true); calls.lock.mockResolvedValue({userId:"u",slug:"bvs-vehicles"});calls.grant.mockResolvedValue(end);
  calls.offer.mockResolvedValue(offer);calls.claim.mockResolvedValue(1);
});
it("persists the signed offer reference before the first handoff and prevents a second launch", async () => {
  const result = await launch();
  expect(new URL(result!.url).searchParams.get("reference")).toBe(result!.reference);
  expect(result!.reference).toContain(":dealer_onboarding:o:");
  const data = calls.update.mock.calls[0][0].data;
  calls.offer.mockResolvedValue({...offer,...data});
  await expect(launch()).rejects.toBeInstanceOf(DatedCheckoutPending);
  expect(calls.update).toHaveBeenCalledTimes(1);
});
it("validates environment, dealer ownership, current claim, terms and grant before issuing a link", async () => {
  calls.enabled.mockReturnValueOnce(false); await expect(launch()).rejects.toThrow();
  calls.lock.mockResolvedValueOnce({userId:"other"}); await expect(launch()).rejects.toThrow();
  calls.claim.mockResolvedValueOnce(0); await expect(launch()).rejects.toThrow();
  await expect(launch("outdated schedule")).rejects.toThrow();
  calls.grant.mockResolvedValueOnce(new Date("2027-01-04")); await expect(launch()).rejects.toThrow();
  calls.offer.mockResolvedValueOnce({...offer,rippleLinkCode:"840EE73EA403437F"}); await expect(launch()).rejects.toThrow();
  expect(calls.update).not.toHaveBeenCalled();
});
