import type { DealerBillingOffer, Prisma } from "@prisma/client";
import {
  getOnboardingRippleLink,
  isProductionDealerBillingTarget,
} from "@/lib/dealers/billing/ripple-links";
import { bccFixedOffer, bccSignupOpen } from "@/lib/dealers/billing/fixed-onboarding-terms";
import { history } from "@/lib/dealers/billing/repository";
import { termsSchema } from "@/lib/dealers/billing/types";
import { firstChargeDate } from "@/lib/dealers/billing/schedule";
import { formatPence } from "@/lib/dealers/billing/checkout";
import { db } from "@/lib/db";
import type { NormalizedProviderWebhookEvent as Event } from "./provider-types";
import { parseRippleReference } from "./ripple-reference";
import { runPaymentSerializable } from "./transaction";
import { lockProviderPayment, recordCharge } from "./webhook-subscriptions";
import { datedChargeEnd, rippleDayStart } from "./dated-onboarding-calendar";

type Tx = Prisma.TransactionClient;
type OnboardingLink = NonNullable<ReturnType<typeof getOnboardingRippleLink>>;

function verifySetup(o: DealerBillingOffer, e: Event, link: OnboardingLink) {
  const terms = termsSchema.parse(o.terms);
  const rolling = link.monthsFromSignup > 0;
  if (
    e.type !== "payment.received" ||
    e.recurring !== true ||
    e.amount !== link.setupPence ||
    e.subscriptionAmount !== link.monthlyPence ||
    terms.monthlyPence !== link.monthlyPence ||
    terms.tier !== link.tier ||
    terms.introMonths ||
    terms.freeMonths !== link.monthsFromSignup ||
    (rolling ? (o.mode !== "signup" || terms.id !== link.code || o.fixedEnd !== null) :
      (!["grant", "fixed"].includes(o.mode) || !o.fixedEnd || !link.firstDay)) ||
    !o.rippleCheckoutStartedAt ||
    !e.providerPaymentId ||
    !e.eventTimestamp ||
    Math.floor(+e.eventTimestamp / 1000) < Math.floor(+o.rippleCheckoutStartedAt / 1000) ||
    e.eventTimestamp >= o.expiresAt
  ) {
    throw new Error("Invalid dated Ripple setup");
  }
  const first = rolling ? firstChargeDate(terms, "signup", null, e.eventTimestamp) : rippleDayStart(link.firstDay);
  if (
    +rippleDayStart(e.nextBillingDate) !== +first ||
    (!rolling && +firstChargeDate(terms, "fixed", o.fixedEnd, o.rippleCheckoutStartedAt) !== +first) ||
    e.eventTimestamp >= first
  )
    throw new Error("Ripple first payment day mismatch");
  return first;
}

export async function applyDatedRippleSetup(tx: Tx, o: DealerBillingOffer, e: Event, product: OnboardingLink) {
  if (product.code !== o.rippleLinkCode) throw new Error("Unrecognised dated Ripple link");
  const first = verifySetup(o, e, product);
  if (product.dealerSlug) {
    const dealer = await tx.dealerProfile.findUnique({ where: { id: o.dealerId }, select: { slug: true } });
    if (dealer?.slug !== product.dealerSlug ||
      (product.dealerSlug === bccFixedOffer.dealerSlug && (o.mode !== "fixed" ||
        !bccSignupOpen(e.eventTimestamp!) || !bccSignupOpen(o.rippleCheckoutStartedAt!))))
      throw new Error("Invalid dated Ripple setup");
  }
  const reference = e.providerPaymentId!;
  await lockProviderPayment(tx, reference);
  const existing = await tx.providerPaymentClaim.findUnique({
    where: {
      paymentProvider_providerPaymentId: { paymentProvider: "RIPPLE", providerPaymentId: reference },
    },
  });
  if (o.rippleSignupId) {
    if (o.rippleSignupId === e.signupId && existing?.onboardingSetupOfferId === o.id) return;
    if (product.monthsFromSignup > 0 && o.rippleSignupId === e.signupId && existing?.subscriptionChargeId) {
      const charge = await tx.subscriptionCharge.findUnique({ where: { paymentReference: reference } });
      if (charge?.id === existing.subscriptionChargeId && charge.subscriptionId === "ripple-onboarding-" + o.id &&
          charge.amount === product.setupPence && charge.eventTimestamp.getTime() === o.acceptedAt?.getTime()) return;
    }
    throw new Error("Dated Ripple setup collision");
  }
  if (existing || o.status !== "INVITED") throw new Error("Dated Ripple offer is unavailable");
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${"ripple-signup:" + e.signupId}))::text`;
  if (!o.rippleMerchantReference) throw new Error("Invalid Ripple reference");
  const attempt = await tx.paymentCheckoutAttempt.findUnique({
    where: { merchantReference: o.rippleMerchantReference },
    include: { dealer: { select: { userId: true } }, user: { select: { email: true, disabledAt: true, deletedAt: true } } },
  });
  if (attempt && (attempt.kind !== "DEALER_SUBSCRIPTION" || attempt.environment !== "production" ||
      attempt.dealerId !== o.dealerId || attempt.userId !== attempt.dealer?.userId ||
      attempt.user.disabledAt || attempt.user.deletedAt || attempt.currency !== "gbp" ||
      attempt.productCode !== product.code || attempt.tier !== product.tier || attempt.amountPence !== product.setupPence ||
      !["OPEN","RETURNED","REVIEW"].includes(attempt.status) ||
      +attempt.createdAt !== +o.rippleCheckoutStartedAt! || e.eventTimestamp! > attempt.expiresAt ||
      +e.eventTimestamp! > Date.now() + 5000 || !e.customerEmail ||
      e.customerEmail.trim().toLowerCase() !== o.contact.trim().toLowerCase() ||
      attempt.user.email.trim().toLowerCase() !== o.contact.trim().toLowerCase()))
    throw new Error("Conflicting Ripple setup evidence");
  const conflict = await tx.paymentWebhookInbox.findFirst({
    where: { OR: [
      { minimizedPayload: { path: ["signup_id"], equals: e.signupId! },
        eventType: { in: ["subscription.cancelled", "payment.refunded", "payment.failed", "subscription.paused"] } },
      { paymentReference: reference, eventType: { not: "payment.received" } },
      { merchantReference: null, eventType: "payment.received", linkCode: product.code, recurring: true,
        customerEmailNorm: o.contact?.trim().toLowerCase(), paymentReference: { not: reference },
        eventTimestamp: { gte: new Date(Math.floor(+o.rippleCheckoutStartedAt! / 1000)*1000), lt: o.expiresAt } },
      { merchantReference: o.rippleMerchantReference, eventType: "payment.received", paymentReference: { not: reference } },
    ] }, select: { id: true },
  });
  if (conflict) throw new Error("Conflicting Ripple setup evidence");
  const [usedSignup, listingPayment, priorCharge] = await Promise.all([
    tx.subscription.findUnique({ where: { providerSubscriptionId: e.signupId! }, select: { id: true } }),
    tx.payment.findUnique({ where: { providerPaymentId: reference }, select: { id: true } }),
    tx.subscriptionCharge.findUnique({ where: { paymentReference: reference }, select: { id: true } }),
  ]);
  if (usedSignup || listingPayment || priorCharge) throw new Error("Dated Ripple setup collision");
  if (
    await tx.subscription.findFirst({
      where: {
        dealerId: o.dealerId,
        source: "PAYMENT",
        status: "ACTIVE",
        currentPeriodEnd: { gt: e.eventTimestamp! },
      },
    })
  ) {
    throw new Error("Dealer already has a paid subscription");
  }
  // A dealer can accept a fixed-date offer without a pre-existing manual grant.
  // An administrator may also have extended a grant while checkout was open.
  const laterGrant = await tx.subscription.findFirst({
    where: {
      dealerId: o.dealerId,
      source: "ADMIN_GRANT",
      paymentProvider: "ADMIN",
      status: "ACTIVE",
      revokedAt: null,
      grantEndsAt: { gt: first },
    },
    select: { id: true },
  });
  if (laterGrant) throw new Error("Dealer grant changed before Ripple setup");
  await tx.paymentCheckoutAttempt.updateMany({
    where: { merchantReference: o.rippleMerchantReference, dealerId: o.dealerId, kind: "DEALER_SUBSCRIPTION" },
    data: { status: "CONFIRMED", confirmedAt: new Date() },
  });
  await tx.dealerProfile.update({ where: { id: o.dealerId }, data: { tier: product.tier } });
  if (product.monthsFromSignup > 0) {
    // The £1 signup purchases the introductory period; record it as paid coverage and revenue once.
    const id = "ripple-onboarding-" + o.id;
    await tx.subscription.create({ data: {
      id, dealerId: o.dealerId, providerSubscriptionId: e.signupId!, providerPlanId: product.code,
      source: "PAYMENT", paymentProvider: "RIPPLE", status: "ACTIVE", providerLifecycle: "ACTIVE",
      currentPeriodEnd: first,
    } });
    if (!await recordCharge(id, e, null, tx)) throw new Error("Dated Ripple setup collision");
  } else {
    await tx.providerPaymentClaim.create({ data: {
      paymentProvider: "RIPPLE", providerPaymentId: reference, onboardingSetupOfferId: o.id, source: "VERIFIED_WEBHOOK",
    } });
    // If the independent grant changed while checkout was open, honour the
    // confirmed package immediately through the first full collection.
    const coveringGrant = o.mode === "grant" && await tx.subscription.findFirst({
      where: { dealerId: o.dealerId, source: "ADMIN_GRANT", paymentProvider: "ADMIN", status: "ACTIVE",
        revokedAt: null, grantStartsAt: { lte: e.eventTimestamp! }, grantEndsAt: { gte: o.fixedEnd! } },
      select: { id: true },
    });
    const bridgeStart = coveringGrant ? o.fixedEnd! : e.eventTimestamp!;
    if (bridgeStart < first) await tx.subscription.create({
      data: {
        id: "billing-bridge-ripple-" + o.id,
        dealerId: o.dealerId,
        paymentProvider: "RIPPLE",
        source: "ADMIN_GRANT",
        status: "ACTIVE",
        grantStartsAt: bridgeStart,
        grantEndsAt: first,
        currentPeriodEnd: first,
      },
    });
  }
  await tx.dealerBillingOffer.update({
    where: { id: o.id },
    data: {
      status: "ARRANGED",
      rippleSignupId: e.signupId!,
      acceptedAt: e.eventTimestamp,
      firstDue: first,
      nextDue: first,
      rippleLastEventAt: e.eventTimestamp,
      rippleLastEventType: e.type,
      history: [
        ...history(o.history),
        {
          at: e.eventTimestamp!.toISOString(),
          message: product.monthsFromSignup
            ? "Ripple confirmed the £1 signup payment and first monthly collection date."
            : "Ripple confirmed the 1p card check and first collection date.",
        },
      ],
    },
  });
}

async function recurring(tx: Tx, o: DealerBillingOffer, e: Event, product: OnboardingLink) {
  const at = e.eventTimestamp!;
  if (!o.rippleSignupId || !o.firstDue || !o.rippleLinkCode)
    throw new Error("Awaiting verified Ripple setup");
  const subscriptionId = "ripple-onboarding-" + o.id;
  const existing = await tx.subscription.findUnique({ where: { id: subscriptionId } });
  if (
    existing &&
    (existing.dealerId !== o.dealerId ||
      existing.providerSubscriptionId !== o.rippleSignupId ||
      existing.providerPlanId !== o.rippleLinkCode ||
      existing.paymentProvider !== "RIPPLE" ||
      existing.source !== "PAYMENT")
  ) {
    throw new Error("Dated Ripple subscription collision");
  }
  const current = o.rippleLastEventAt;
  const cancelled = o.status === "CANCELLED";
  if (e.type === "subscription.paused" || e.type === "subscription.resumed") {
    if (cancelled || existing?.providerLifecycle === "CANCELLED" || (current && at < current)) return;
    if ((o.acceptedAt && at < o.acceptedAt) || !["ACTIVE","ARRANGED"].includes(o.status)
      || (e.subscriptionAmount != null && e.subscriptionAmount !== product.monthlyPence))
      throw new Error("Review conflicting Ripple subscription state");
    if (current && +at === +current) {
      if (o.rippleLastEventType === e.type) return;
      throw new Error("Review simultaneous Ripple events");
    }
    const paused = e.type === "subscription.paused";
    if (existing) await tx.subscription.update({where:{id:subscriptionId},data:{
      providerLifecycle:paused ? "PAUSED":"ACTIVE", lastProviderEventAt:at,lastProviderEventType:e.type
    }});
    await tx.dealerBillingOffer.update({where:{id:o.id},data:{
      rippleLastEventAt:at,rippleLastEventType:e.type,
      history:[...history(o.history),{at:at.toISOString(),message:paused ? "Ripple confirmed pause. Verify next collection." : "Ripple confirmed resume. Verify next collection."}]
    }});
    return;
  }
  if (e.type === "payment.succeeded") {
    if (o.rippleLastEventType === "subscription.paused" && (!current || at >= current))
      throw new Error("Collection during a pause requires review");
    if (
      e.amount !== product.monthlyPence ||
      !e.providerPaymentId ||
      (e.subscriptionAmount != null && e.subscriptionAmount !== product.monthlyPence)
    ) {
      throw new Error("Unexpected Ripple monthly collection amount");
    }
    const end = datedChargeEnd(o.firstDue, at, e.nextBillingDate);
    if (cancelled && current && at >= current)
      throw new Error("Payment after cancellation requires review");
    await lockProviderPayment(tx, e.providerPaymentId);
    if (!existing)
      await tx.subscription.create({
        data: {
          id: subscriptionId,
          dealerId: o.dealerId,
          providerSubscriptionId: o.rippleSignupId,
          providerPlanId: o.rippleLinkCode,
          source: "PAYMENT",
          paymentProvider: "RIPPLE",
          status: "INCOMPLETE",
        },
      });
    if (!(await recordCharge(subscriptionId, e, null, tx))) return;
    await tx.subscription.updateMany({
      where: {
        id: "billing-bridge-ripple-" + o.id,
        dealerId: o.dealerId,
        status: "ACTIVE",
        paymentProvider: "RIPPLE",
      },
      data: { status: "CANCELLED", revokedAt: at },
    });
    const paidThrough =
      existing?.currentPeriodEnd && existing.currentPeriodEnd > end ? existing.currentPeriodEnd : end;
    const advance =
      !cancelled &&
      (!current || at > current || (+at === +current && o.rippleLastEventType !== "payment.failed"));
    await tx.subscription.update({
      where: { id: subscriptionId },
      data: {
        currentPeriodEnd: paidThrough,
        status: "ACTIVE",
        cancelAtPeriodEnd: cancelled,
        providerLifecycle: cancelled ? "CANCELLED" : !advance && existing?.providerLifecycle === "PAUSED" ? "PAUSED" : "ACTIVE",
      },
    });
    await tx.dealerBillingOffer.update({
      where: { id: o.id },
      data: {
        paidCount: { increment: 1 },
        ...(advance && {
          status: "ACTIVE",
          nextDue: paidThrough,
          rippleLastEventAt: at,
          rippleLastEventType: e.type,
        }),
        history: [
          ...history(o.history),
          { at: at.toISOString(), message: `Ripple confirmed a ${formatPence(product.monthlyPence)} monthly payment.` },
        ],
      },
    });
    return;
  }
  if (e.type !== "payment.failed" && e.type !== "subscription.cancelled") {
    throw new Error("Unsupported dated Ripple event requires review");
  }
  if (o.acceptedAt && at < o.acceptedAt) throw new Error("Dated Ripple event predates setup");
  // A signup cancellation is terminal, even if a later receipt arrived first.
  if (cancelled || (e.type === "payment.failed" && current && at < current)) return;
  if (e.type === "payment.failed" && (e.amount !== product.monthlyPence || at < o.firstDue))
    throw new Error("Unexpected dated Ripple decline");
  if (current && +current === +at && e.type === o.rippleLastEventType) return;
  const cancel = e.type === "subscription.cancelled";
  if (!cancel || o.mode === "grant") {
    await tx.subscription.updateMany({
      where: { id: "billing-bridge-ripple-" + o.id, dealerId: o.dealerId, paymentProvider: "RIPPLE" },
      data: { status: "CANCELLED", revokedAt: at },
    });
  }
  if (existing) {
    const covered = !!existing.currentPeriodEnd && existing.currentPeriodEnd > at;
    await tx.subscription.update({
      where: { id: subscriptionId },
      data: {
        status: covered ? "ACTIVE" : cancel ? "CANCELLED" : "PAST_DUE",
        cancelAtPeriodEnd: cancel,
        ...(cancel && { providerLifecycle: "CANCELLED" }),
      },
    });
  }
  await tx.dealerBillingOffer.update({
    where: { id: o.id },
    data: {
      status: cancel ? "CANCELLED" : "FAILED",
      ...(cancel && { nextDue: null }),
      rippleLastEventAt: at,
      rippleLastEventType: e.type,
      history: [
        ...history(o.history),
        {
          at: at.toISOString(),
          message: cancel
            ? "Ripple confirmed subscription cancellation."
            : "Ripple declined the monthly payment.",
        },
      ],
    },
  });
}

export async function handleDatedRippleEvent(e: Event): Promise<boolean> {
  const link = getOnboardingRippleLink(e.linkCode);
  const cancellationWithoutCurrency = ["subscription.cancelled","subscription.paused","subscription.resumed"].includes(e.type) && e.currency === null;
  // Explicit ordinary links never enter the onboarding payment flow.
  if (!link && !e.signupId) return false;
  if (!isProductionDealerBillingTarget()) {
    if (link || cancellationWithoutCurrency) throw new Error("Dated Ripple payments require the verified production database");
    return false;
  }
  const bound =
    e.signupId && e.signupId.length <= 255
      ? await db.dealerBillingOffer.findUnique({
          where: { rippleSignupId: e.signupId },
          select: { id: true, rippleLinkCode: true },
        })
      : null;
  if (cancellationWithoutCurrency && !bound) throw new Error("Missing bound Ripple signup for cancellation");
  if (bound && e.linkCode && bound.rippleLinkCode !== e.linkCode)
    throw new Error("Conflicting link for dated Ripple signup");
  if (!link && !bound) {
    // With no explicit link, a new signup cannot safely be attributed to a
    // legacy subscription by email while that payer has dated checkout in flight.
    if (
      !e.linkCode &&
      e.customerEmail &&
      (await db.dealerBillingOffer.findFirst({
        where: {
          status: "INVITED",
          rippleCheckoutStartedAt: { not: null },
          rippleSignupId: null,
          contact: { equals: e.customerEmail.trim(), mode: "insensitive" },
        },
        select: { id: true },
      }))
    )
      throw new Error("Awaiting verified Ripple setup");
    return false;
  }
  if (!e.signupId || e.signupId.length > 255 || !e.eventTimestamp || (e.currency !== "gbp" && !cancellationWithoutCurrency)) {
    throw new Error("Dated Ripple webhook missing signup ID, currency or timestamp");
  }
  const code = link?.code ?? bound?.rippleLinkCode;
  const configured = getOnboardingRippleLink(code);
  if (!configured) throw new Error("Unrecognised dated Ripple link");
  const claims = e.providerReference ? parseRippleReference(e.providerReference, configured.code) : null;
  if (claims && claims.purpose !== "dealer_onboarding") throw new Error("Invalid Ripple reference");
  const offerId = bound?.id ?? claims?.targetId;
  if (!offerId || (!bound && e.type !== "payment.received"))
    throw new Error("Awaiting verified Ripple setup");
  await runPaymentSerializable(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "DealerBillingOffer" WHERE id = ${offerId} FOR UPDATE`;
    const offer = await tx.dealerBillingOffer.findUniqueOrThrow({ where: { id: offerId } });
    if (
      offer.rippleLinkCode !== configured.code ||
      (cancellationWithoutCurrency && offer.rippleSignupId !== e.signupId) ||
      (offer.rippleSignupId && offer.rippleSignupId !== e.signupId) ||
      (claims && (claims.targetId !== offer.id || e.providerReference !== offer.rippleMerchantReference))
    )
      throw new Error("Invalid Ripple reference");
    if (e.type === "payment.received") {
      if (!claims || !link) throw new Error("Invalid Ripple reference for dated setup");
      await applyDatedRippleSetup(tx, offer, e, configured);
    } else if (e.type === "payment.refunded" && !configured.monthsFromSignup && e.amount === 1 && e.providerPaymentId) {
      // The setup penny has its own claim. Its refund neither grants nor removes access.
      const claim = await tx.providerPaymentClaim.findUnique({
        where: { paymentProvider_providerPaymentId: { paymentProvider: "RIPPLE", providerPaymentId: e.providerPaymentId } },
      });
      if (offer.rippleSignupId !== e.signupId || claim?.onboardingSetupOfferId !== offer.id)
        throw new Error("Unmatched dated Ripple card-check refund");
    } else {
      await recurring(tx, offer, e, configured);
    }
  });
  return true;
}
