"use server";
import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth";
import { db } from "@/lib/db";
import { z } from "zod";
import {
  arrange,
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
  history,
  settingsKey,
  loadSettings,
} from "@/lib/dealers/billing/repository";
import { settingsSchema } from "@/lib/dealers/billing/types";
import {
  createOnboardingToken,
  hashOnboardingToken,
  ONBOARDING_INVITE_TTL_MS,
} from "@/lib/dealers/onboarding/tokens";
import { updateOutreachHold } from "@/lib/dealers/billing/outreach-hold";
import { prepareContinuation } from "@/lib/dealers/billing/self-service";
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
  assertBillingSimulation();
  const op = String(form.get("op"));
  try {
    if (op === "settings") {
      const settings = settingsSchema.parse(
        JSON.parse(String(form.get("settings"))),
      );
      await db.siteSetting.upsert({
        where: { key: settingsKey },
        create: { key: settingsKey, value: settings },
        update: { value: settings },
      });
    } else if (op === "issue") {
      const result = await issueOffer(form, admin.id);
      refresh();
      return result;
    } else {
      const dealerId = String(form.get("dealerId")),
        id = String(form.get("offerId"));
      const settings = await loadSettings();
      const result = await db.$transaction(async (tx) => {
        await lockDealer(tx, dealerId, op === "hold" || op === "resume");
        if (op === "hold" || op === "resume") {
          await updateOutreachHold(tx, dealerId, admin.id, form, settings);
          return {};
        }
        const o = await tx.dealerBillingOffer.findFirstOrThrow({
          where: { id, dealerId },
        });
        const now = new Date();
        let claimPath: string | undefined;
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
          const expiresAt = new Date(
            Math.min(
              now.getTime() + ONBOARDING_INVITE_TTL_MS,
              o.fixedEnd?.getTime() ?? Infinity,
            ),
          );
          if (expiresAt <= now)
            throw new OfferError(
              "The offer end date has passed. Issue revised terms.",
            );
          claimPath = "/dealer/billing-offer";
          if (o.claimId) {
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
              ],
            },
          });
        } else if (op === "remind") {
          const notice = reminderFor(o, settings, now);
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
        return { claimPath };
      });
      refresh();
      return result;
    }
    refresh();
    return {};
  } catch (e) {
    return { error: message(e) };
  }
}
export async function dealerBilling(
  form: FormData,
): Promise<{ error?: string }> {
  const user = await requireRole("DEALER");
  assertBillingSimulation();
  const dealerId = user.role === "DEALER" ? user.dealerProfile?.id : null;
  if (!dealerId) return { error: "A dealer account is required." };
  try {
    if (form.get("op") === "review") {
      await prepareContinuation(dealerId, user.id);
      refresh();
      return {};
    }
    await db.$transaction(async (tx) => {
      await lockDealer(tx, dealerId);
      const o = await tx.dealerBillingOffer.findFirstOrThrow({
        where: { id: String(form.get("offerId")), dealerId },
      });
      if (form.get("op") === "accept") {
        if (
          o.claimId &&
          !(await tx.dealerOnboardingInvite.count({
            where: { id: o.claimId, status: "COMPLETED" },
          }))
        )
          throw new OfferError("Finish claiming your dealer account first.");
        await arrange(tx, o, new Date());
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
    refresh();
    return {};
  } catch (e) {
    return { error: message(e) };
  }
}
