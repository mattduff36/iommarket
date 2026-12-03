import { db } from "@/lib/db";
import { assertBillingSimulation, history, loadSettings } from "./repository";
import { collect, event, lockDealer, OfferError } from "./commands";
import { reminderFor } from "./reminders";
import type { DealerBillingOffer } from "@prisma/client";
import type { BillingSettings } from "./types";

function pending(o: DealerBillingOffer, settings: BillingSettings, now: Date) {
  if (o.rippleLinkCode || !["INVITED", "ACTIVE", "ARRANGED"].includes(o.status)) return null;
  if (o.nextDue && o.nextDue <= now) return { collect: true } as const;
  const notice = reminderFor(o, settings, now);
  return notice ? ({ notice } as const) : null;
}

export async function processBillingSchedule(dealerId?: string) {
  assertBillingSimulation();
  const now = new Date();
  const settings = await loadSettings();
  const candidates = await db.dealerBillingOffer.findMany({
    where: {
      dealerId,
      rippleLinkCode: null,
      dealer: {
        isAdminPreview: false,
        user: { role: "DEALER", disabledAt: null, deletedAt: null },
      },
      OR: [
        {
          status: "INVITED",
          expiresAt: {
            gte: now,
            lte: new Date(
              now.getTime() + settings.signupReminderDays * 86400000,
            ),
          },
        },
        {
          status: { in: ["ARRANGED", "ACTIVE"] },
          nextDue: {
            lte: new Date(
              now.getTime() +
                Math.max(
                  settings.paymentReminderDays,
                  settings.priceReminderDays,
                ) *
                  86400000,
            ),
          },
        },
      ],
    },
  });
  let processed = 0;
  let skipped = 0;
  for (const row of candidates) {
    if (!pending(row, settings, now)) continue;
    try {
      const changed = await db.$transaction(async (tx) => {
        await lockDealer(tx, row.dealerId);
        const offer = await tx.dealerBillingOffer.findUnique({
          where: { id: row.id },
        });
        if (!offer) return false;
        const action = pending(offer, settings, now);
        if (!action) return false;
        if (action.collect) await collect(tx, offer, true, now);
        else
          await tx.dealerBillingOffer.update({
            where: { id: offer.id },
            data: {
              history: [...history(offer.history), event(action.notice, now)],
            },
          });
        return true;
      });
      if (changed) processed++;
    } catch (error) {
      // Eligibility may change between finding a candidate and taking its dealer lock.
      if (!(error instanceof OfferError)) throw error;
      skipped++;
    }
  }
  return { processed, skipped };
}
