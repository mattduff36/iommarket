import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaults } from "@/lib/dealers/billing/types";
import {
  processLiveBillingReminders,
  sendLiveBillingReminder,
} from "@/lib/dealers/billing/live-reminders";
const { live, send, find, update, transaction, findMany, lock, claim } =
  vi.hoisted(() => ({
    live: vi.fn(),
    send: vi.fn(),
    find: vi.fn(),
    update: vi.fn(),
    transaction: vi.fn(),
    findMany: vi.fn(),
    lock: vi.fn(),
    claim: vi.fn(),
  }));
vi.mock("@/lib/db", () => ({
  db: { $transaction: transaction, dealerBillingOffer: { findMany } },
}));
vi.mock("@/lib/dealers/billing/commands", () => ({
  event: (message: string) => ({ message, at: "2026-12-01" }),
  lockDealer: async () => ({ slug: "dealer", name: "Dealer",user:{email:"owner@example.org"} }),
  OfferError: class extends Error {},
}));
vi.mock("@/lib/dealers/billing/delivery", () => ({
  billingEmailUrl: (path: string) => "https://itrader.im" + path,
  deliverBillingEmail: send,
}));
vi.mock("@/lib/dealers/billing/ripple-links", () => ({
  isLiveDealerOnboardingEnabled: live,
  resolveOnboardingRippleLink: () => ({ code: "test-link" }),
}));
const offer = {
  id: "one",
  dealerId: "dealer",
  terms: defaults.templates[0],
  status: "INVITED",
  mode: "fixed",
  fixedEnd: new Date("2027-01-02"),
  expiresAt: new Date("2026-12-06"),
  rippleLinkCode: "test-link",
  contact: "owner@example.org",
  history: [],
};
describe("approved live dealer reminders", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
    live.mockReturnValue(true);
    find.mockResolvedValue(offer);
    send.mockResolvedValue(undefined);
    update.mockResolvedValue({});
    transaction.mockImplementation(async (cb) =>
      cb({
        $queryRaw: lock,
        dealerOnboardingInvite: { findUniqueOrThrow: claim },
        dealerBillingOffer: { findFirst: find, update },
      }),
    );
  });
  it("does no work when the production switch is off", async () => {
    live.mockReturnValue(false);
    expect(await processLiveBillingReminders()).toEqual({ sent: 0, failed: 0 });
    expect(await sendLiveBillingReminder("dealer", "one", defaults)).toBe(
      false,
    );
    expect(transaction).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();
  });
  it.each([
    { status: "CANCELLED" },
    { rippleCheckoutStartedAt: new Date() },
    { rippleSignupId: "reserved" },
  ])("skips cancelled or already opened invitations", async (partial) => {
    find.mockResolvedValue({ ...offer, ...partial });
    expect(await sendLiveBillingReminder("dealer", "one", defaults)).toBe(
      false,
    );
    expect(send).not.toHaveBeenCalled();
  });
  it("locks the offer before reading it and records the actual claim recipient", async () => {
    find.mockResolvedValue({ ...offer, claimId: "account-claim" });
    claim.mockResolvedValue({
      recipientEmailNorm: "owner@example.org",
      status: "SENT",
    });
    expect(await sendLiveBillingReminder("dealer", "one", defaults)).toBe(true);
    expect(lock.mock.invocationCallOrder[0]).toBeLessThan(
      find.mock.invocationCallOrder[0],
    );
    expect(send.mock.calls[0][0]).toBe("owner@example.org");
    expect(update.mock.calls[0][0].data.history[0].message).toContain(
      "owner@example.org",
    );
  });
  it("records confirmed delivery once and preserves the provider key on a retry", async () => {
    send.mockRejectedValueOnce(new Error("unconfirmed"));
    await expect(
      sendLiveBillingReminder("dealer", "one", defaults),
    ).rejects.toThrow();
    expect(update).not.toHaveBeenCalled();
    expect(await sendLiveBillingReminder("dealer", "one", defaults)).toBe(true);
    expect(send.mock.calls[0][2]).toEqual(send.mock.calls[1][2]);
    expect(send.mock.calls[1][0]).toEqual(offer.contact);
    find.mockResolvedValue({
      ...offer,
      history: update.mock.calls[0][0].data.history,
    });
    expect(await sendLiveBillingReminder("dealer", "one", defaults)).toBe(
      false,
    );
    expect(send).toHaveBeenCalledTimes(2);
  });
});
