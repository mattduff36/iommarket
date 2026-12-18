import type { DealerBillingOffer } from "@prisma/client";
import { billingDate, localBillingDay } from "./schedule";
import { history } from "./repository";
import { type BillingSettings, termsSchema } from "./types";
export function reminderFor(
  o: DealerBillingOffer,
  s: BillingSettings,
  now: Date,
  live = false,
  recipient = o.contact,
) {
  const t = termsSchema.parse(o.terms);
  const notices = [
    {
      enabled: o.status === "INVITED" && s.signupEmails,
      due: o.expiresAt,
      days: s.signupReminderDays,
      label: "Invitation still open. Initial verification window ends",
    },
    {
      enabled: o.status === "ARRANGED" && s.paymentEmails,
      due: o.nextDue ?? o.firstDue,
      days: s.paymentReminderDays,
      label: "First collection on",
    },
    {
      enabled:
        o.status === "ACTIVE" &&
        o.paidCount <= t.introMonths &&
        t.introMonths > 0 &&
        s.priceEmails,
      due: o.firstDue ? billingDate(o.firstDue, t.introMonths) : null,
      days: s.priceReminderDays,
      label: "Full price starts on",
    },
  ];
  for (const n of notices) {
    if (
      !n.enabled ||
      !n.due ||
      now > n.due ||
      n.due.getTime() - now.getTime() > n.days * 86400000
    )
      continue;
    const message =
      (live ? "Reminder sent to " : "Simulated email to ") +
      recipient +
      ". " +
      n.label +
      " " +
      localBillingDay(n.due) +
      ".";
    if (!history(o.history).some((e) => e.message === message ||
        e.message === message.replace("Invitation still open. Initial verification window ends","Complete signup before"))) return message;
  }
  return null;
}
