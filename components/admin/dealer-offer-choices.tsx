import { useId, type ReactNode } from "react";
import { getDealerPackageLabel } from "@/lib/config/dealer-tiers";
import { localBillingDay } from "@/lib/dealers/billing/schedule";
import type { rippleInvitationOffers } from "@/lib/dealers/billing/ripple-offer-catalog";
import { rippleDayStart } from "@/lib/payments/dated-onboarding-calendar";
import { RIPPLE_CANONICAL_PRODUCTS } from "@/lib/payments/ripple-config";
import { pounds } from "./billing-offer-fields";

type Offer = typeof rippleInvitationOffers[number];
const plans = [RIPPLE_CANONICAL_PRODUCTS.pro, RIPPLE_CANONICAL_PRODUCTS.starter] as const;

function OfferRadio({ name, checked, disabled, onSelect, children }: {
  name: string;
  checked: boolean;
  disabled?: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <label className="relative inline-flex max-w-full">
      <input
        type="radio"
        name={name}
        className="peer absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
        checked={checked}
        disabled={disabled}
        onChange={onSelect}
      />
      <span className="flex min-h-11 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md border border-border bg-surface-elevated px-3 py-2 text-sm text-text-primary before:size-3 before:shrink-0 before:rounded-full before:border before:border-text-secondary peer-checked:border-neon-blue-500 peer-checked:bg-neon-blue-500/10 peer-checked:before:border-4 peer-checked:before:border-neon-blue-400 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-neon-blue-500 peer-disabled:opacity-50">
        {children}
      </span>
    </label>
  );
}

export function DealerOfferChoices({ eligible, offer, onSelect }: {
  eligible: Offer[];
  offer?: Offer;
  onSelect: (offer: Offer) => void;
}) {
  const id = useId();
  const tierOffers = eligible.filter(item => item.terms.tier === offer?.terms.tier);
  const fixed = offer?.firstDay != null;
  const dateOptions = tierOffers.filter(item => item.firstDay);
  const delayOptions = tierOffers.filter(item => item.monthsFromSignup);
  const options = fixed ? dateOptions : delayOptions;

  return (
    <div className="space-y-3 border-t border-border pt-4">
      <fieldset className="min-w-0">
        <legend className="pb-1.5 text-sm font-semibold">Dealer plan</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {plans.map(plan => {
            const matches = eligible.filter(item => item.terms.tier === plan.tier);
            const next = matches.find(item => item.firstDay === offer?.firstDay && item.monthsFromSignup === offer?.monthsFromSignup)
              ?? matches.find(item => Boolean(item.firstDay) === fixed)
              ?? matches[0];
            return (
              <OfferRadio key={plan.tier} name={`${id}-plan`} checked={offer?.terms.tier === plan.tier} disabled={!next}
                onSelect={() => next && onSelect(next)}>
                {getDealerPackageLabel(plan.tier)}
                <span className="text-xs text-text-secondary">{pounds(plan.amountPence)} / month</span>
              </OfferRadio>
            );
          })}
        </div>
      </fieldset>
      <fieldset className="min-w-0">
        <legend className="pb-1.5 text-sm font-semibold">Payment start</legend>
        <div className="flex flex-wrap gap-2">
          <OfferRadio name={`${id}-start`} checked={Boolean(offer) && fixed} disabled={!dateOptions.length}
            onSelect={() => dateOptions[0] && onSelect(dateOptions[0])}>Set date</OfferRadio>
          <OfferRadio name={`${id}-start`} checked={Boolean(offer) && !fixed} disabled={!delayOptions.length}
            onSelect={() => delayOptions[0] && onSelect(delayOptions[0])}>Count from sign-up</OfferRadio>
        </div>
      </fieldset>
      {options.length > 0 && (
        <fieldset className="min-w-0">
          <legend className="pb-1.5 text-sm font-semibold">{fixed ? "First monthly collection" : "Months before monthly billing"}</legend>
          <div className="flex flex-wrap gap-2">
            {options.map(item => (
              <OfferRadio key={item.code} name={`${id}-schedule`} checked={offer?.code === item.code} onSelect={() => onSelect(item)}>
                {item.firstDay ? localBillingDay(rippleDayStart(item.firstDay)) : `${item.monthsFromSignup} ${item.monthsFromSignup === 1 ? "month" : "months"}`}
              </OfferRadio>
            ))}
          </div>
        </fieldset>
      )}
    </div>
  );
}
