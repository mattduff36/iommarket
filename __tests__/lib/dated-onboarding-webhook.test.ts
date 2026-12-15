import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRippleReference } from "@/lib/payments/ripple-reference";
import { eventFromMinimizedPayload, parseRippleWebhookEnvelope } from "@/lib/payments/ripple-contract";
import { handleDatedRippleEvent } from "@/lib/payments/dated-onboarding-webhook";
import { datedChargeEnd, rippleDayStart } from "@/lib/payments/dated-onboarding-calendar";
import { createRippleWebhookSignature, verifyRippleWebhookSignature } from "@/lib/payments/ripple-signature";
import { RIPPLE_TEST_WEBHOOK_SECRET, installRippleTestEnv, rippleEnvelope } from "./ripple-test-env";
import { fixedRippleLinks, rollingRippleLinks } from "@/lib/dealers/billing/ripple-package-register";
import { getDealerTierFromProviderPlanId } from "@/lib/payments/ripple-mapping";

const code = "97D6EF3CCC5A4BD6";
const { tx, verified, record } = vi.hoisted(() => ({
  verified: vi.fn(),
  record: vi.fn(),
  tx: {
    paymentWebhookInbox: {findFirst:vi.fn()}, paymentCheckoutAttempt:{findUnique:vi.fn(),updateMany:vi.fn()},
    $queryRaw: vi.fn(),
    dealerProfile: { update: vi.fn(), findUnique: vi.fn() },
    dealerBillingOffer: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      update: vi.fn(),
    },
    subscription: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    payment: { findUnique: vi.fn() },
    subscriptionCharge: { findUnique: vi.fn() },
    providerPaymentClaim: { findUnique: vi.fn(), create: vi.fn() },
  },
}));
vi.mock("@/lib/db", () => ({ db: tx }));
vi.mock("@/lib/payments/transaction", () => ({
  runPaymentSerializable: (work: (client: typeof tx) => unknown) => work(tx),
}));
vi.mock("@/lib/payments/webhook-subscriptions", () => ({
  lockProviderPayment: vi.fn(),
  recordCharge: record,
}));
vi.mock("@/lib/dealers/billing/ripple-links", async original => ({
  ...(await original<typeof import("@/lib/dealers/billing/ripple-links")>()),
  isProductionDealerBillingTarget: verified,
}));

let ref: string;
const started = new Date("2026-12-03T12:00:00Z");
const due = new Date("2027-01-02T00:00:00Z");
function offer() {
  return {
    id: "dealer-offer",
    dealerId: "dealer",
    terms: {
      id: "continuation",
      name: "Pro",
      tier: "PRO",
      introMonths: 0,
      introPence: 0,
      monthlyPence: 4999,
      freeMonths: 0,
    },
    status: "INVITED",
    rippleLinkCode: code,
    rippleMerchantReference: ref,
    rippleCheckoutStartedAt: started,
    mode: "grant",
    fixedEnd: new Date("2027-01-01T19:00:00Z"),
    expiresAt: new Date("2026-12-10"),
    history: [],
  };
}
function event(
  type = "payment.received",
  data: Record<string, unknown> = {},
  timestamp = "2026-12-03T12:01:00Z",
) {
  return parseRippleWebhookEnvelope(
    rippleEnvelope({
      event: type,
      timestamp,
      data: {
        amount: 0.01,
        signup_id: "signup-42",
        recurring: true,
        merchant_reference: ref,
        link_code: code,
        subscription: { amount: "49.99", next_billing_date: "2027-01-02" },
        ...data,
      },
    }),
  );
}
describe("verified dated Ripple billing", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    installRippleTestEnv();
    ref = createRippleReference({ purpose: "dealer_onboarding", targetId: "dealer-offer", linkCode: code });
    verified.mockReturnValue(true);
    tx.dealerBillingOffer.findUniqueOrThrow.mockResolvedValue(offer());
    record.mockResolvedValue(true);
  });
  it("accepts the signed BCC penny through the last signup day for the reserved dealer and fixed first payment", async () => {
    const bccCode = "F20257BD4EF04EF0";
    const reference = createRippleReference({ purpose: "dealer_onboarding", targetId: "dealer-offer", linkCode: bccCode });
    const payload = rippleEnvelope({ timestamp: "2027-12-06T23:59:59Z", data: {
      amount: 0.01, signup_id: "signup-42", recurring: true, merchant_reference: reference, link_code: bccCode,
      subscription: { amount: "49.99", next_billing_date: "2027-12-07" },
    } });
    const body = JSON.stringify(payload);
    verifyRippleWebhookSignature(body, { "x-ripple-signature": createRippleWebhookSignature(body, RIPPLE_TEST_WEBHOOK_SECRET) }, RIPPLE_TEST_WEBHOOK_SECRET);
    const setup = parseRippleWebhookEnvelope(JSON.parse(body)).event;
    const firstDue = new Date("2027-12-07T00:00:00Z");
    tx.dealerBillingOffer.findUniqueOrThrow.mockResolvedValue({ ...offer(), rippleLinkCode: bccCode, mode: "fixed",
      rippleMerchantReference: reference, fixedEnd: firstDue, rippleCheckoutStartedAt: new Date("2027-12-06T23:55:00Z"),
      expiresAt: new Date("2027-12-07T00:00:00Z") });
    tx.dealerProfile.findUnique.mockResolvedValue({ slug: "another-dealer" });
    await expect(handleDatedRippleEvent(setup)).rejects.toThrow();
    tx.dealerProfile.findUnique.mockResolvedValue({ slug: "bcc-cars" });
    await expect(handleDatedRippleEvent({ ...setup, eventTimestamp: new Date("2027-12-07T00:00:00Z") })).rejects.toThrow();
    await expect(handleDatedRippleEvent(setup)).resolves.toBe(true);
    expect(tx.dealerBillingOffer.update).toHaveBeenCalledWith({ where: { id: "dealer-offer" },
      data: expect.objectContaining({ firstDue, status: "ARRANGED" }) });
  });
  it("replays the verified setup metadata and records the penny separately from revenue", async () => {
    const envelope = event();
    const replay = eventFromMinimizedPayload({ minimized: envelope.minimized, customerEmailNorm: null });
    expect(replay).toMatchObject({
      signupId: "signup-42",
      subscriptionAmount: 4999,
      nextBillingDate: "2027-01-02",
    });
    await expect(handleDatedRippleEvent(replay)).resolves.toBe(true);
    expect(record).not.toHaveBeenCalled();
    expect(tx.providerPaymentClaim.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ onboardingSetupOfferId: "dealer-offer" }),
    });
    expect(tx.dealerBillingOffer.update).toHaveBeenCalledWith({
      where: { id: "dealer-offer" },
      data: expect.objectContaining({ status: "ARRANGED", firstDue: due, rippleSignupId: "signup-42" }),
    });
  });
  it("starts fixed-date free access at setup for a dealer without a prior grant", async () => {
    tx.dealerBillingOffer.findUniqueOrThrow.mockResolvedValue({ ...offer(), mode: "fixed" });
    await handleDatedRippleEvent(event().event);
    expect(tx.subscription.create.mock.calls[0][0].data.grantStartsAt).toEqual(
      new Date("2026-12-03T12:01:00Z"),
    );
  });
  it("honours immediate access if a manual grant ended while the dealer was in Ripple checkout", async () => {
    tx.subscription.findFirst.mockResolvedValue(null);
    await handleDatedRippleEvent(event().event);
    expect(tx.subscription.create.mock.lastCall?.[0].data).toMatchObject({
      grantStartsAt: new Date("2026-12-03T12:01:00Z"), grantEndsAt: due,
    });
  });
  it("verifies every fixed Starter and rolling package against setup and renewal amounts", async () => {
    const fixedStarter = fixedRippleLinks.filter(p => p.tier === "STARTER");
    expect(fixedStarter.map(p => p.firstDay)).toEqual(expect.arrayContaining(["2027-01-02", "2027-03-03"]));
    for (const tier of ["STARTER", "PRO"]) {
      expect(rollingRippleLinks.filter(p => p.tier === tier).map(p => p.monthsFromSignup)).toEqual(expect.arrayContaining([1, 2, 3, 6, 12]));
    }
    const signup = new Date("2026-12-31T11:00:00Z");
    // Jan, Feb and Jun clamp to the last real calendar day. Jun/Sep use BST.
    const expectedByMonths: Record<number, string> = {
      1: "2027-01-31", 2: "2027-02-28", 3: "2027-03-31", 6: "2027-06-30", 12: "2027-12-31",
    };
    for (const p of [...fixedStarter, ...rollingRippleLinks]) {
      vi.clearAllMocks();
      const reference = createRippleReference({ purpose: "dealer_onboarding", targetId: "dealer-offer", linkCode: p.code });
      const firstDay = p.firstDay ?? expectedByMonths[p.monthsFromSignup];
      const first = rippleDayStart(firstDay);
      const current = { ...offer(), rippleLinkCode: p.code, rippleMerchantReference: reference,
        rippleCheckoutStartedAt: new Date(+signup - 60_000), expiresAt: new Date(+signup + 86_400_000),
        mode: p.firstDay ? "fixed" : "signup", fixedEnd: p.firstDay ? first : null,
        terms: { ...offer().terms, id: p.code, monthlyPence: p.monthlyPence, tier: p.tier, freeMonths: p.monthsFromSignup },
      };
      tx.dealerBillingOffer.findUnique.mockResolvedValue(null);
      tx.dealerBillingOffer.findUniqueOrThrow.mockResolvedValue(current);
      tx.providerPaymentClaim.findUnique.mockResolvedValue(null);
      tx.subscriptionCharge.findUnique.mockResolvedValue(null);
      const setup = event("payment.received", { link_code: p.code, merchant_reference: reference,
        amount: p.setupPence / 100, subscription: { amount: p.monthlyPence / 100, next_billing_date: firstDay },
      }, signup.toISOString()).event;
      await expect(handleDatedRippleEvent({ ...setup, amount: p.setupPence === 1 ? 100 : 1 })).rejects.toThrow();
      await expect(handleDatedRippleEvent({ ...setup, nextBillingDate: "2028-04-25" })).rejects.toThrow();
      await expect(handleDatedRippleEvent({ ...setup, subscriptionAmount: p.monthlyPence + 1 })).rejects.toThrow();
      expect(tx.dealerProfile.update).not.toHaveBeenCalled();
      expect(await handleDatedRippleEvent(setup)).toBe(true);
      expect(tx.dealerProfile.update).toHaveBeenCalledWith({ where: { id: "dealer" }, data: { tier: p.tier } });
      expect(getDealerTierFromProviderPlanId(p.code)).toBe(p.tier);
      expect(tx.dealerBillingOffer.update.mock.lastCall?.[0].data).toMatchObject({ firstDue: first, nextDue: first, status: "ARRANGED" });
      if (p.monthsFromSignup) {
        expect(tx.subscription.create.mock.lastCall?.[0].data).toMatchObject({ source: "PAYMENT", status: "ACTIVE",
          currentPeriodEnd: first, providerPlanId: p.code, providerSubscriptionId: setup.signupId });
        expect(record).toHaveBeenCalledWith("ripple-onboarding-dealer-offer", setup, null, tx);
        tx.providerPaymentClaim.findUnique.mockResolvedValue({ subscriptionChargeId: "signup-charge" });
        tx.subscriptionCharge.findUnique.mockResolvedValue({ id: "signup-charge", subscriptionId: "ripple-onboarding-dealer-offer", eventTimestamp: signup, amount: 100 });
      } else {
        expect(tx.subscription.create.mock.lastCall?.[0].data).toMatchObject({ source: "ADMIN_GRANT", grantStartsAt: signup, grantEndsAt: first });
        expect(record).not.toHaveBeenCalled();
        tx.providerPaymentClaim.findUnique.mockResolvedValue({ onboardingSetupOfferId: current.id });
      }
      tx.dealerBillingOffer.findUnique.mockResolvedValue({ id: current.id, rippleLinkCode: p.code });
      tx.dealerBillingOffer.findUniqueOrThrow.mockResolvedValue({ ...current, acceptedAt: signup, firstDue: first, rippleSignupId: setup.signupId, status: "ARRANGED" });
      await handleDatedRippleEvent(setup);
      expect(tx.dealerProfile.update).toHaveBeenCalledTimes(1);
      const renewal = event("payment.success", { link_code: p.code, merchant_reference: null, amount: p.monthlyPence / 100,
        payment_reference: "1234567890002", subscription: undefined }, first.toISOString()).event;
      await expect(handleDatedRippleEvent({ ...renewal, amount: p.monthlyPence + 1 })).rejects.toThrow(/monthly collection amount/);
      await expect(handleDatedRippleEvent(renewal)).resolves.toBe(true);
      expect(tx.dealerBillingOffer.update.mock.lastCall?.[0].data.status).toBe("ACTIVE");
    }
  });
  it.each([
    { merchant_reference: null },
    { merchant_reference: "spoof" },
    { amount: 49.99 },
    { recurring: false },
    { signup_id: null },
    { subscription: { amount: 49.99, next_billing_date: "2027-01-03" } },
    { subscription: { amount: 24.99, next_billing_date: "2027-01-02" } },
  ])("rejects unsafe setup %j", async (data) => {
    await expect(handleDatedRippleEvent(event("payment.received", data).event)).rejects.toThrow();
    expect(tx.providerPaymentClaim.create).not.toHaveBeenCalled();
    expect(tx.dealerBillingOffer.update).not.toHaveBeenCalled();
  });
  it("requires production even if the webhook is correctly signed and correlated", async () => {
    verified.mockReturnValue(false);
    await expect(handleDatedRippleEvent(event().event)).rejects.toThrow(/production/);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
  it("leaves existing regular link events to ordinary processing", async () => {
    expect(
      await handleDatedRippleEvent(
        event("payment.received", { link_code: "C5D44F6F18094B94", signup_id: null }).event,
      ),
    ).toBe(false);
  });
  it("does not impose onboarding metadata requirements on an ordinary callback carrying a signup ID", async () => {
    const ordinary = {
      ...event().event,
      linkCode: "C5D44F6F18094B94",
      currency: null,
      eventTimestamp: null,
      providerReference: null,
    };
    expect(await handleDatedRippleEvent(ordinary)).toBe(false);
    expect(await handleDatedRippleEvent({ ...ordinary, linkCode: null })).toBe(false);
    expect(tx.dealerBillingOffer.update).not.toHaveBeenCalled();
  });
  it("keeps monthly collection pending before a verified setup", async () => {
    await expect(handleDatedRippleEvent(event("payment.success", { amount: 49.99 }).event)).rejects.toThrow(
      /Awaiting/,
    );
    expect(record).not.toHaveBeenCalled();
  });
  it("replays the same card check without duplicating setup and rejects a second ID", async () => {
    tx.dealerBillingOffer.findUnique.mockResolvedValue({ id: "dealer-offer", rippleLinkCode: code });
    tx.dealerBillingOffer.findUniqueOrThrow.mockResolvedValue({
      ...offer(),
      status: "ARRANGED",
      rippleSignupId: "signup-42",
    });
    tx.providerPaymentClaim.findUnique.mockResolvedValue({ onboardingSetupOfferId: "dealer-offer" });
    expect(await handleDatedRippleEvent(event().event)).toBe(true);
    await expect(
      handleDatedRippleEvent(event("payment.received", { signup_id: "other" }).event),
    ).rejects.toThrow();
    expect(tx.dealerBillingOffer.update).not.toHaveBeenCalled();
  });
  it("uses the bound signup without a link or email for renewal, with idempotent revenue", async () => {
    tx.dealerBillingOffer.findUnique.mockResolvedValue({ id: "dealer-offer", rippleLinkCode: code });
    tx.dealerBillingOffer.findUniqueOrThrow.mockResolvedValue({
      ...offer(),
      status: "ARRANGED",
      rippleSignupId: "signup-42",
      firstDue: due,
    });
    const success = event(
      "payment.success",
      {
        link_code: null,
        merchant_reference: null,
        customer_email: null,
        amount: 49.99,
        subscription: undefined,
      },
      "2027-01-02T14:00:00Z",
    ).event;
    await handleDatedRippleEvent(success);
    expect(tx.subscription.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        providerPlanId: code,
        providerSubscriptionId: "signup-42",
        paymentProvider: "RIPPLE",
      }),
    });
    expect(tx.dealerBillingOffer.update).toHaveBeenCalledWith({
      where: { id: "dealer-offer" },
      data: expect.objectContaining({ paidCount: { increment: 1 }, nextDue: new Date("2027-02-02") }),
    });
    record.mockResolvedValueOnce(false);
    await handleDatedRippleEvent(success);
    expect(tx.dealerBillingOffer.update).toHaveBeenCalledTimes(1);
  });
  it("preserves coverage when a late earlier charge follows cancellation and ignores a stale decline", async () => {
    tx.dealerBillingOffer.findUnique.mockResolvedValue({ id: "dealer-offer", rippleLinkCode: code });
    tx.dealerBillingOffer.findUniqueOrThrow.mockResolvedValue({
      ...offer(),
      status: "CANCELLED",
      rippleSignupId: "signup-42",
      firstDue: due,
      rippleLastEventAt: new Date("2027-01-15"),
    });
    const data = { amount: 49.99, subscription: undefined };
    await handleDatedRippleEvent(event("payment.success", data, "2027-01-02T09:00:00Z").event);
    expect(tx.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          currentPeriodEnd: new Date("2027-02-02"),
          cancelAtPeriodEnd: true,
        }),
      }),
    );
    expect(tx.dealerBillingOffer.update.mock.calls[0][0].data.status).toBeUndefined();
    await handleDatedRippleEvent(event("payment.failed", data, "2027-01-03T00:00:00Z").event);
    expect(tx.dealerBillingOffer.update).toHaveBeenCalledTimes(1);
  });
  it("applies verified declines and terminal cancellation, including delivery after a newer receipt", async () => {
    tx.dealerBillingOffer.findUnique.mockResolvedValue({ id: "dealer-offer", rippleLinkCode: code });
    const active = {
      ...offer(),
      status: "ACTIVE",
      rippleSignupId: "signup-42",
      firstDue: due,
      rippleLastEventAt: new Date("2027-03-01"),
    };
    tx.dealerBillingOffer.findUniqueOrThrow.mockResolvedValue(active);
    const args = { merchant_reference: null, link_code: null, amount: 49.99, subscription: undefined };
    await handleDatedRippleEvent(event("payment.failed", args, "2027-03-02T09:00:00Z").event);
    expect(tx.dealerBillingOffer.update.mock.calls[0][0].data.status).toBe("FAILED");
    await handleDatedRippleEvent(event("subscription.cancelled", args, "2027-02-04T09:00:00Z").event);
    expect(tx.dealerBillingOffer.update.mock.calls[1][0].data).toMatchObject({
      status: "CANCELLED",
      nextDue: null,
    });
    expect(record).not.toHaveBeenCalled();
  });
  it("acknowledges only a refund of this signup's own setup penny", async () => {
    const refund = event("payment.refunded", { merchant_reference: null, link_code: null }).event;
    tx.dealerBillingOffer.findUnique.mockResolvedValue({ id: "dealer-offer", rippleLinkCode: code });
    tx.dealerBillingOffer.findUniqueOrThrow.mockResolvedValue({ ...offer(), rippleSignupId: "signup-42" });
    await expect(handleDatedRippleEvent(refund)).rejects.toThrow(/Unmatched/);
    tx.providerPaymentClaim.findUnique.mockResolvedValue({ onboardingSetupOfferId: "dealer-offer" });
    expect(await handleDatedRippleEvent(refund)).toBe(true);
    expect(tx.dealerBillingOffer.update).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });
 it.each(["subscription.paused","subscription.resumed"] as const)("binds %s and ignores stale or cancelled state",async type=>{
  const parsed=event(type,{currency:undefined,amount:undefined,link_code:null,merchant_reference:null});
  const replay=eventFromMinimizedPayload({minimized:parsed.minimized,customerEmailNorm:null});
  await expect(handleDatedRippleEvent(replay)).rejects.toThrow(/bound Ripple signup/);
  tx.dealerBillingOffer.findUnique.mockResolvedValue({id:"dealer-offer",rippleLinkCode:code});
  const bound={...offer(),firstDue:due,rippleSignupId:"signup-42",status:"ARRANGED"};
  tx.dealerBillingOffer.findUniqueOrThrow.mockResolvedValue(bound);
  await handleDatedRippleEvent(replay);
  expect(tx.dealerBillingOffer.update.mock.calls[0][0].data.rippleLastEventType).toBe(type);
  tx.dealerBillingOffer.findUniqueOrThrow.mockResolvedValue({...bound,rippleLastEventAt:new Date("2026-12-09")});
  await handleDatedRippleEvent(replay);
  tx.dealerBillingOffer.findUniqueOrThrow.mockResolvedValue({...bound,status:"CANCELLED"});
  await handleDatedRippleEvent(replay);
  expect(tx.dealerBillingOffer.update).toHaveBeenCalledTimes(1);
  expect(record).not.toHaveBeenCalled();
 });
  it("replays a currency-less cancellation only for its already bound signup", async () => {
    const parsed = event("subscription.cancelled", { currency: undefined, amount: undefined, link_code: null, merchant_reference: null });
    const replay = eventFromMinimizedPayload({ minimized: parsed.minimized, customerEmailNorm: null });
    expect(replay.currency).toBeNull();
    await expect(handleDatedRippleEvent(replay)).rejects.toThrow(/bound Ripple signup/);
    expect(tx.dealerBillingOffer.update).not.toHaveBeenCalled();
    tx.dealerBillingOffer.findUnique.mockResolvedValue({ id: "dealer-offer", rippleLinkCode: code });
    tx.dealerBillingOffer.findUniqueOrThrow.mockResolvedValue({ ...offer(), firstDue: due, rippleSignupId: "signup-42", status: "ARRANGED" });
    await handleDatedRippleEvent(replay);
    expect(tx.dealerBillingOffer.update.mock.calls[0][0].data).toMatchObject({ status: "CANCELLED", nextDue: null });
    expect(record).not.toHaveBeenCalled();
    for (const currency of ["usd", "", 826]) expect(() => event("subscription.cancelled", { currency })).toThrow(/currency/);
    expect(() => event("subscription.cancelled", { currency: undefined, signup_id: null })).toThrow(/currency/);
    expect(() => event("payment.refunded", { currency: undefined })).toThrow(/currency/);
  });
  it("requires valid local billing days, checks reported period end and preserves the DST anchor", () => {
    expect(rippleDayStart("2027-06-01").toISOString()).toBe("2027-05-31T23:00:00.000Z");
    expect(() => rippleDayStart("2027-02-30")).toThrow();
    expect(() => datedChargeEnd(due, new Date("2027-01-01"))).toThrow();
    expect(() => datedChargeEnd(due, due, "2028-01-02")).toThrow();
    expect(datedChargeEnd(due, new Date("2027-03-03"), "2027-04-02")).toEqual(
      new Date("2027-04-01T23:00:00Z"),
    );
  });
});
