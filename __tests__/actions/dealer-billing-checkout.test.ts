import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dealerCheckoutQuote } from "@/lib/dealers/billing/checkout";
import { defaults } from "@/lib/dealers/billing/types";

const mocks = vi.hoisted(() => ({
  offer: vi.fn(),
  arrange: vi.fn(),
  lock: vi.fn(),
  role: vi.fn(),
  simulation: vi.fn(),
  claim: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ requireRole: mocks.role }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/db", () => ({
  db: {
    dealerBillingOffer: { findFirst: mocks.offer },
    $transaction: (callback: (tx: unknown) => Promise<unknown>) =>
      callback({
        dealerBillingOffer: { findFirstOrThrow: mocks.offer },
        dealerOnboardingInvite: { count: mocks.claim },
      }),
  },
}));
vi.mock("@/lib/dealers/billing/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/dealers/billing/commands")>()),
  arrange: mocks.arrange,
  lockDealer: mocks.lock,
}));
vi.mock("@/lib/dealers/billing/repository", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/dealers/billing/repository")
  >()),
  assertBillingSimulation: mocks.simulation,
}));
vi.mock("@/lib/dealers/billing/ripple-links", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/dealers/billing/ripple-links")>(),
  dealerBillingAvailable: () => true,
  isLiveDealerOnboardingEnabled: () => false,
}));
import { checkDealerBilling, dealerBilling, submitDealerCheckout } from "@/actions/dealer-billing";

const now = new Date("2026-12-02T12:00:00Z");
const terms = defaults.templates.find((t) => t.id === "month")!;
const offer = {
  id: "test-offer",
  dealerId: "dealer",
  mode: "signup",
  status: "INVITED",
  terms,
  contact: "dealer@example.com",
  expiresAt: new Date("2026-12-09"),
  history: [],
  claimId: null,
};
function confirmation(card: string) {
  const form = new FormData();
  form.set("op", "accept");
  form.set("offerId", offer.id);
  form.set("card", card);
  form.set(
    "confirmation",
    dealerCheckoutQuote(terms, "signup", null, now).confirmation,
  );
  return form;
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(now);
  mocks.role.mockResolvedValue({
    role: "DEALER",
    dealerProfile: { id: "dealer" },
  });
  mocks.offer.mockResolvedValue(offer);
});
afterEach(() => {
  vi.useRealTimers();
});
describe("dealer-authorised sample checkout", () => {
  it("limits cancellation readback to the requested dealer offer and excludes withdrawn invitations", async () => {
    mocks.offer.mockResolvedValueOnce(null);
    expect(await checkDealerBilling("other-offer")).toBe(false);
    expect(mocks.offer).toHaveBeenCalledWith({
      where: { id: "other-offer", dealerId: "dealer", status: "CANCELLED", rippleLinkCode: null }, select: { id: true },
    });
    mocks.offer.mockResolvedValueOnce({ ...offer, status: "WITHDRAWN", mode: "grant", fixedEnd: offer.expiresAt });
    expect(await checkDealerBilling(null)).toBe(false);
  });
  it.each(["decline", "", "raw-card"])(
    "only accepts an approved test card (%s)",
    async (card) => {
      expect((await dealerBilling(confirmation(card))).error).toBeTruthy();
      expect(mocks.arrange).not.toHaveBeenCalled();
    },
  );
  it("returns declined cards to checkout and redirects successful submissions to the dealer dashboard", async () => {
    await expect(submitDealerCheckout("", confirmation("decline"))).resolves.toMatch(/declined/i);
    await expect(submitDealerCheckout("", confirmation("approve"))).rejects.toThrow("redirect:/dealer/dashboard");
  });

  it("rechecks the displayed quote even when a dealer submits an approved test card", async () => {
    const form = confirmation("approve");
    mocks.offer.mockResolvedValue({
      ...offer,
      terms: { ...terms, monthlyPence: 5999 },
    });
    expect((await dealerBilling(form)).error).toMatch(/schedule has changed/i);
    expect(mocks.arrange).not.toHaveBeenCalled();
  });
  it("recovers a successful submission from a second tab without arranging billing again", async () => {
    mocks.offer.mockResolvedValue({ ...offer, status: "ARRANGED" });
    await expect(submitDealerCheckout("", confirmation("approve"))).rejects.toThrow("redirect:/dealer/dashboard");
    expect(mocks.arrange).not.toHaveBeenCalled();
  });
  it("requires the invited account claim to be complete", async () => {
    mocks.offer.mockResolvedValue({ ...offer, claimId: "claim" });
    mocks.claim.mockResolvedValue(0);
    expect((await dealerBilling(confirmation("approve"))).error).toMatch(
      /claiming/i,
    );
    expect(mocks.arrange).not.toHaveBeenCalled();
  });
  it("records a separate penny card check under the dealer lock before arranging future billing", async () => {
    const form = confirmation("approve");
    form.set("amountPence", "1");
    form.set("dealerId", "other");
    expect(await dealerBilling(form)).toEqual({});
    expect(mocks.simulation).toHaveBeenCalledOnce();
    expect(mocks.lock).toHaveBeenCalledWith(expect.anything(), "dealer");
    expect(mocks.offer).toHaveBeenCalledWith({
      where: { id: offer.id, dealerId: "dealer" },
    });
    expect(mocks.arrange).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        terms,
        history: [
          expect.objectContaining({
            message: expect.stringMatching(/£0\.01 card check approved/),
          }),
        ],
      }),
      now,
    );
  });
});
