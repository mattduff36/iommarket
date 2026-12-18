import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaults } from "@/lib/dealers/billing/types";
import { dispatchInvitation, queueResend } from "@/lib/dealers/billing/invitation-outbox";
import { deliveryEvent, lastDelivery, providerState } from "@/lib/dealers/billing/invitation-delivery";
import { MailRejected } from "@/lib/email/send-strict";

const { tx, send, live } = vi.hoisted(() => ({
  tx: {
    $queryRaw: vi.fn(),
    dealerProfile: { findUnique: vi.fn() },
    subscription: { count: vi.fn() },
    dealerBillingOffer: { findFirst: vi.fn(), update: vi.fn() },
    dealerOnboardingInvite: { findUnique: vi.fn(), updateMany: vi.fn() },
    siteSetting: { create: vi.fn() },
  },
  send: vi.fn(),
  live: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ db: { $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) } }));
vi.mock("@/lib/dealers/billing/delivery", () => ({
  billingEmailUrl: (path: string) => "https://example.invalid" + path,
  deliverBillingEmail: send,
}));
vi.mock("@/lib/dealers/billing/ripple-links", () => ({
  isLiveDealerOnboardingEnabled: live,
  resolveOnboardingRippleLink: () => ({ code: "approved" }),
}));
const job = { dealerId: "dealer", offerId: "offer", jobId: "test-job" };
const offer = {
  id: "offer",
  dealerId: "dealer",
  status: "INVITED",
  mode: "fixed",
  fixedEnd: new Date("2099-01-02"),
  expiresAt: new Date(0),
  updatedAt: new Date(0),
  terms: defaults.templates[0],
  rippleLinkCode: "approved",
  contact: "dealer@example.invalid",
  claimId: "claim",
  history: [deliveryEvent(job.jobId, "queued")],
};
const claim = {
  id: "claim",
  dealerId: "dealer",
  userId: "owner",
  targetAuthUserId: "auth",
  status: "EXPIRED",
  recipientEmailNorm: offer.contact,
  tokenHash: "original",
};
const last = () => lastDelivery(tx.dealerBillingOffer.update.mock.calls.at(-1)?.[0].data.history);
describe("admin-triggered invitation outbox", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    live.mockReturnValue(true);
    tx.dealerProfile.findUnique.mockResolvedValue({
      slug: "example",
      name: "Sample Motors",
      userId: "owner",
      user: { email: "sample@itrader.im.preview", authUserId: "auth", role: "DEALER" },
    });
    tx.dealerBillingOffer.findFirst.mockResolvedValue(offer);
    tx.dealerOnboardingInvite.findUnique.mockResolvedValue(claim);
    tx.subscription.count.mockResolvedValue(0);
    send.mockResolvedValue({ id: "receipt" });
  });
  it("creates a second protected path without rotating the original token, persists provider acceptance and blocks replay", async () => {
    await expect(dispatchInvitation(job)).resolves.toEqual({});
    expect(send).toHaveBeenCalledWith(
      offer.contact,
      expect.objectContaining({ text: expect.stringContaining("token=verify_") }),
      "dealer-invitation-test-job",
      "dealer",
    );
    expect(tx.siteSetting.create.mock.calls[0][0].data.value.current).toBe("original");
    expect(tx.dealerOnboardingInvite.updateMany).not.toHaveBeenCalled();
    expect(last()).toMatchObject({ state: "accepted", providerId: "receipt" });
    const history = tx.dealerBillingOffer.update.mock.calls[0][0].data.history;
    expect(JSON.stringify(history)).not.toContain("token=");
    tx.dealerBillingOffer.findFirst.mockResolvedValue({ ...offer, history });
    await expect(dispatchInvitation(job)).rejects.toThrow();
    expect(send).toHaveBeenCalledOnce();
  });
  it.each([
    [new MailRejected("rejected"), "failed"],
    [new Error("network timeout"), "unknown"],
  ] as const)("records %s, preserves the active claim and never charges", async (error, state) => {
    send.mockRejectedValueOnce(error);
    await expect(dispatchInvitation(job)).resolves.toHaveProperty("error");
    expect(last()?.state).toBe(state);
    expect(tx.dealerOnboardingInvite.updateMany).not.toHaveBeenCalled();
    expect(tx.dealerBillingOffer.update.mock.calls[0][0].data).toEqual({ history: expect.any(Array) });
  });
  it.each([
    { status: "ON_HOLD" },
    { status: "WITHDRAWN" },
    { rippleMerchantReference: "pending" },
    { rippleCheckoutStartedAt: new Date() },
    { rippleSignupId: "pending" },
    { fixedEnd: new Date(0) },
  ])("suppresses %j", async (change) => {
    tx.dealerBillingOffer.findFirst.mockResolvedValue({ ...offer, ...change });
    await expect(dispatchInvitation(job)).resolves.toHaveProperty("error");
    expect(send).not.toHaveBeenCalled();
  });
  it("rejects duplicate clicks after a queued revision and excludes simulation", async () => {
    await expect(queueResend("dealer", "offer", offer.updatedAt.toISOString())).resolves.toHaveProperty(
      "jobId",
    );
    expect(last()?.state).toBe("queued");
    await expect(queueResend("dealer", "offer", "old")).rejects.toThrow();
    live.mockReturnValue(false);
    await expect(dispatchInvitation(job)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
  it("keeps provider acceptance distinct from delivery, bounce and unknown", () => {
    expect(["sent", "delivered", "bounced", "delayed"].map(providerState)).toEqual([
      "accepted",
      "delivered",
      "failed",
      "unknown",
    ]);
  });
});
