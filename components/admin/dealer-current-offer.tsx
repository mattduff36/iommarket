import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { getDealerPackageLabel } from "@/lib/config/dealer-tiers";
import { fixedRippleLinks, rollingPackage } from "@/lib/dealers/billing/ripple-package-register";
import { firstChargeDate, localBillingDay } from "@/lib/dealers/billing/schedule";
import type { BillingOffer } from "@/lib/dealers/billing/types";
import { formatIsleOfManDateTime } from "@/lib/dealers/onboarding/campaign-window";
import { dateLabel, pounds } from "./billing-offer-fields";
import { offerStatusVariant } from "./dealer-onboarding-status";

function firstCollection(offer: BillingOffer) {
  if (offer.firstDue) return localBillingDay(new Date(offer.firstDue));
  if (offer.mode === "signup") {
    const months = rollingPackage(offer.terms.id)?.monthsFromSignup ?? offer.terms.freeMonths;
    return months ? `${months} calendar ${months === 1 ? "month" : "months"} after signup` : "From signup";
  }
  if (offer.fixedEnd) {
    // Show the offer's original terms even when the signup window has passed.
    return localBillingDay(firstChargeDate(offer.terms, offer.mode, new Date(offer.fixedEnd), new Date(0)));
  }
  return "Not scheduled";
}

export function DealerCurrentOffer({ offer, grantEnd, statusLabel, children }: {
  offer: BillingOffer;
  grantEnd: string | null;
  statusLabel: string;
  children: ReactNode;
}) {
  const { terms, status } = offer;
  const continuation = terms.id === "continuation";
  const continuationEnd = offer.mode === "grant" ? offer.fixedEnd ?? grantEnd : grantEnd;
  const rolling = rollingPackage(terms.id);
  const fixed = fixedRippleLinks.find(link => link.code === terms.id);
  return (
    <section aria-label="Current offer" className="space-y-4 rounded-lg border border-border bg-surface-elevated p-3 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-text-secondary">Current offer</h4>
        <Badge variant={offerStatusVariant[status] ?? "neutral"} className="whitespace-nowrap">{statusLabel}</Badge>
      </div>
      {status === "ON_HOLD" ? (
        <p className="text-sm text-text-secondary">{offer.history.at(-1)?.message}</p>
      ) : (
        <>
          {continuation && continuationEnd ? (
            <p className="text-sm text-text-secondary">
              Free grant access continues until{" "}
              <strong className="text-text-primary">{formatIsleOfManDateTime(new Date(continuationEnd))}</strong>,
              then monthly billing begins.
            </p>
          ) : (
            <p className="break-words font-semibold">{continuation ? `${getDealerPackageLabel(terms.tier)} subscription` : terms.name}</p>
          )}
          <dl className="grid gap-4 rounded-md border border-border bg-surface p-3 sm:grid-cols-2 sm:p-4">
            <div>
              <dt className="text-xs text-text-secondary">{terms.introMonths ? "Ongoing monthly price" : "Monthly price"}</dt>
              <dd className="mt-1 text-2xl font-semibold tabular-nums">{pounds(terms.monthlyPence)}</dd>
              {terms.introMonths > 0 && (
                <dd className="mt-1 text-sm text-text-secondary">
                  First {terms.introMonths} {terms.introMonths === 1 ? "payment" : "payments"} at {pounds(terms.introPence)}
                </dd>
              )}
            </div>
            <div>
              <dt className="text-xs text-text-secondary">First monthly collection</dt>
              <dd className="mt-1 text-lg font-semibold">{firstCollection(offer)}</dd>
              {rolling && <dd className="mt-1 text-sm text-text-secondary">{pounds(rolling.setupPence)} at signup</dd>}
              {fixed && <dd className="mt-1 text-sm text-text-secondary">{pounds(fixed.setupPence)} card check at signup</dd>}
            </div>
          </dl>
          {status !== "DRAFT" && (
            <dl className="flex flex-wrap gap-x-6 gap-y-2 text-xs text-text-secondary">
              <div className="flex flex-wrap gap-x-2">
                <dt>Next collection</dt>
                <dd className="font-medium text-text-primary">{offer.nextDue ? dateLabel(offer.nextDue) : "Not scheduled"}</dd>
              </div>
              <div className="flex flex-wrap gap-x-2">
                <dt>Successful collections</dt>
                <dd className="font-medium tabular-nums text-text-primary">{offer.paidCount}</dd>
              </div>
            </dl>
          )}
        </>
      )}
      {children}
    </section>
  );
}
