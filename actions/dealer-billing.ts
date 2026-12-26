"use server";

import { deliveryEvent } from "@/lib/dealers/billing/invitation-delivery";
import { checkInvitationDelivery, dispatchInvitation, queueResend } from "@/lib/dealers/billing/invitation-outbox";
import { dealerBillingEmail } from "@/lib/email/dealer-billing";
import { billingEmailUrl, deliverBillingEmail } from "@/lib/dealers/billing/delivery";
import { dealerBillingAvailable, isLiveDealerOnboardingEnabled, resolveOnboardingRippleLink } from "@/lib/dealers/billing/ripple-links";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { AuthenticationRequiredError, requireRole } from "@/lib/auth";
import { db } from "@/lib/db";
import { z } from "zod";
import {
  arrange,
  checkPaid,
  collect,
  event,
  issueOffer,
  lockDealer,
  OfferError,
  revokeClaim,
  editableClaim,
} from "@/lib/dealers/billing/commands";
import {
  assertBillingSimulation,
  currentOffer,
  history,
  settingsKey,
  loadSettings,
} from "@/lib/dealers/billing/repository";
import { settingsSchema } from "@/lib/dealers/billing/types";
import {
  createOnboardingToken,
  hashOnboardingToken,
} from "@/lib/dealers/onboarding/tokens";
import { updateOutreachHold } from "@/lib/dealers/billing/outreach-hold";
import { editGrantEnd } from "@/lib/dealers/billing/edit-grant";
import { effectiveBillingContact, onboardingRecipient } from "@/lib/dealers/billing/contact";
import { prepareContinuation } from "@/lib/dealers/billing/self-service";
import { bccFixedOffer, bccSignupOpen, isBccFixedOffer } from "@/lib/dealers/billing/fixed-onboarding-terms";
import { billingInvitationExpiry } from "@/lib/dealers/billing/schedule";
import { sendLiveBillingReminder } from "@/lib/dealers/billing/live-reminders";
import { reminderFor } from "@/lib/dealers/billing/reminders";

function refresh() {
  for (const path of [
    "/admin/dealer-onboarding",
    "/dealer/billing-offer",
    "/dealer/dashboard",
    "/dealer/subscription",
    "/dealer/subscribe",
  ])
    revalidatePath(path);
}
function message(error: unknown) {
  if (error instanceof OfferError) return error.publicMessage;
  if (error instanceof z.ZodError || error instanceof SyntaxError)
    return "Check the offer values, dates and email addresses.";
  return "This action could not be completed. Refresh and check the current offer.";
}
export async function adminBilling(
  form: FormData,
): Promise<{ error?: string; claimPath?: string }> {
  const admin = await requireRole("ADMIN");
  const op = String(form.get("op"));
  const scope = op === "settings" ? undefined : String(form.get("dealerId") ?? "");
  if (!dealerBillingAvailable(scope)) return { error: "Dealer onboarding billing is unavailable." };
  const live = isLiveDealerOnboardingEnabled(process.env, scope);
  if (live && (op === "collect" || op === "fail")) return {error:"Live collections are handled by Ripple."};
  try {
    if (op === "settings") {
      const settings = settingsSchema.parse(
        JSON.parse(String(form.get("settings"))),
      );
      if (live && (settings.defaultMode !== "fixed" || settings.templates.some(t => t.tier !== "PRO" || t.monthlyPence !== 4999 || t.introMonths || t.freeMonths))) {
        throw new OfferError("Live invitations require fixed dates and Dealer Pro at £49.99 monthly.");
      }
      await db.siteSetting.upsert({
        where: { key: settingsKey() },
        create: { key: settingsKey(), value: settings },
        update: { value: settings },
      });
    } else if (op === "issue" || op === "save-draft") {
      const result = await issueOffer(form, admin.id);
      refresh();
      if (result.draft) return {};
      if (!live) return {claimPath:result.claimPath};
      const outcome = await dispatchInvitation(result);
      refresh();
      return outcome;
    } else {
      const dealerId = String(form.get("dealerId")),
        id = String(form.get("offerId"));
      if (live && op === "check-delivery") {
        await checkInvitationDelivery(dealerId,id);
        refresh();
        return {};
      }
      if (live && op === "resend") {
        const queued = await queueResend(dealerId,id,String(form.get("expectedUpdatedAt")));
        const outcome = await dispatchInvitation(queued);
        refresh();
        return outcome;
      }
      const settings = await loadSettings(live);
      if (live && op === "remind") {
        if (!await sendLiveBillingReminder(dealerId,id,settings)) throw new OfferError("No reminder is due under the current settings.");
        refresh();
        return {};
      }
      const result = await db.$transaction(async (tx) => {
        const dealer = await lockDealer(
          tx,
          dealerId,
          op === "hold" || op === "resume",
        );
        if (!live && await tx.dealerBillingOffer.findFirst({where:{dealerId,rippleLinkCode:{not:null},status:{in:["INVITED","ARRANGED","ACTIVE"]}}}))
          throw new OfferError("Live campaigns are read only on staging.");
        if (op === "edit-grant") {
          await editGrantEnd(tx, dealerId, admin.id, form, new Date());
          return {};
        }
        if (op === "contact") {
          await checkPaid(tx, dealerId, new Date());
          const email = z.string().trim().email().max(254).parse(form.get("email")).toLowerCase();
          if (email.endsWith(".preview")) {
            throw new OfferError("Enter a deliverable billing email.");
          }
          if (dealer.slug === bccFixedOffer.dealerSlug && dealer.user.email.endsWith(".preview") &&
              email !== bccFixedOffer.contact)
            throw new OfferError("Use the agreed billing contact for this prepared offer.");
          if (form.has("expectedEmail")) {
            const current = await tx.dealerProfile.findUniqueOrThrow({
              where: { id: dealerId },
              select: {
                billingContact: { select: { email: true } },
                correspondenceSettings: { select: { verifiedEmail: true } },
                billingOffers: { orderBy: { createdAt: "desc" }, take: 1, select: { contact: true } },
              },
            });
            const currentEmail = effectiveBillingContact({
              accountEmail: dealer.user.email,
              billingEmail: current.billingContact?.email,
              offerContact: current.billingOffers[0]?.contact,
              correspondenceEmail: current.correspondenceSettings?.verifiedEmail,
              agreedContact: dealer.slug === bccFixedOffer.dealerSlug && dealer.user.email.endsWith(".preview") ? bccFixedOffer.contact : undefined,
            });
            if (currentEmail !== form.get("expectedEmail"))
              throw new OfferError("The billing email changed. Refresh the dealer record before saving.");
          }
          await tx.dealerBillingContact.upsert({
            where: { dealerId },
            create: { dealerId, email },
            update: { email },
          });
          await tx.dealerBillingOffer.updateMany({
            where: { dealerId, status: { in: ["DRAFT", "ON_HOLD"] } },
            data: { contact: email },
          });
          return {};
        }
        if (op === "hold" || op === "resume") {
          await updateOutreachHold(tx, dealerId, admin.id, form, settings);
          return {};
        }
        const o = await tx.dealerBillingOffer.findFirstOrThrow({
          where: { id, dealerId },
        });
        if (Boolean(o.rippleLinkCode) !== live) throw new OfferError("This offer belongs to a different billing environment.");
        const now = new Date();
        let claimPath: string | undefined;
        let reminder: string | undefined;
        let expiresAt = o.expiresAt;
        if (live && ["resend", "withdraw", "remind"].includes(op) && o.status === "INVITED" && (o.rippleCheckoutStartedAt || o.rippleSignupId))
          throw new OfferError("This dealer has already opened Ripple checkout. Reconcile the arrangement before changing the invitation.");
        if (live && (op === "resend" || op === "remind") && o.status === "INVITED") {
          const { firstChargeDate } = await import("@/lib/dealers/billing/schedule");
          const { offerView } = await import("@/lib/dealers/billing/repository");
          const v = offerView(o);
          const firstDue = v.mode === "signup" || (o.fixedEnd && o.fixedEnd > now) ? firstChargeDate(v.terms, v.mode, o.fixedEnd, now) : null;
          const approved = firstDue && resolveOnboardingRippleLink({dealerSlug:dealer.slug, terms:v.terms, mode:v.mode, firstDue});
          if (!approved || approved.code !== o.rippleLinkCode) throw new OfferError("Issue revised terms with an approved Ripple link before contacting this dealer.");
        }
        if (op === "collect" || op === "fail") {
          if (form.get("expectedDue") !== o.nextDue?.toISOString())
            throw new OfferError(
              "The payment schedule has changed. Refresh the page.",
            );
          await collect(tx, o, op === "collect", now);
        } else if (op === "withdraw" && o.status === "INVITED") {
          await revokeClaim(tx, o);
          await tx.dealerBillingOffer.update({
            where: { id },
            data: {
              status: "WITHDRAWN",
              history: [
                ...history(o.history),
                event("Invitation withdrawn by admin."),
              ],
            },
          });
        } else if (op === "resend" && o.status === "INVITED") {
          const agreed = isBccFixedOffer(dealer.slug, o.fixedEnd);
          if (agreed && !bccSignupOpen(now))
            throw new OfferError("The signup deadline has passed.");
          expiresAt = billingInvitationExpiry(now, o.fixedEnd);
          if (expiresAt <= now)
            throw new OfferError(
              "The offer end date has passed. Issue revised terms.",
            );
          claimPath = "/dealer/billing-offer";
          const completed = o.claimId && await tx.dealerOnboardingInvite.count({where:{id:o.claimId,status:"COMPLETED"}});
          if (o.claimId && !completed) {
            const token = createOnboardingToken();
            const r = await tx.dealerOnboardingInvite.updateMany({
              where: editableClaim(o.claimId, now),
              data: {
                status: "SENT",
                leaseToken: null,
                leaseExpiresAt: null,
                claimedAt: null,
                expiresAt,
                tokenHash: hashOnboardingToken(token),
                sentAt: now,
                sendAttemptCount: { increment: 1 },
              },
            });
            if (!r.count)
              throw new OfferError("The account claim is already in progress.");
            claimPath =
              "/dealer/onboarding/claim?token=" + encodeURIComponent(token);
          }
          await tx.dealerBillingOffer.update({
            where: { id },
            data: {
              expiresAt,
              history: [
                ...history(o.history),
                event("Invitation reissued (simulated)."),
                deliveryEvent(crypto.randomUUID(), "simulated"),
              ],
            },
          });
        } else if (op === "remind") {
          const notice = reminderFor(o, settings, now);
          reminder = notice ?? undefined;
          if (!notice)
            throw new OfferError(
              "No reminder is due under the current settings.",
            );
          await tx.dealerBillingOffer.update({
            where: { id },
            data: { history: [...history(o.history), event(notice)] },
          });
        } else
          throw new OfferError(
            "This action is unavailable for the current offer.",
          );
        const claim = (claimPath || (reminder && o.status === "INVITED")) && o.claimId
          ? await tx.dealerOnboardingInvite.findUniqueOrThrow({
              where: { id: o.claimId }, select: { recipientEmailNorm: true },
            })
          : null;
        const kind = claimPath ? "invitation" : o.status === "INVITED" ? "signupReminder" : o.status === "ARRANGED" ? "firstPayment" : "fullPrice";
        const path = claimPath ?? (o.status !== "INVITED" ? "/dealer/subscription" : o.claimId ? undefined : "/dealer/billing-offer");
        const email = claimPath || reminder ? dealerBillingEmail(
          { ...o, dealerName: dealer.name, expiresAt }, kind, now,
          path ? billingEmailUrl(path) : undefined,
        ) : undefined;
        return { claimPath, email, recipient: onboardingRecipient(dealer.user.email, o, claim?.recipientEmailNorm) };
      });
      refresh();
      if (live && result.email) {
        try {
          if (!result.recipient) throw new OfferError("Check account owner email.");
          await deliverBillingEmail(result.recipient, result.email, undefined, dealerId);
        } catch {
          return {
            error:
              "Action recorded. Email delivery could not be confirmed.",
          };
        }
      }
      return live ? {} : {claimPath: result.claimPath};
    }
    refresh();
    return {};
  } catch (e) {
    return { error: message(e) };
  }
}
/** Read the authenticated dealer's current state without running billing jobs. */
export async function checkDealerBilling(cancelledOfferId: string | null): Promise<boolean> {
  const user = await requireRole("DEALER");
  const dealerId = user.role === "DEALER" ? user.dealerProfile?.id : null;
  if (!dealerId || !dealerBillingAvailable(dealerId)) return false;
  if (cancelledOfferId !== null) {
    if (typeof cancelledOfferId !== "string" || !cancelledOfferId || cancelledOfferId.length > 80) return false;
    return Boolean(await db.dealerBillingOffer.findFirst({
      where: { dealerId, id: cancelledOfferId, status: "CANCELLED", rippleLinkCode: null },
      select: { id: true },
    }));
  }
  const offer = await currentOffer(dealerId);
  return Boolean(offer && offer.createdBy === user.id && offer.mode === "grant" && offer.status === "INVITED"
    && offer.fixedEnd && offer.fixedEnd > new Date() && offer.expiresAt > new Date()
    && Boolean(offer.rippleLinkCode) === isLiveDealerOnboardingEnabled(process.env, dealerId));
}

export async function dealerBilling(
  form: FormData,
): Promise<{ error?: string; pending?: boolean }> {
  const user = await requireRole("DEALER");
  const dealerId = user.role === "DEALER" ? user.dealerProfile?.id : null;
  if (!dealerId) return { error: "A dealer account is required." };
  try {
    if (form.get("op") === "review") {
      if (!dealerBillingAvailable()) return {error:"Dealer billing is unavailable."};
      await prepareContinuation(dealerId, user.id);
      try { refresh(); } catch { return { pending: true }; }
      return {};
    }
    assertBillingSimulation();
    await db.$transaction(async (tx) => {
      await lockDealer(tx, dealerId);
      const o = await tx.dealerBillingOffer.findFirstOrThrow({
        where: { id: String(form.get("offerId")), dealerId },
      });
      if (o.rippleLinkCode) throw new OfferError("Manage this arrangement through Ripple.");
      if (form.get("op") === "accept") {
        // Another checkout tab may have completed this same offer while this one was open.
        if (o.status === "ARRANGED" || o.status === "ACTIVE") return;
        if (
          o.claimId &&
          !(await tx.dealerOnboardingInvite.count({
            where: { id: o.claimId, status: "COMPLETED" },
          }))
        )
          throw new OfferError("Finish claiming your dealer account first.");
        if (o.status !== "INVITED") throw new OfferError("This invitation is no longer available. Review your billing status.");
        const now = new Date();
        if ((o.mode !== "signup" && (!o.fixedEnd || o.fixedEnd <= now)))
          throw new OfferError("The free period has ended. Review current plans before payment.");
        const { dealerCheckoutQuote } = await import("@/lib/dealers/billing/checkout");
        const { offerView } = await import("@/lib/dealers/billing/repository");
        const offer = offerView(o);
        const quote = dealerCheckoutQuote(offer.terms, offer.mode, o.fixedEnd, now);
        if (form.get("confirmation") !== quote.confirmation)
          throw new OfferError("Your payment schedule has changed. Return to your offer and review the dates before continuing.");
        if (form.get("card") === "decline") throw new OfferError("Your test card was declined. Select another card to try again.");
        if (form.get("card") !== "approve") throw new OfferError("Choose a test card to continue.");
        const description = quote.deferred
          ? quote.signupPayment
            ? "Simulated £1.00 signup payment approved."
            : "Simulated £0.01 card check approved. No membership payment collected today."
          : "Test card approved for the first membership payment.";
        await arrange(tx, { ...o, history: [...history(o.history), event(description, now)] }, now);
      } else if (
        form.get("op") === "cancel" &&
        ["ARRANGED", "ACTIVE", "FAILED"].includes(o.status)
      ) {
        // A new dealer keeps the free access they already accepted. An existing
        // dealer retains the original manual grant without its midnight bridge.
        if (o.mode === "grant")
          await tx.subscription.updateMany({
            where: { id: "billing-bridge-" + o.id },
            data: { revokedAt: new Date(), status: "CANCELLED" },
          });
        await tx.subscription.updateMany({
          where: { id: "billing-payment-" + o.id },
          data: { cancelAtPeriodEnd: true },
        });
        await tx.dealerBillingOffer.update({
          where: { id: o.id },
          data: {
            status: "CANCELLED",
            nextDue: null,
            history: [
              ...history(o.history),
              event("Future billing cancelled by the dealer."),
            ],
          },
        });
      } else
        throw new OfferError(
          "The offer has changed. Refresh to see its current status.",
        );
    });
    try { refresh(); } catch { return { pending: true, error: "Please check your billing status before trying again." }; }
    return {};
  } catch (e) {
    return e instanceof OfferError || form.get("op") === "accept"
      ? { error: message(e) }
      : { pending: true, error: "Please check your billing status before trying again." };
  }
}

export async function readDealerCheckoutStatus(offerId: string) {
  let user;
  try {
    user = await requireRole("DEALER");
  } catch (error) {
    if (error instanceof AuthenticationRequiredError) return "sign-in";
    throw error;
  }
  if (user.role !== "DEALER" || !user.dealerProfile || !dealerBillingAvailable(user.dealerProfile.id)) return "changed";
  const offer = await db.dealerBillingOffer.findFirst({
    where: { dealerId: user.dealerProfile.id },
    orderBy: { createdAt: "desc" },
    select: { id: true, status: true, expiresAt: true, fixedEnd: true, mode: true, rippleSignupId: true, rippleLinkCode: true },
  });
  if (offer?.id !== offerId || Boolean(offer.rippleLinkCode) !== isLiveDealerOnboardingEnabled(process.env, user.dealerProfile.id)) return "changed";
  if (offer.status === "ARRANGED" || offer.status === "ACTIVE") return (!offer.rippleLinkCode || offer.rippleSignupId) ? "complete" : "changed";
  const now = new Date();
  if (offer.status !== "INVITED" ||
      (offer.mode !== "signup" && (!offer.fixedEnd || offer.fixedEnd <= now))) return "changed";
  return "pending";
}

/** Finish the checkout request with a server redirect after the offer is committed. */
export async function submitDealerCheckout(_previous: string, data: FormData): Promise<string> {
  data.set("op", "accept");
  const result = await dealerBilling(data);
  if (result.error) return result.error;
  redirect("/dealer/dashboard");
}
