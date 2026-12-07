import {
  dealerBillingAvailable,
  isLiveDealerOnboardingEnabled,
  resolveOnboardingRippleLink,
} from "./ripple-links";
import { bccFixedOffer, isBccFixedOffer } from "./fixed-onboarding-terms";
import { firstChargeDate, billingInvitationExpiry } from "./schedule";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { getPaidSubscriptionEntitlementWhere } from "@/lib/dealers/entitlement";
import { loadSettings } from "./repository";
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
  if (!dealerBillingAvailable())
    throw new OfferError("Dealer onboarding billing is unavailable.");
  const settings = await loadSettings(),
    terms = settings.templates.find((t) => t.id === "continuation");
  if (!terms)
    throw new OfferError("Ask iTrader for a personalised invitation.");
  return db.$transaction(async (tx) => {
    const d = await lockDealer(tx, dealerId);
    if (d.userId !== userId) throw new OfferError("Use your dealer account.");
    if (await tx.dealerBillingOffer.count({ where: { dealerId } })) return;
    if (d.slug === bccFixedOffer.dealerSlug && d.user.email.endsWith(".preview"))
      throw new OfferError("Ask iTrader for your agreed fixed-date invitation.");
    await checkPaid(tx, dealerId, new Date());
    const grant = await continuationGrant(dealerId, tx);
    if (!grant?.grantEndsAt)
      throw new OfferError("No active grant is available to continue.");
    const now = new Date();
    const firstDue = firstChargeDate(terms, "grant", grant.grantEndsAt, now);
    if (isBccFixedOffer(d.slug, firstDue)) throw new OfferError("This reserved payment date requires the agreed fixed-date invitation.");
    const live = isLiveDealerOnboardingEnabled();
    const link = live
      ? resolveOnboardingRippleLink({ dealerSlug: d.slug, firstDue, terms })
      : null;
    if (live && !link)
      throw new OfferError(
        "Ask iTrader for an approved payment link for your grant end date.",
      );
    const billingContact = await tx.dealerBillingContact.findUnique({
      where: { dealerId },
    });
    await tx.dealerBillingOffer.create({
      data: {
        dealerId,
        createdBy: userId,
        contact: billingContact?.email ?? d.user.email,
        status: "INVITED",
        rippleLinkCode: link?.code ?? null,
        terms,
        mode: "grant",
        fixedEnd: grant.grantEndsAt,
        expiresAt: billingInvitationExpiry(now, grant.grantEndsAt),
        history: [
          event("Dealer requested continuation of the existing grant."),
        ],
      },
    });
  });
}
