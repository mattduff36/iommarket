import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { defaults } from "@/lib/dealers/billing/types";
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
