import { beforeEach, expect, it, vi } from "vitest";
import { defaults } from "@/lib/dealers/billing/types";
import { dealerCheckoutQuote } from "@/lib/dealers/billing/checkout";
import { DatedCheckoutPending, startDatedCheckout } from "@/lib/dealers/billing/start-dated-checkout";
import { installRippleTestEnv } from "./ripple-test-env";
import { rippleInvitationOffers } from "@/lib/dealers/billing/ripple-offer-catalog";

const calls = vi.hoisted(() => ({ attempt:vi.fn(), enabled:vi.fn(), lock:vi.fn(), paid:vi.fn(), grant:vi.fn(), offer:vi.fn(), update:vi.fn(), claim:vi.fn() }));
vi.mock("@/lib/dealers/billing/ripple-links", async original => ({...await original<object>(), isLiveDealerOnboardingEnabled:calls.enabled}));
vi.mock("@/lib/dealers/billing/commands", () => ({lockDealer:calls.lock, checkPaid:calls.paid, endOfGrant:calls.grant, OfferError:Error}));
vi.mock("@/lib/db", () => ({db:{$transaction:(work: (tx:object)=>unknown) => work({paymentWebhookInbox:{findFirst:vi.fn()},paymentCheckoutAttempt:{create:calls.attempt},dealerBillingOffer:{findFirst:calls.offer,update:calls.update},dealerOnboardingInvite:{count:calls.claim}})}}));
const end = new Date("2027-01-01T23:59:00Z");
const terms = defaults.templates[0];
const offer = {contact:"billing+dealer@example.com",id:"o",mode:"grant",status:"INVITED",claimId:"claim",terms,fixedEnd:end,expiresAt:end,rippleLinkCode:"97D6EF3CCC5A4BD6"};
const quote = dealerCheckoutQuote(terms,"grant",end,new Date("2026-12-03")).confirmation;
const launch = (confirmation=quote) => startDatedCheckout("d","u","o",confirmation);
beforeEach(() => {
  vi.resetAllMocks();vi.useFakeTimers();vi.setSystemTime(new Date("2026-12-03"));installRippleTestEnv();
  calls.enabled.mockReturnValue(true); calls.lock.mockResolvedValue({userId:"u",slug:"bvs-vehicles",name:"BVS & Partners"});calls.grant.mockResolvedValue(end);
  calls.offer.mockResolvedValue(offer);calls.claim.mockResolvedValue(1);
});
it("persists the signed offer reference before the first handoff and blocks repeat launches even before receipt delivery", async () => {
  vi.stubEnv("RIPPLE_SKIP_DETAILS_ENABLED", "1");
  const result = await launch();
  expect(new URL(result!.url).searchParams.get("name")).toBe("BVS & Partners");
  expect(new URL(result!.url).searchParams.get("email")).toBe(offer.contact);

  expect(new URL(result!.url).searchParams.get("reference")).toBe(result!.reference);
  expect(result!.reference).toContain(":dealer_onboarding:o:");
  const data = calls.update.mock.calls[0][0].data;
  calls.offer.mockResolvedValue({...offer,...data});
  expect(calls.attempt).toHaveBeenCalledWith({data:expect.objectContaining({
    merchantReference: result!.reference, amountPence:1, userId:"u", dealerId:"d",
  })});
  await expect(launch()).rejects.toBeInstanceOf(DatedCheckoutPending);
  vi.unstubAllEnvs();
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

it("launches each rolling package only for its stored terms, grant and confirmed £1 quote", async () => {
  const now = new Date("2026-12-03");
  vi.stubEnv("RIPPLE_SKIP_DETAILS_ENABLED", "1");
  for (const product of rippleInvitationOffers.filter(p => p.monthsFromSignup)) {
    calls.grant.mockResolvedValue(null);
    const current = { ...offer, mode: "signup", fixedEnd: null, terms: product.terms, rippleLinkCode: product.code };
    calls.offer.mockResolvedValue(current);
    const review = dealerCheckoutQuote(product.terms, "signup", null, now);
    expect(review.todayPence).toBe(100);
    const result = await launch(review.confirmation);
    expect(result?.code).toBe(product.code);
    const url = new URL(result!.url);
    expect(url.pathname).toMatch(new RegExp("/pay/" + product.code + "$"));
    expect(url.searchParams.get("name")).toBe("BVS & Partners");
    expect(url.searchParams.get("email")).toBe(offer.contact);
    expect(url.searchParams.get("reference")).toBe(result?.reference);
    calls.offer.mockResolvedValueOnce({ ...current, terms: { ...product.terms, freeMonths: 0 } });
    await expect(launch(review.confirmation)).rejects.toThrow();
    calls.grant.mockResolvedValueOnce(new Date("2028-12-09"));
    await expect(launch(review.confirmation)).rejects.toThrow(/free access has changed/i);
    calls.offer.mockResolvedValueOnce({ ...current, mode: "fixed" });
    await expect(launch(review.confirmation)).rejects.toThrow();
  }
  vi.unstubAllEnvs();
});
