import { beforeEach, expect, it, vi } from "vitest";
import { parseRippleWebhookEnvelope } from "@/lib/payments/ripple-contract";
import { reconcileDatedSetup } from "@/lib/payments/reconcile-dated-setup";
import { installRippleTestEnv, rippleEnvelope } from "./ripple-test-env";

const { apply, tx } = vi.hoisted(() => ({
  apply: vi.fn(),
  tx: {
    paymentCheckoutAttempt:{count:vi.fn()},
    paymentCheckoutObservation: { findMany:vi.fn() },
    $queryRaw: vi.fn(),
    paymentWebhookInbox: { findMany: vi.fn(), update: vi.fn() },
    dealerBillingOffer: {
      findUnique: vi.fn(), count: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn(),
    },
  },
}));
vi.mock("@/lib/payments/transaction", () => ({
  runPaymentSerializable: (fn: (client: typeof tx) => unknown) => fn(tx),
}));
vi.mock("@/lib/payments/dated-onboarding-webhook", () => ({ applyDatedRippleSetup: apply }));
vi.mock("@/lib/dealers/billing/ripple-links", async original => ({
  ...await original<typeof import("@/lib/dealers/billing/ripple-links")>(),
  isProductionDealerBillingTarget: () => true,
}));

const signup = "2027-03-31T22:59:59Z";
const email = "dealer@example.com";
const rolling = "BB930FFCDBF14D05";
const fixed = "F896AAFC17C3431D";
const job = "12345678901234";
function receipt(code: string, pounds: number) {
  const { event, minimized } = parseRippleWebhookEnvelope(rippleEnvelope({
    timestamp: signup,
    data: {
      amount: pounds, recurring: true, link_code: code, signup_id: "signup", merchant_reference: null,
      customer_email: email, payment_reference: job, subscription: { amount: 29.99, next_billing_date: "2027-04-30" },
    },
  }));
  return {
    id: "receipt", eventType: event.type, minimizedPayload: minimized, customerEmailNorm: email,
    status: "FAILED", currency: event.currency, amountPence: event.amount, recurring: true,
    linkCode: code, eventTimestamp: event.eventTimestamp, merchantReference: null, clientId: event.clientId,
  };
}
const offer = {
  id: "offer", dealerId: "dealer", dealer: { userId: "user" }, rippleLinkCode: rolling, contact: email,
  rippleCheckoutStartedAt: new Date("2027-03-31T22:59:59.251Z"), rippleMerchantReference: "reference", status: "INVITED",
};
const input = {
  source: "hosted return" as const, attemptId:"a", offerId: offer.id, email, paymentJobRef: job,
  productCode: rolling, merchantReference: "reference", userId: "user", dealerId: "dealer",
};
beforeEach(() => {
  vi.resetAllMocks();
  installRippleTestEnv();
  vi.spyOn(Date,"now").mockReturnValue(Date.parse(signup)+1000);
  tx.paymentCheckoutObservation.findMany.mockResolvedValue([{observedAt:offer.rippleCheckoutStartedAt,
    attempt:{id:"a",kind:"DEALER_SUBSCRIPTION",dealerId:"dealer",userId:"user",user:{email},
      merchantReference:"reference", productCode:rolling, tier:"STARTER",amountPence:100,
      createdAt:offer.rippleCheckoutStartedAt, expiresAt:new Date(Date.parse(signup)+5000),
      currency:"gbp",environment:"production",status:"RETURNED",observations:[{}]}}]);
  tx.dealerBillingOffer.findUnique.mockResolvedValue(offer);
  tx.dealerBillingOffer.findUniqueOrThrow.mockResolvedValue({ history: [] });
  tx.dealerBillingOffer.count.mockResolvedValue(1);
});
it("matches a £1 provider receipt only to its unique signed return and records the processed receipt", async () => {
  tx.paymentWebhookInbox.findMany.mockResolvedValue([receipt(rolling, 1)]);
  expect(await reconcileDatedSetup({ ...input, userId: "another-user" })).toBe("review");
  tx.dealerBillingOffer.count.mockResolvedValueOnce(2);
  expect(await reconcileDatedSetup(input)).toBe("review");
  expect(apply).not.toHaveBeenCalled();
  expect(await reconcileDatedSetup(input)).toBe("confirmed");
  expect(tx.dealerBillingOffer.count.mock.lastCall?.[0].where.rippleCheckoutStartedAt.lt).toEqual(new Date("2027-03-31T23:00:00Z"));
  expect(apply).toHaveBeenCalledWith(tx, offer, expect.objectContaining({ amount: 100 }), expect.objectContaining({ code: rolling }));
  expect(tx.paymentWebhookInbox.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "receipt" } }));
  tx.paymentWebhookInbox.findMany.mockResolvedValue([{ ...receipt(rolling, 1), status: "PROCESSED" }]);
  tx.dealerBillingOffer.findUnique.mockResolvedValue({ ...offer, rippleSignupId: "signup" });
  expect(await reconcileDatedSetup(input)).toBe("confirmed");
  expect(apply).toHaveBeenCalledTimes(1);
});
it("declines a penny for a £1 signup and a pound for a penny check", async () => {
  tx.paymentWebhookInbox.findMany.mockResolvedValue([receipt(rolling, 0.01)]);
  expect(await reconcileDatedSetup(input)).toBe("review");
  tx.paymentWebhookInbox.findMany.mockResolvedValue([receipt(fixed, 1)]);
  tx.dealerBillingOffer.findUnique.mockResolvedValue({ ...offer, rippleLinkCode: fixed });
  expect(await reconcileDatedSetup({ ...input, productCode: fixed })).toBe("review");
  expect(apply).not.toHaveBeenCalled();
});
