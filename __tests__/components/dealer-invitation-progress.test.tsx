import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { hasConfirmedBillingSetup } from "@/lib/dealers/billing/repository";
import { InvitationProgressPanel, loadDealerProgress } from "@/app/(admin)/admin/dealer-onboarding/invitation-progress-panel";

const mocks = vi.hoisted(() => ({ claims: vi.fn(), offers: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: {
  dealerOnboardingInvite: { findMany: mocks.claims }, dealerBillingOffer: { findMany: mocks.offers },
} }));

const now = new Date("2026-12-08T11:00:00Z");
const claim = {
  id: "claim", dealerId: "dealer", dealer: { name: "Example Motors" }, recipientEmailNorm: "owner@example.com",
  status: "COMPLETED", createdAt: new Date("2026-12-01"), expiresAt: new Date("2026-12-31"),
  claimedAt: new Date("2026-12-02"), completedAt: new Date("2026-12-03"), events: [],
};
const offer = {
  id: "offer", dealerId: "dealer", dealer: claim.dealer, contact: "billing@example.com", claimId: "claim", status: "INVITED",
  createdAt: claim.createdAt, expiresAt: claim.expiresAt, history: [],
  rippleCheckoutStartedAt: new Date("2026-12-05"),
};

describe("admin invitation progress", () => {
  it("combines an account claim with its Ripple progress and keeps earlier invitations", async () => {
    mocks.claims.mockResolvedValue([claim]);
    mocks.offers.mockResolvedValue([offer, { ...offer, id: "previous", claimId: null,
      status: "WITHDRAWN", rippleCheckoutStartedAt: null,
      history: [{ at: claim.createdAt.toISOString(), message: "Invitation prepared for billing@example.com." }],
    }, { ...offer, id: "draft", status: "DRAFT", claimId: null }]);
    const byDealer = await loadDealerProgress(["dealer"], true, now);
    expect(Object.keys(byDealer)).toEqual(["dealer"]);
    expect(byDealer.dealer.status).toBe("Awaiting Ripple confirmation");
    const scoped = expect.objectContaining({ where: expect.objectContaining({ dealerId: { in: ["dealer"] } }) });
    expect(mocks.claims).toHaveBeenCalledWith(scoped);
    expect(mocks.offers).toHaveBeenCalledWith(scoped);
    const html = renderToStaticMarkup(byDealer.dealer.timeline);
    expect(html.match(/<article/g)).toHaveLength(2);
    expect(html).toContain("Awaiting Ripple confirmation");
    expect(html).toContain("Account setup complete");
    expect(html).toContain("owner@example.com");
    expect(html).toContain("Offer withdrawn");
    expect(html).not.toContain("Invitation sent");
  });
  it("keeps a completed account without a billing offer actionable", async () => {
    mocks.claims.mockResolvedValue([claim]);
    mocks.offers.mockResolvedValue([]);
    const byDealer = await loadDealerProgress(["dealer"], true, now);
    expect(byDealer.dealer).toMatchObject({
      status: "Account ready · billing invitation needed", accountOnlyCompleted: true,
    });
  });

  it("excludes confirmed current setups and restores eligibility when billing ends", () => {
    const offer = { acceptedAt: null, paidCount: 0, rippleSignupId: null };
    expect(hasConfirmedBillingSetup()).toBe(false);
    for (const status of ["ARRANGED", "ACTIVE"]) {
      expect(hasConfirmedBillingSetup({ ...offer, status })).toBe(true);
    }
    expect(hasConfirmedBillingSetup({ ...offer, status: "FAILED", acceptedAt: now })).toBe(true);
    expect(hasConfirmedBillingSetup({ ...offer, status: "FAILED" })).toBe(false);
    for (const status of ["DRAFT", "INVITED", "CANCELLED", "WITHDRAWN"]) {
      expect(hasConfirmedBillingSetup({ ...offer, status, acceptedAt: now })).toBe(false);
    }
  });

  it("shows the verification step and earlier failed sends for standalone account invitations", async () => {
    mocks.claims.mockResolvedValue([{ ...claim, status: "SENT", claimedAt: null, completedAt: null,
      expiresAt: new Date("2026-12-04"), events: [{ createdAt: claim.createdAt, toStatus: "SEND_FAILED" }] }]);
    const html = renderToStaticMarkup(await InvitationProgressPanel({ billing: false, live: false, now }));
    expect(html).toContain("Awaiting dealer email verification");
    expect(html).not.toContain("Email verification due");
    expect(html).toContain("Email send failed");
  });
});
