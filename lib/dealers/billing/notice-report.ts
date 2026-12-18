import { createHash } from "node:crypto";
import type { DealerBillingOffer, DealerOnboardingInvite } from "@prisma/client";
import { db } from "@/lib/db";
import { graceKey } from "./grace";
import { onboardingRecipient } from "./contact";
import { lastDelivery } from "./invitation-delivery";
import { firstChargeDate, localBillingDay } from "./schedule";
import { noticeSchedule, noticeStart, type NoticeRow } from "./notice-schedule";
import { reminderFor } from "./reminders";
import { history, offerView } from "./repository";
import { resolveOnboardingRippleLink } from "./ripple-links";
import type { BillingSettings } from "./types";
import { managementKey } from "./membership";

type Claim = Pick<DealerOnboardingInvite, "dealerId" | "recipientEmailNorm" | "status" | "revokedAt">;
export const noticeKey = (key: string) => "dealer-notice-" + createHash("sha256").update(key).digest("hex");

export function dealerNoticePlan(input: {
  dealerId: string;
  slug: string;
  name: string;
  account: string;
  offer: DealerBillingOffer;
  claim: Claim | null;
  grant: Date | null;
  now: Date;
  grace: unknown;
  settings: BillingSettings;
  live: boolean;
}) {
  const { offer, claim, now, settings, live, dealerId, grant } = input;
  const invited = offer.status === "INVITED";
  const delivery = lastDelivery(offer.history);
  if (
    offer.dealerId !== dealerId ||
    (live && !offer.rippleLinkCode) ||
    (!invited && offer.status !== "ARRANGED") ||
    offer.rippleLastEventType === "subscription.paused"
  )
    return [];
  if (
    invited &&
    (offer.rippleCheckoutStartedAt ||
      offer.rippleSignupId ||
      offer.rippleMerchantReference ||
      (delivery && !["accepted", "delivered", "simulated"].includes(delivery.state)) ||
      (live && delivery?.state === "simulated"))
  )
    return [];
  if (
    invited &&
    offer.claimId &&
    (!claim ||
      claim.revokedAt ||
      claim.dealerId !== dealerId ||
      !["SENT", "EXPIRED", "COMPLETED"].includes(claim.status))
  )
    return [];
  const recipient = onboardingRecipient(input.account, offer, claim?.recipientEmailNorm);
  if (!recipient || (invited && claim && recipient.toLowerCase() !== claim.recipientEmailNorm)) return [];
  const view = offerView(offer);
  const first = invited
    ? view.mode !== "signup" && offer.fixedEnd && offer.fixedEnd > now
      ? firstChargeDate(view.terms, view.mode, offer.fixedEnd, now)
      : null
    : offer.firstDue;
  if (
    invited &&
    first &&
    ((grant && first < grant) ||
      (live &&
        resolveOnboardingRippleLink({
          dealerSlug: input.slug,
          terms: view.terms,
          mode: view.mode,
          firstDue: first,
        })?.code !== offer.rippleLinkCode))
  )
    return [];
  if (
    !invited &&
    (!first || !offer.rippleSignupId || first <= now || (offer.nextDue && +first !== +offer.nextDue))
  )
    return [];
  const originalLink = invited && !!claim && claim.status !== "COMPLETED";
  const extension =
    grant &&
    history(offer.history)
      .slice()
      .reverse()
      .find((e) => e.message === "Grant extended. First payment " + grant.toISOString());
  const schedule = noticeSchedule({
    dealerId,
    now,
    grant: invited ? grant : null,
    grace: input.grace,
    first,
    invited,
    created: offer.createdAt,
    version: offer.id + "/" + (grant?.toISOString() ?? offer.fixedEnd?.toISOString() ?? "rolling"),
    extension: extension ? new Date(extension.at) : undefined,
    signupDays:
      settings.signupEmails && (first || view.mode === "signup") ? settings.signupReminderDays : undefined,
    paymentDays: settings.paymentEmails ? settings.paymentReminderDays : undefined,
  });
  return schedule.map((n): NoticeRow => {
    const start = noticeStart(n.kind);
    const at = Date.parse(n.at);
    const enabled = n.kind === "payment" ? settings.paymentEmails : start !== null && start <= at;
    const sent = n.kind === "payment" && at <= +now && !reminderFor(offer, settings, now, true, recipient);
    return {
      ...n,
      dealer: input.name,
      recipient,
      first: first ? localBillingDay(first) : view.mode === "signup" ? "Based on signup" : "Current plans",
      link: originalLink
        ? "Use original invitation"
        : !invited
          ? "Manage subscription"
          : "Review billing offer",
      status: !live
        ? "Preview only"
        : sent
          ? "Already sent"
          : !enabled
            ? "Off"
            : at <= +now
              ? "Due"
              : "Scheduled",
    };
  });
}

export async function loadNoticeReport(settings: BillingSettings, now: Date, live: boolean) {
  const [dealers, controls] = await Promise.all([
    db.dealerProfile.findMany({
      where: {
        isAdminPreview: false,
        user: { role: "DEALER", disabledAt: null, deletedAt: null },
        billingOffers: { some: { status: { in: ["INVITED", "ARRANGED"] } } },
      },
      select: {
        id: true,
        name: true,
        slug: true,
        user: { select: { email: true } },
        billingOffers: { orderBy: { createdAt: "desc" }, take: 1 },
        onboardingInvites: {
          select: { id: true, dealerId: true, recipientEmailNorm: true, status: true, revokedAt: true },
        },
        subscriptions: {
          where: { revokedAt: null, status: { in: ["ACTIVE", "INCOMPLETE", "PAST_DUE"] } },
          select: {
            id: true,
            source: true,
            status: true,
            paymentProvider: true,
            grantStartsAt: true,
            grantEndsAt: true,
            providerLifecycle: true,
          },
        },
      },
    }),
    db.siteSetting.findMany({
      where: {
        OR: [
          { key: graceKey },
          { key: { startsWith: managementKey } },
          { key: { startsWith: "dealer-notice-" } },
        ],
      },
      select: { key: true, value: true },
    }),
  ]);
  const config = new Map(controls.map((row) => [row.key, row.value]));
  const rows = dealers.flatMap((d) => {
    const offer = d.billingOffers[0];
    if (
      !offer ||
      (config.get(managementKey + d.id) as { pending?: unknown } | undefined)?.pending ||
      d.subscriptions.some(
        (s) => s.source === "PAYMENT" && (s.providerLifecycle === "PAUSED" || offer.status === "INVITED"),
      )
    )
      return [];
    const grant = d.subscriptions
      .filter(
        (s) =>
          s.source === "ADMIN_GRANT" &&
          s.status === "ACTIVE" &&
          s.paymentProvider === "ADMIN" &&
          !s.id.startsWith("billing-bridge-") &&
          s.grantStartsAt &&
          s.grantStartsAt <= now &&
          s.grantEndsAt,
      )
      .sort((a, b) => Number(b.grantEndsAt) - Number(a.grantEndsAt))[0];
    return dealerNoticePlan({
      dealerId: d.id,
      name: d.name,
      slug: d.slug,
      account: d.user.email,
      offer,
      claim: d.onboardingInvites.find((c) => c.id === offer.claimId) ?? null,
      grant: grant?.grantEndsAt ?? null,
      now,
      grace: config.get(graceKey),
      settings,
      live,
    });
  });
  return rows
    .map((row) => (config.has(noticeKey(row.key)) ? { ...row, status: "Already sent" as const } : row))
    .sort((a, b) => a.at.localeCompare(b.at));
}
