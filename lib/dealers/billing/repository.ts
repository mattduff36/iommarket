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
export const settingsKey = "dealer_billing_simulation_settings";
export function assertBillingSimulation() {
  if (!isStagingOnlyFeatureEnabled())
    throw new Error("Dealer billing simulation is available only on staging.");
}
export async function loadSettings() {
  const row = await db.siteSetting.findUnique({ where: { key: settingsKey } });
  return row ? settingsSchema.parse(row.value) : defaults;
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
    terms: termsSchema.parse(o.terms),
    mode: o.mode as BillingMode,
    contact: o.contact,
    status: o.status,
    fixedEnd: o.fixedEnd?.toISOString() ?? null,
    firstDue: o.firstDue?.toISOString() ?? null,
    nextDue: o.nextDue?.toISOString() ?? null,
    paidCount: o.paidCount,
    history: history(o.history),
  };
}
export function currentOffer(dealerId: string) {
  return db.dealerBillingOffer.findFirst({
    where: { dealerId },
    orderBy: { createdAt: "desc" },
  });
}
export async function loadDealers(): Promise<BillingDealer[]> {
  const now = new Date();
  const rows = await db.dealerProfile.findMany({
    where: { AND: [excludePreviewPackDealersWhere(), { user: { deletedAt: null, role: "DEALER" } }] },
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      isAdminPreview: true,
      user: { select: { email: true, disabledAt: true } },
      tier: true,
      billingContact: { select: { email: true } },
      correspondenceSettings: { select: { verifiedEmail: true } },
      billingOffers: { orderBy: { createdAt: "desc" }, take: 1 },
      subscriptions: {
        where: { status: "ACTIVE", revokedAt: null },
        select: {
          source: true,
          currentPeriodEnd: true,
          grantStartsAt: true,
          grantEndsAt: true,
          id: true,
        },
      },
    },
  });
  return rows.map((d) => ({
    id: d.id,
    name: d.name,
    tier: d.tier,
    email: d.billingContact?.email ||
      d.billingOffers[0]?.contact ||
      d.correspondenceSettings?.verifiedEmail ||
      (d.user.email.endsWith(".preview") ? "" : d.user.email),
    preview: d.isAdminPreview,
    paused: Boolean(d.user.disabledAt),
    paid: d.subscriptions.some(
      (s) =>
        s.source === "PAYMENT" &&
        !!s.currentPeriodEnd &&
        s.currentPeriodEnd > now,
    ),
    grantEnd:
      d.subscriptions
        .filter(
          (s) =>
            !s.id.startsWith("billing-bridge-") &&
            s.source === "ADMIN_GRANT" &&
            s.grantStartsAt &&
            s.grantStartsAt <= now &&
            s.grantEndsAt &&
            s.grantEndsAt > now,
        )
        .map((s) => s.grantEndsAt!.toISOString())
        .sort()
        .at(-1) ?? null,
    offer: d.billingOffers[0] ? offerView(d.billingOffers[0]) : null,
  }));
}
