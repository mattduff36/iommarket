import { billingDate, cancellationDay, firstChargeDate, localBillingDay, priceAt } from "@/lib/dealers/billing/schedule";
import { termsSchema } from "@/lib/dealers/billing/types";
import { renderBrandedEmail } from "./layout";

type Offer = {
  dealerName: string;
  terms: unknown;
  mode: string;
  fixedEnd: Date | null;
  expiresAt: Date;
  firstDue?: Date | null;
};
type Kind = "invitation" | "signupReminder" | "firstPayment" | "fullPrice";
const money = (pence: number) => "£" + (pence / 100).toFixed(2);

export function dealerBillingEmail(offer: Offer, kind: Kind, now: Date, href?: string) {
  const t = termsSchema.parse(offer.terms);
  const plan = t.tier === "PRO" ? "Dealer Pro" : "Dealer Starter";
  const signup = kind === "invitation" || kind === "signupReminder";
  const title = {
    invitation: "Your dealer invitation",
    signupReminder: "Your iTrader invitation is still open",
    firstPayment: "Your first iTrader payment is coming up",
    fullPrice: "Your introductory iTrader price is ending",
  }[kind];
  const paragraphs: string[] = [];
  let notice: string | undefined;
  const firstPrice = money(priceAt(t, 0));
  if (signup) {
    let when = "when you complete signup";
    const future = offer.mode !== "signup" || t.freeMonths > 0;
    if (offer.mode === "grant") paragraphs.push("Set up " + plan + " now to keep your adverts visible when your free promotional offer ends.");
    if (offer.mode === "fixed" || offer.mode === "grant") {
      const first = firstChargeDate(t, offer.mode, offer.fixedEnd, now);
      when = "on " + localBillingDay(first);
      const cancelBy = cancellationDay(first);
      notice = "To avoid the first subscription payment, please request cancellation by " + cancelBy + ".";
    } else if (t.freeMonths) {
      when = t.freeMonths + " calendar " + (t.freeMonths === 1 ? "month" : "months") + " after you complete signup";
      notice = "To avoid the first subscription payment, please request cancellation by the day before it is due.";
    }
    paragraphs.push("If you accept this offer, your first payment of " + firstPrice + " is due " + when + ".");
    if (future) paragraphs.push("When you set up your payment details, we’ll carry out a 1p card check.");
    const time = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Isle_of_Man", timeStyle: "short" }).format(offer.expiresAt);
    paragraphs.push("Your invitation expires at " + time + " on " + localBillingDay(offer.expiresAt) + " (Isle of Man time).");
    if (!href) paragraphs.push("To sign up, open the secure link in your most recent iTrader invitation.");
  } else {
    if (!offer.firstDue) throw new Error("A confirmed first payment date is required.");
    paragraphs.push(kind === "firstPayment"
      ? "Your first payment of " + firstPrice + " is due on " + localBillingDay(offer.firstDue) + "."
      : "Your monthly payment changes to " + money(t.monthlyPence) + " on " + localBillingDay(billingDate(offer.firstDue, t.introMonths)) + ".");
  }
  return {
    subject: title + " for " + offer.dealerName,
    ...renderBrandedEmail({
      title,
      intro: "Hello " + offer.dealerName + ",",
      paragraphs,
      details: [{ label: plan, value: t.introMonths
        ? t.introMonths + " monthly payments of " + money(t.introPence) + ", then " + money(t.monthlyPence) + " monthly"
        : money(t.monthlyPence) + " monthly" }],
      actionLabel: signup ? "Review your offer" : "Manage subscription",
      actionHref: href,
      notice,
    }),
  };
}
