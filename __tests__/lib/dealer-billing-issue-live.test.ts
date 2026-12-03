import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaults } from "@/lib/dealers/billing/types";
import { issueOffer } from "@/lib/dealers/billing/commands";
const { live, available, tx, profile } = vi.hoisted(() => ({
  live: vi.fn(),
  available: vi.fn(),
  profile: vi.fn(),
  tx: {
    $queryRaw: vi.fn(),
    dealerProfile: { findUnique: vi.fn() },
    subscription: { findFirst: vi.fn(), count: vi.fn() },
    dealerBillingOffer: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
  },
}));
vi.mock("@/lib/db", () => ({
  db: {
    dealerProfile: { findUnique: profile },
    $transaction: async (cb: (t: typeof tx) => unknown) => cb(tx),
  },
}));
vi.mock("@/lib/dealers/billing/ripple-links", async (original) => ({
  ...(await original<typeof import("@/lib/dealers/billing/ripple-links")>()),
  isLiveDealerOnboardingEnabled: live,
  dealerBillingAvailable: available,
}));
const dealer = {
  slug: "van-mossel-motor-mall",
  name: "Dealer",
  user: {
    email: "dealer@example.org",
    authUserId: "e8549b64-d944-4103-8127-dd568b0f14ef",
    role: "DEALER",
  },
};
const end = new Date("2027-01-01T18:00:00Z");
function form(terms = defaults.templates[0], mode = "grant") {
  const f = new FormData();
  f.set("dealerId", "dealer");
  f.set("contact", "billing@example.org");
  f.set("mode", mode);
  f.set("terms", JSON.stringify(terms));
  return f;
}
describe("issuing dated dealer invitations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
    live.mockReturnValue(true);
    available.mockReturnValue(true);
    profile.mockResolvedValue(dealer);
    tx.dealerProfile.findUnique.mockResolvedValue(dealer);
    tx.subscription.count.mockResolvedValue(0);
    tx.subscription.findFirst.mockResolvedValue({ grantEndsAt: end });
    tx.dealerBillingOffer.findFirst.mockResolvedValue(null);
  });
  it("assigns the correct reserved link using the actual grant end", async () => {
    await issueOffer(form(), "admin");
    expect(tx.dealerBillingOffer.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        rippleLinkCode: "C0B42DA1FA3D4125",
        fixedEnd: end,
        mode: "grant",
      }),
    });
  });
  it.each(["discount", "date", "signup", "disabled", "cloned"])(
    "rejects %s before creating or sending the invitation",
    async (scenario) => {
      if (scenario === "disabled") available.mockReturnValue(false);
      if (scenario === "cloned") {
        live.mockReturnValue(false);
        tx.dealerBillingOffer.findFirst.mockResolvedValue({
          status: "INVITED",
          rippleLinkCode: "live",
        });
      }
      if (scenario === "date")
        tx.subscription.findFirst.mockResolvedValue({
          grantEndsAt: new Date("2027-01-09T18:00:00Z"),
        });
      await expect(
        issueOffer(
          form(
            scenario === "discount"
              ? defaults.templates[3]
              : defaults.templates[0],
            scenario === "signup" ? "signup" : "grant",
          ),
          "admin",
        ),
      ).rejects.toThrow();
      expect(tx.dealerBillingOffer.create).not.toHaveBeenCalled();
      expect(tx.dealerBillingOffer.update).not.toHaveBeenCalled();
    },
  );
});
