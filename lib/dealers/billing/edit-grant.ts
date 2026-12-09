import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { logAdminAction } from "@/lib/admin/audit";
import { checkPaid, OfferError } from "./commands";
import { grantEndAfterDay } from "./grant-dates";

// The caller holds the dealer row lock used by the invitation and checkout actions.
export async function editGrantEnd(
  tx: Prisma.TransactionClient, dealerId: string, adminId: string, form: FormData, now: Date,
) {
  const date = z.iso.date().safeParse(form.get("lastDay"));
  if (!date.success) throw new OfferError("Enter a valid last day of free access.");
  const endsAt = grantEndAfterDay(date.data);
  if (endsAt <= now) throw new OfferError("Choose today or a later day for the grant to end.");
  await checkPaid(tx, dealerId, now);
  const offer = await tx.dealerBillingOffer.findFirst({
    where: { dealerId }, orderBy: { createdAt: "desc" }, select: { status: true },
  });
  if (offer && !["DRAFT", "WITHDRAWN", "CANCELLED", "ON_HOLD"].includes(offer.status))
    throw new OfferError("Resolve the current billing invitation or arrangement before changing this grant.");

  const active = {
    dealerId, source: "ADMIN_GRANT", status: "ACTIVE", revokedAt: null,
    grantStartsAt: { lte: now }, grantEndsAt: { gt: now }, NOT: { id: { startsWith: "billing-bridge-" } },
  } satisfies Prisma.SubscriptionWhereInput;
  const grants = await tx.subscription.findMany({
    where: active, select: { id: true, paymentProvider: true, grantEndsAt: true }, take: 2,
  });
  const grant = grants[0];
  if (grants.length !== 1 || grant.paymentProvider !== "ADMIN" || !grant.grantEndsAt)
    throw new OfferError("A single active manual grant is required to change its end date.");
  const stale = "The grant changed. Refresh the dealer record and check the new date.";
  if (grant.grantEndsAt.toISOString() !== form.get("expectedEnd")) throw new OfferError(stale);
  const updated = await tx.subscription.updateMany({
    where: { ...active, id: grant.id, paymentProvider: "ADMIN", grantEndsAt: grant.grantEndsAt },
    data: { grantEndsAt: endsAt, currentPeriodEnd: endsAt },
  });
  if (updated.count !== 1) throw new OfferError(stale);
  await logAdminAction({
    adminId, action: "EDIT_DEALER_GRANT_END", entityType: "Subscription", entityId: grant.id,
    details: { dealerId, previousEndsAt: grant.grantEndsAt.toISOString(), endsAt: endsAt.toISOString() },
  }, tx);
}
