import {
  dealerBillingAvailable,
  isLiveDealerOnboardingEnabled,
  resolveOnboardingRippleLink,
} from "./ripple-links";
import { bccFixedOffer, bccSignupOpen, isBccFixedOffer } from "./fixed-onboarding-terms";
import { invitationSchedule, offerAvailability, rippleInvitationOffers } from "./ripple-offer-catalog";
import { rippleDayStart } from "@/lib/payments/dated-onboarding-calendar";
import { rollingPackage } from "./ripple-package-register";

import { liveBillingCampaign, stagingBillingCampaign } from "./campaign";
import { Prisma, type DealerBillingOffer } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { deliveryEvent } from "./invitation-delivery";
import { db } from "@/lib/db";
import { z } from "zod";
import { history } from "./repository";
import {
  billingDate,
  billingInvitationExpiry,
  firstChargeDate,
  localBillingDay,
  priceAt,
} from "./schedule";
import { termsSchema, type BillingMode } from "./types";
import { RIPPLE_CANONICAL_PRODUCTS } from "@/lib/payments/ripple-config";
import {
  createOnboardingToken,
  hashOnboardingToken,
} from "@/lib/dealers/onboarding/tokens";
import { isPlaceholderAuthUserId } from "@/lib/listings/sample-visibility";
import { isPreviewSystemAuthUserId } from "@/lib/preview-packs/safety";
import { findAuthUserByEmail } from "@/lib/dealers/onboarding/auth-admin";
import { LIVE_ONBOARDING_STATUSES } from "@/lib/dealers/onboarding/statuses";

type Tx = Prisma.TransactionClient;
export class OfferError extends Error {
  constructor(readonly publicMessage: string) {
    super(publicMessage);
  }
}
function reject(message: string): never {
  throw new OfferError(message);
}
export function event(message: string, at = new Date()) {
  return { at: at.toISOString(), message };
}
export async function lockDealer(tx: Tx, id: string, allowPausedHold = false) {
  await tx.$queryRaw`SELECT id FROM "DealerProfile" WHERE id = ${id} FOR UPDATE`;
  const d = await tx.dealerProfile.findUnique({
    where: { id },
    include: { user: true },
  });
  if (
    !d ||
    d.isAdminPreview ||
    d.user.role !== "DEALER" ||
    (d.user.disabledAt && !allowPausedHold) ||
    d.user.deletedAt ||
    isPlaceholderAuthUserId(d.user.authUserId) ||
    isPreviewSystemAuthUserId(d.user.authUserId)
  )
    reject("Prepare an active dealer account before issuing an offer.");
  return d;
}
export async function endOfGrant(tx: Tx, dealerId: string, now: Date) {
  const grant = await tx.subscription.findFirst({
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
  return grant?.grantEndsAt ?? null;
}
export async function checkPaid(tx: Tx, dealerId: string, now: Date) {
  if (
    await tx.subscription.count({
      where: {
        dealerId,
        source: "PAYMENT",
        OR:[{status:"ACTIVE",currentPeriodEnd:{gt:now}},{providerLifecycle:"PAUSED"}],
      },
    })
  )
    reject("This dealer already has a paid subscription.");
}
export function editableClaim(
  id: string,
  now: Date,
): Prisma.DealerOnboardingInviteWhereInput {
  return {
    id,
    status: { in: ["SENT", "SEND_FAILED", "EXPIRED", "CLAIMING"] },
    OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
  };
}

export async function revokeClaim(tx: Tx, o: DealerBillingOffer) {
  if (!o.claimId) return;
  const invite = await tx.dealerOnboardingInvite.findUnique({
    where: { id: o.claimId },
  });
  if (invite?.status === "COMPLETED" || invite?.status === "REVOKED") return;
  const now = new Date();
  const revoked = await tx.dealerOnboardingInvite.updateMany({
    where: editableClaim(o.claimId, now),
    data: {
      status: "REVOKED",
      revokedAt: now,
      leaseToken: null,
      leaseExpiresAt: null,
    },
  });
  if (!revoked.count) reject("Account activation is in progress.");
}
export async function issueOffer(data: FormData, adminId: string) {
  if (!dealerBillingAvailable(String(data.get("dealerId"))))
    reject("Dealer onboarding billing is unavailable.");
  const live = isLiveDealerOnboardingEnabled(process.env, String(data.get("dealerId")));
  const dealerId = String(data.get("dealerId")),
    now = new Date();
  const selected = rippleInvitationOffers.find(offer => offer.code === data.get("packageCode"));
  if (data.has("packageCode") && !selected?.firstDay && !selected?.monthsFromSignup)
    reject("Choose a Ripple onboarding subscription for this invitation.");
  const terms = selected?.terms ?? termsSchema.parse(JSON.parse(String(data.get("terms"))));
  const requestedMode = selected ? (selected.monthsFromSignup ? "signup" : "fixed") : z.enum(["signup", "fixed", "grant"]).parse(data.get("mode"));
  const draft = data.get("op") === "save-draft";
  const ownerContact = draft && data.get("ownerEmail") === "" ? "" : z
    .string()
    .trim()
    .email()
    .parse(data.get("ownerEmail"))
    .toLowerCase();
  const contact = ownerContact;
  if (data.has("contact") && String(data.get("contact")).trim().toLowerCase()!==contact)
    reject("Check the account owner email.");
  const prepared = await db.dealerProfile.findUnique({
    where: { id: dealerId },
    select: { user: { select: { email: true, authUserId: true } } },
  });
  if (contact.endsWith(".preview")) reject("Check the account owner email.");
  if (ownerContact && prepared && prepared.user.email.toLowerCase() !== ownerContact) {
    const ownerAuth = await findAuthUserByEmail(ownerContact);
    if (ownerAuth && ownerAuth.id !== prepared.user.authUserId)
      reject("Choose a unique owner email for account activation.");
  }
  return db.$transaction(async (tx) => {
    const dealer = await lockDealer(tx, dealerId);
    await checkPaid(tx, dealerId, now);
    const account = dealer.user.email.endsWith(".preview") ? "" : dealer.user.email;
    const changed = account.toLowerCase() !== contact;
    if ((data.has("expectedAccountEmail") && data.get("expectedAccountEmail") !== account) ||
        (account && changed && (!contact || !data.has("expectedAccountEmail"))) ||
        (changed && (prepared?.user.email !== dealer.user.email || prepared.user.authUserId !== dealer.user.authUserId)))
      reject("Check the account owner email.");
    const selection = account ? { onboardingOwner: { account, contact } } : {};
    const old = await tx.dealerBillingOffer.findFirst({
      where: { dealerId },
      orderBy: { createdAt: "desc" },
    });
    const grant = await endOfGrant(tx, dealerId, now);
    const selectedFirst = selected?.firstDay ? rippleDayStart(selected.firstDay) : null;
    let mode = requestedMode;
    if (selected) {
      if ((grant?.toISOString() ?? "") !== data.get("expectedGrantEnd"))
        reject("The free grant changed. Refresh the dealer and review the offer again.");
      const fixedAccount = dealer.slug === bccFixedOffer.dealerSlug && dealer.user.email.endsWith(".preview");
      if ((old?.id ?? "") !== String(data.get("expectedOfferId") ?? ""))
        reject("The dealer’s offer changed. Refresh the dealer and review the invitation again.");
      const unavailable = offerAvailability(selected, dealer.slug, grant, fixedAccount, now);
      if (unavailable) reject(unavailable);
      mode = invitationSchedule(selected, grant, now).mode;
    }
    if (!live && old?.rippleLinkCode && ["DRAFT","INVITED","ARRANGED","ACTIVE"].includes(old.status))
      reject("Live campaigns are read only on staging.");
    if (old?.status === "DRAFT" && old.updatedAt &&
        old.updatedAt.toISOString() !== data.get("expectedUpdatedAt"))
      reject("Another admin updated this draft. Refresh and review the latest version.");
    const editing = old?.status === "DRAFT";
    if (editing && (old.claimId || old.rippleMerchantReference || old.rippleCheckoutStartedAt || old.rippleSignupId ||
        old.acceptedAt || old.paidCount || (!live && old.rippleLinkCode))) {
      reject("Check the existing draft and billing environment before making changes.");
    }
    if (draft && old && !editing && !["CANCELLED", "WITHDRAWN"].includes(old.status))
      reject("Only an unsent draft can be updated.");
    if (old?.status === "INVITED" && Boolean(old.rippleLinkCode) !== live)
      reject("This invitation belongs to a different billing environment.");
    if (
      old?.status === "INVITED" &&
      (old.rippleCheckoutStartedAt || old.rippleSignupId)
    )
      reject(
        "This dealer has already opened Ripple checkout. Reconcile the arrangement before replacing it.",
      );
    if (old?.status === "ON_HOLD")
      reject("Resume dealer outreach before issuing an invitation.");
    if (old && ["ARRANGED", "ACTIVE", "FAILED"].includes(old.status))
      reject("This dealer already accepted an offer.");
    if (!draft && old && ["INVITED", "DRAFT"].includes(old.status)) {
      if (old.status === "INVITED") await revokeClaim(tx, old);
      await tx.dealerBillingOffer.update({
        where: { id: old.id },
        data: {
          status: "WITHDRAWN",
          history: [
            ...history(old.history),
            event("Replaced by a revised invitation."),
          ],
        },
      });
    }
    const end =
      mode === "grant"
        ? grant
        : mode === "fixed"
          ? selectedFirst ?? z.coerce.date().parse(data.get("fixedEnd"))
          : null;
    const first = firstChargeDate(terms, mode, end, now);
    const agreed = dealer.slug === bccFixedOffer.dealerSlug &&
      (dealer.user.email.endsWith(".preview") || isBccFixedOffer(dealer.slug, first) ||
        (old && ["INVITED", "DRAFT"].includes(old.status) && isBccFixedOffer(dealer.slug, old.fixedEnd)));
    if (draft && !selected && !agreed) reject("Choose a registered invitation offer for this draft.");
    const liveLink =
      (live || agreed || selected) && (mode !== "signup" || selected?.monthsFromSignup)
        ? resolveOnboardingRippleLink({
            dealerSlug: dealer.slug,
            terms,
            firstDue: first,
            mode,
          })
        : null;
    if (selected && liveLink?.code !== selected.code)
      reject("Choose the registered Ripple payment link for this dealer and first payment date.");
    if (agreed && (!bccSignupOpen(now) || mode !== "fixed" ||
        !isBccFixedOffer(dealer.slug, end) || !contact))
      reject("Check this dealer’s signup deadline, contact and payment date.");
    if ((live || agreed) && !liveLink)
      reject(
        "No approved Ripple link matches this dealer, price and first payment date. Check the offer before sending.",
      );
    if (grant && first < grant)
      reject("The first payment must honour the existing grant.");
    const expiresAt = agreed && draft ? new Date(bccFixedOffer.signupEnds) : billingInvitationExpiry(now, end);
    let claimId: string | null = null,
      claimPath = "/dealer/billing-offer";
    if (ownerContact && changed) {
      const owner = ownerContact;
      if (
        await tx.user.count({
          where: {
            email: { equals: owner, mode: "insensitive" },
            NOT: { id: dealer.userId },
          },
        })
      )
        reject(
          "Choose a unique account owner email.",
        );
      if (
        await tx.dealerOnboardingInvite.count({
          where: { OR:[{dealerId},{recipientEmailNorm:owner}], status: { in: [...LIVE_ONBOARDING_STATUSES,"EXPIRED"] } },
        })
      )
        reject("Resolve the existing account invitation first.");
    }
    if (draft) {
      const values = {
        rippleLinkCode: live ? liveLink!.code : null, terms, contact, mode, fixedEnd: end, expiresAt,
        firstDue: null, nextDue: null,
        history: [
          ...(editing ? history(old.history) : []),
          { ...event((editing ? "Draft updated" : "Draft created") + " for " + terms.name + ".", now), ...selection },
        ],
      };
      if (editing) {
        await tx.dealerBillingOffer.update({ where: { id: old.id }, data: values });
      } else {
        await tx.dealerBillingOffer.create({ data: {
          ...values, dealerId, createdBy: adminId, status: "DRAFT",
        } });
      }
      return { draft: true as const };
    }
    if (dealer.user.email.endsWith(".preview")) {
      const owner = ownerContact;
      const campaign = await tx.dealerPromotionCampaign.upsert({
        where: { key: live ? liveBillingCampaign : stagingBillingCampaign },
        update: {},
        create: {
          key: live ? liveBillingCampaign : stagingBillingCampaign,
          timezone: "Europe/Isle_of_Man",
          startsAt: now,
          endsAt: expiresAt,
          tier: "PRO",
          createdByAdminId: adminId,
        },
      });
      const token = createOnboardingToken();
      const invite = await tx.dealerOnboardingInvite.create({
        data: {
          dealerId,
          userId: dealer.userId,
          targetAuthUserId: dealer.user.authUserId,
          originalEmail: dealer.user.email,
          recipientEmailNorm: owner,
          tokenHash: hashOnboardingToken(token),
          campaignId: campaign.id,
          status: "SENT",
          expiresAt,
          campaignStartsAt: now,
          campaignEndsAt: first,
          campaignTier: terms.tier,
          sentAt: now,
          createdByAdminId: adminId,
        },
      });
      claimId = invite.id;
      claimPath = "/dealer/onboarding/claim?token=" + encodeURIComponent(token);
    }
    const jobId = randomUUID();
    const issued = await tx.dealerBillingOffer.create({
      data: {
        dealerId,
        createdBy: adminId,
        claimId,
        rippleLinkCode: live ? liveLink?.code ?? null : null,
        terms,
        contact,
        mode,
        fixedEnd: end,
        expiresAt,
        status: "INVITED",
        history: [
          { ...event("Invitation prepared for " + contact + (live ? "." : " (simulated).")), ...selection },
          deliveryEvent(jobId, live ? "queued" : "simulated"),
        ],
      },
    });
    return {
      draft: false as const,
      jobId, offerId: issued?.id, dealerId,
      claimPath,
      dealerName: dealer.name,
      terms,
      mode,
      fixedEnd: end,
      expiresAt,
      recipient: claimId ? ownerContact : contact,
    };
  });
}
export async function arrange(tx: Tx, o: DealerBillingOffer, now: Date) {
  if (o.rippleLinkCode) reject("Use the Ripple checkout for this offer.");
  if (o.status !== "INVITED")
    reject("This invitation is no longer available. Request a new one.");
  await checkPaid(tx, o.dealerId, now);
  const previousBridge = await tx.subscription.findFirst({
    where: {
      dealerId: o.dealerId,
      source: "ADMIN_GRANT",
      paymentProvider: "DEV",
      id: { startsWith: "billing-bridge-" },
      status: "ACTIVE",
    },
  });
  const grant = await endOfGrant(tx, o.dealerId, now);
  if (o.mode === "grant" && grant?.getTime() !== o.fixedEnd?.getTime())
    reject("Your grant changed. Ask for an updated invitation.");
  const terms = termsSchema.parse(o.terms);
  const due = firstChargeDate(terms, o.mode as BillingMode, o.fixedEnd, now);
  if (previousBridge?.grantEndsAt && previousBridge.grantEndsAt > due)
    reject(
      "Your existing free access runs past this payment date. Ask for an updated invitation.",
    );
  if (previousBridge)
    await tx.subscription.update({
      where: { id: previousBridge.id },
      data: { status: "CANCELLED", revokedAt: now },
    });
  if (grant && grant > due)
    reject("Your grant changed. Ask for an updated invitation.");
  await tx.dealerProfile.update({
    where: { id: o.dealerId },
    data: { tier: terms.tier },
  });
  const arranged = await tx.dealerBillingOffer.update({
    where: { id: o.id },
    data: {
      status: "ARRANGED",
      acceptedAt: now,
      firstDue: due,
      nextDue: due,
      history: [
        ...history(o.history),
        event("Dealer accepted the terms and arranged simulated billing.", now),
      ],
    },
  });
  if (due <= now) {
    await collect(tx, arranged, true, now);
    return;
  }
  const rolling = rollingPackage(terms.id);
  if (rolling) {
    const subscriptionId = "billing-payment-" + o.id;
    await tx.subscription.create({ data: {
      id: subscriptionId, dealerId: o.dealerId, paymentProvider: "DEV", source: "PAYMENT",
      status: "ACTIVE", providerPlanId: rolling.code, currentPeriodEnd: due,
    } });
    await tx.subscriptionCharge.create({ data: {
      subscriptionId, paymentReference: "sim-setup-" + o.id, amount: rolling.setupPence,
      currency: "gbp", eventTimestamp: now,
    } });
    return;
  }
  await tx.subscription.create({
    data: {
      id: "billing-bridge-" + o.id,
      dealerId: o.dealerId,
      paymentProvider: "DEV",
      source: "ADMIN_GRANT",
      status: "ACTIVE",
      grantStartsAt: now,
      grantEndsAt: due,
      currentPeriodEnd: due,
    },
  });
}
export async function collect(
  tx: Tx,
  o: DealerBillingOffer,
  success: boolean,
  now: Date,
) {
  if (
    o.rippleLinkCode ||
    !o.firstDue ||
    !o.nextDue ||
    !["ARRANGED", "ACTIVE", "FAILED"].includes(o.status)
  )
    reject("No scheduled collection is available.");
  const terms = termsSchema.parse(o.terms);
  const amount = priceAt(terms, o.paidCount);
  const next = billingDate(o.firstDue, o.paidCount + 1);
  const subscriptionId = "billing-payment-" + o.id;
  // The admin simulator may advance the billing cycle; preserve the original admin grant.
  await tx.subscription.updateMany({
    where: { id: "billing-bridge-" + o.id },
    data: { revokedAt: now, status: "CANCELLED" },
  });
  const status = success ? "ACTIVE" : "PAST_DUE";
  const subscription = await tx.subscription.upsert({
    where: { id: subscriptionId },
    create: {
      id: subscriptionId,
      dealerId: o.dealerId,
      paymentProvider: "DEV",
      source: "PAYMENT",
      status,
      currentPeriodEnd: success ? next : now,
      providerPlanId:
        RIPPLE_CANONICAL_PRODUCTS[terms.tier === "PRO" ? "pro" : "starter"]
          .code,
    },
    update: { status, currentPeriodEnd: success ? next : now },
  });
  if (success)
    await tx.subscriptionCharge.create({
      data: {
        subscriptionId: subscription.id,
        paymentReference: "sim-" + o.id + "-" + o.paidCount,
        amount,
        currency: "gbp",
        eventTimestamp: o.nextDue,
      },
    });
  await tx.dealerBillingOffer.update({
    where: { id: o.id },
    data: {
      status: success ? "ACTIVE" : "FAILED",
      paidCount: o.paidCount + (success ? 1 : 0),
      nextDue: success ? next : o.nextDue,
      history: [
        ...history(o.history),
        event(
          "Simulated " +
            (success ? "collection" : "failure") +
            " of £" +
            (amount / 100).toFixed(2) +
            " for " +
            localBillingDay(o.nextDue),
          now,
        ),
      ],
    },
  });
}
