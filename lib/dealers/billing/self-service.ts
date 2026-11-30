import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { getPaidSubscriptionEntitlementWhere } from "@/lib/dealers/entitlement";
import { assertBillingSimulation, loadSettings } from "./repository";
import { lockDealer, checkPaid, event, OfferError } from "./commands";

export async function continuationGrant(
  dealerId: string,
  tx: Prisma.TransactionClient = db,
) {
  const now = new Date();
  if (
    await tx.subscription.count({
      where: { dealerId, ...getPaidSubscriptionEntitlementWhere(now) },
    })
  )
    return null;
  return tx.subscription.findFirst({
    where: {
      dealerId,
      source: "ADMIN_GRANT",
      status: "ACTIVE",
      revokedAt: null,
      grantStartsAt: { lte: now },
      grantEndsAt: { gt: now },
      NOT: { id: { startsWith: "billing-bridge-" } },
    },
    orderBy: { grantEndsAt: "desc" },
  });
}
export async function prepareContinuation(dealerId: string, userId: string) {
  assertBillingSimulation();
  const settings = await loadSettings(),
    terms = settings.templates.find((t) => t.id === "continuation");
  if (!terms)
    throw new OfferError("Ask iTrader for a personalised invitation.");
  return db.$transaction(async (tx) => {
    const d = await lockDealer(tx, dealerId);
    if (d.userId !== userId) throw new OfferError("Use your dealer account.");
    if (await tx.dealerBillingOffer.count({ where: { dealerId } })) return;
    await checkPaid(tx, dealerId, new Date());
    const grant = await continuationGrant(dealerId, tx);
    if (!grant?.grantEndsAt)
      throw new OfferError("No active grant is available to continue.");
    const billingContact = await tx.dealerBillingContact.findUnique({ where: { dealerId } });
    await tx.dealerBillingOffer.create({
      data: {
        dealerId,
        createdBy: userId,
        contact: billingContact?.email ?? d.user.email,
        status: "INVITED",
        terms,
        mode: "grant",
        fixedEnd: grant.grantEndsAt,
        expiresAt: grant.grantEndsAt,
        history: [
          event("Dealer requested continuation of the existing grant."),
        ],
      },
    });
  });
}
