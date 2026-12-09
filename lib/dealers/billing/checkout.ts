import {
  billingDate,
  cancellationNotice,
  firstChargeDate,
  localBillingDay,
  priceAt,
} from "./schedule";
import type { BillingMode, OfferTerms } from "./types";
import { rollingPackage } from "./ripple-package-register";

export const formatPence = (pence: number) =>
  new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(
    pence / 100,
  );

export function dealerCheckoutQuote(
  terms: OfferTerms,
  mode: BillingMode,
  fixedEnd: Date | null,
  now: Date,
) {
  const due = firstChargeDate(terms, mode, fixedEnd, now);
  const deferred = due > now;
  const firstDay = localBillingDay(due);
  const firstPence = priceAt(terms, 0);
  const setup = rollingPackage(terms.id);
  const todayPence = setup?.setupPence ?? (deferred ? 1 : firstPence);
  const regularDay = terms.introMonths
    ? localBillingDay(billingDate(due, terms.introMonths))
    : null;
  return {
    deferred,
    signupPayment: Boolean(setup),
    cancellationNotice: deferred ? cancellationNotice(due) : null,
    firstDay,
    firstPence,
    regularDay,
    todayPence,
    // The action recalculates the offer under lock, including a date change at midnight.
    confirmation: JSON.stringify([
      terms.id,
      terms.tier,
      terms.freeMonths,
      terms.introMonths,
      terms.introPence,
      terms.monthlyPence,
      mode,
      fixedEnd?.toISOString(),
      firstDay,
      regularDay,
      deferred,
      ...(setup ? [todayPence] : []),
    ]),
  };
}
export type DealerCheckoutQuote = ReturnType<typeof dealerCheckoutQuote>;
