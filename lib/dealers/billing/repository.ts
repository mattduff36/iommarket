import { lastDelivery } from "./invitation-delivery";
import { onboardingOwnerEmail } from "./contact";
import { bccFixedOffer } from "./fixed-onboarding-terms";
import { excludePreviewPackDealersWhere } from "@/lib/preview-packs/frontend-visibility";
import { db } from "@/lib/db";
import type { DealerBillingOffer, Prisma } from "@prisma/client";
import {
  defaults,
  settingsSchema,
  termsSchema,
  type BillingOffer,
  type BillingDealer,
  type BillingMode,
} from "./types";
import { isStagingOnlyFeatureEnabled } from "@/lib/deployment/environment";
import { isLiveDealerOnboardingEnabled } from "./ripple-links";
export const settingsKey = (productionBilling = isLiveDealerOnboardingEnabled()) =>
  productionBilling
    ? "dealer_billing_live_settings"
    : "dealer_billing_simulation_settings";
export function assertBillingSimulation() {
  if (!isStagingOnlyFeatureEnabled())
    throw new Error("Dealer billing simulation is available only on staging.");
}
export async function loadSettings(productionBilling = isLiveDealerOnboardingEnabled()) {
  const row = await db.siteSetting.findUnique({
    where: { key: settingsKey(productionBilling) },
  });
  if (row) return settingsSchema.parse(row.value);
  if (productionBilling) {
    const continuation = defaults.templates.find(
      (template) => template.id === "continuation",
    )!;
    return {
      ...defaults,
      templates: [continuation],
      defaultTemplate: continuation.id,
      defaultMode: "fixed" as const,
    };
  }
  return defaults;
}
export function history(value: Prisma.JsonValue) {
  return Array.isArray(value)
    ? value.filter(
        (e): e is { at: string; message: string } =>
          !!e &&
          typeof e === "object" &&
          !Array.isArray(e) &&
          typeof e.at === "string" &&
          typeof e.message === "string",
      )
    : [];
}
export function offerView(o: DealerBillingOffer): BillingOffer {
  return {
    id: o.id,
    updatedAt: o.updatedAt?.toISOString(),
    liveCampaign: Boolean(o.rippleLinkCode),
    delivery: lastDelivery(o.history)?.state,
    canCheckDelivery: Boolean(lastDelivery(o.history)?.providerId),
    verificationAfter: o.expiresAt?.toISOString(),
    terms: termsSchema.parse(o.terms),
    mode: o.mode as BillingMode,
    contact: o.contact,
    status: o.status,
    fixedEnd: o.fixedEnd?.toISOString() ?? null,
    firstDue: o.firstDue?.toISOString() ?? null,
    nextDue: o.nextDue?.toISOString() ?? null,
    paidCount: o.paidCount,
    ripplePending:
      o.status === "INVITED" &&
      Boolean(o.rippleCheckoutStartedAt || o.rippleSignupId || o.rippleMerchantReference),
    history: history(o.history),
  };
}
export function currentOffer(dealerId: string) {
  return db.dealerBillingOffer.findFirst({
    where: { dealerId },
    orderBy: { createdAt: "desc" },
  });
}
/** Terminal billing states reflect the current offer only. A later cancelled or revised offer reopens onboarding. */
export function hasConfirmedBillingSetup(offer?: Pick<DealerBillingOffer, "status" | "acceptedAt" | "paidCount" | "rippleSignupId">) {
  if (!offer) return false;
  if (offer.status === "ARRANGED" || offer.status === "ACTIVE") return true;
  return offer.status === "FAILED" && Boolean(offer.acceptedAt || offer.paidCount > 0 || offer.rippleSignupId);
}

export async function loadDealers(): Promise<BillingDealer[]> {
  const now = new Date();
  const rows = await db.dealerProfile.findMany({
    where: {
      AND: [
        excludePreviewPackDealersWhere(),
        { user: { deletedAt: null, role: "DEALER" } },
      ],
    },
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      slug: true,
      isAdminPreview: true,
      user: { select: { email: true, disabledAt: true } },
      tier: true,
      billingContact: { select: { email: true } },
      userId: true,
      onboardingInvites: {
        where: { revokedAt: null, status: { in: ["SENT", "CLAIMING", "FINALIZING_AUTH", "EXPIRED"] } },
        select: { id: true, userId: true, recipientEmailNorm: true },
      },
      billingOffers: { orderBy: { createdAt: "desc" }, take: 1 },
      subscriptions: {
        where: { status: "ACTIVE", revokedAt: null },
        select: {
          source: true,
          paymentProvider: true,
          currentPeriodEnd: true,
          grantStartsAt: true,
          grantEndsAt: true,
          id: true,
        },
      },
    },
  });
  return rows.filter(d => !hasConfirmedBillingSetup(d.billingOffers[0])).map((d) => {
    const grants = d.subscriptions.filter(s =>
      !s.id.startsWith("billing-bridge-") && s.source === "ADMIN_GRANT" &&
      s.grantStartsAt && s.grantStartsAt <= now && s.grantEndsAt && s.grantEndsAt > now,
    );
    const agreedOffer = d.slug === bccFixedOffer.dealerSlug && d.user.email.endsWith(".preview")
      ? { firstDay: bccFixedOffer.firstDay, contact: bccFixedOffer.contact }
      : undefined;
    return {
      id: d.id,
      slug: d.slug,
      name: d.name,
      agreedOffer,
      tier: d.tier,
      accountEmail: d.user.email.endsWith(".preview") ? undefined : d.user.email,
      email: onboardingOwnerEmail({
        userId: d.userId,
        accountEmail: d.user.email,
        agreedContact: agreedOffer?.contact,
        offer: d.billingOffers[0],
        claims: d.onboardingInvites,
        billingEmail: d.billingContact?.email,
      }),
      preview: d.isAdminPreview,
      paused: Boolean(d.user.disabledAt),
      paid: d.subscriptions.some(
        (s) =>
          s.source === "PAYMENT" &&
          !!s.currentPeriodEnd &&
          s.currentPeriodEnd > now,
      ),
      grantEnd: grants.map(s => s.grantEndsAt!.toISOString()).sort().at(-1) ?? null,
      grantDateEditable: grants.length === 1 && grants[0].paymentProvider === "ADMIN",
      offer: d.billingOffers[0] ? offerView(d.billingOffers[0]) : null,
    };
  });
}
