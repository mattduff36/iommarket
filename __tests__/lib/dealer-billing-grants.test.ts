import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { defaults } from "@/lib/dealers/billing/types";
import { arrange, collect } from "@/lib/dealers/billing/commands";
import { rippleInvitationOffers } from "@/lib/dealers/billing/ripple-offer-catalog";
import {
  grantAdminDealerAccess,
  revokeAdminDealerAccess,
} from "@/lib/dealers/entitlement";

vi.mock("@/lib/deployment/environment", () => ({
  isStagingOnlyFeatureEnabled: () => true,
}));
const dealerId = "review-dealer";
const now = new Date("2026-06-01T12:00:00Z");
describe("commercial offer and manual grant coexistence", () => {
  it("records the simulated signup payment and first subscription payment as distinct charges", async () => {
    const tx = {
      subscription: {
        count: vi.fn().mockResolvedValue(0), findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn(), upsert: vi.fn().mockResolvedValue({ id: "billing-payment-offer" }), updateMany: vi.fn(),
      },
      dealerBillingOffer: { update: vi.fn() },
      dealerProfile: { update: vi.fn() }, subscriptionCharge: { create: vi.fn() },
    };
    const terms = rippleInvitationOffers.find(o => o.code === "BB930FFCDBF14D05")!.terms;
    const invited = { id: "offer", dealerId, status: "INVITED", expiresAt: new Date(+now + 86400000),
      mode: "signup", fixedEnd: null, paidCount: 0, terms, history: [] };
    await arrange(tx as never, invited as never, now);
    const due = new Date("2026-06-30T23:00:00Z");
    expect(tx.subscription.create).toHaveBeenCalledWith({ data: expect.objectContaining({ source: "PAYMENT", currentPeriodEnd: due, providerPlanId: terms.id }) });
    expect(tx.subscriptionCharge.create).toHaveBeenCalledWith({ data: expect.objectContaining({ paymentReference: "sim-setup-offer", amount: 100 }) });
    expect(tx.dealerBillingOffer.update.mock.calls[0][0].data).toMatchObject({ status: "ARRANGED", firstDue: due, nextDue: due });
    expect(tx.dealerBillingOffer.update.mock.calls[0][0].data).not.toHaveProperty("paidCount");
    await collect(tx as never, { ...invited, status: "ARRANGED", firstDue: due, nextDue: due } as never, true, due);
    expect(tx.subscriptionCharge.create).toHaveBeenCalledWith({ data: expect.objectContaining({ paymentReference: "sim-offer-0", amount: 2999 }) });
    expect(tx.dealerBillingOffer.update.mock.calls[1][0].data.paidCount).toBe(1);
  });
  it("keeps the bridge separate and defers the first collection on extension", async () => {
    const tx = {
      $queryRaw: vi.fn(),
      subscription: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn(),
        upsert: vi.fn(),
      },
      dealerBillingOffer: {
        findFirst: vi
          .fn()
          .mockResolvedValue({
            id: "offer",
            terms: defaults.templates[0],
            history: [],
          }),
        update: vi.fn(),
      },
    };
    await grantAdminDealerAccess(tx as unknown as Prisma.TransactionClient, {
      dealerId,
      adminId: "admin",
      durationDays: 5,
      now,
    });
    expect(tx.subscription.findFirst.mock.calls[1][0].where.NOT).toEqual({
      id: { startsWith: "billing-bridge-" },
    });
    const due = new Date("2026-06-06T23:00:00Z");
    expect(tx.dealerBillingOffer.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ firstDue: due, nextDue: due }),
      }),
    );
    expect(tx.subscription.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "billing-bridge-offer" },
        update: expect.objectContaining({ grantEndsAt: due }),
      }),
    );
  });
  it("revokes manual grants without cancelling the simulated arrangement", async () => {
    const tx = { $queryRaw: vi.fn(), subscription: { updateMany: vi.fn() } };
    await revokeAdminDealerAccess(
      tx as unknown as Prisma.TransactionClient,
      dealerId,
      now,
    );
    expect(tx.subscription.updateMany.mock.calls[0][0].where.NOT).toEqual({
      id: { startsWith: "billing-bridge-" },
    });
  });
});
