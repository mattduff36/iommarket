"use client";

import { CreditCard } from "lucide-react";
import Link from "@/components/navigation/link";
import { useActionState, useState } from "react";
import { unstable_rethrow } from "next/navigation";
import { submitDealerCheckout } from "@/actions/dealer-billing";
import {
  formatPence,
  type DealerCheckoutQuote,
} from "@/lib/dealers/billing/checkout";
import type { OfferTerms } from "@/lib/dealers/billing/types";
import "@/components/payments/flowpay.css";

export function DealerCardCheckout({
  id,
  dealer,
  terms,
  quote,
  switchNotice,
}: {
  id: string;
  dealer: string;
  terms: OfferTerms;
  quote: DealerCheckoutQuote;
  switchNotice?: string;
}) {
  const [card, setCard] = useState("");
  const [error, submit, busy] = useActionState(async (previous: string, data: FormData) => {
    try {
      return await submitDealerCheckout(previous, data);
    } catch (cause) {
      unstable_rethrow(cause);
      return "We couldn’t confirm the result. Reconnect and reload this checkout to check your billing status before trying again.";
    }
  }, "");
  return (
    <main className="flowpay-page">
      <h1 className="flowpay-logo">FlowPay</h1>
      <p className="flowpay-sample">Test checkout · No money will be taken.</p>
      <div className="flowpay-frame">
        <section className="flowpay-panel" aria-label="Dealer card checkout">
          <header className="flowpay-order">
            <div>
              <strong>{dealer}</strong>
              <small>
                Dealer {terms.tier === "PRO" ? "Pro" : "Starter"} ·{" "}
                {quote.deferred ? (quote.signupPayment ? "Signup payment" : "Card verification") : "First payment"}
              </small>
            </div>
            <div className="flowpay-amount">
              <small>GBP</small>
              <span>{(quote.todayPence / 100).toFixed(2)}</span>
            </div>
          </header>
          <div className="flowpay-cardbar">
            <Link href="/dealer/billing-offer">‹ Back</Link>
            <span>Card</span>
            <CreditCard size={24} aria-hidden="true" />
          </div>
          <form className="flowpay-content" action={submit}>
            <input type="hidden" name="offerId" value={id} />
            <input
              type="hidden"
              name="confirmation"
              value={quote.confirmation}
            />
            <p className="mb-4">
              {quote.deferred
                ? `${quote.signupPayment ? "You pay £1.00 at signup." : "A £0.01 card check verifies your card today."} Your first monthly payment is ${formatPence(quote.firstPence)} on ${quote.firstDay}.`
                : `Your first monthly payment is ${formatPence(quote.firstPence)} today.`}{" "}
              {terms.introMonths
                ? `Your first ${terms.introMonths} payments are ${formatPence(terms.introPence)} each, then ${formatPence(terms.monthlyPence)} monthly from ${quote.regularDay}.`
                : `Membership renews at ${formatPence(terms.monthlyPence)} monthly.`}
            </p>
            {switchNotice && <p className="mb-4">{switchNotice}</p>}
            {quote.cancellationNotice && <p className="mb-4">{quote.cancellationNotice}</p>}
            <fieldset className="flowpay-saved" disabled={busy}>
              <legend>Select a test card</legend>
              {(["approve", "decline"] as const).map((choice) => (
                <label key={choice} className="flowpay-saved-card">
                  <input
                    type="radio"
                    name="card"
                    aria-label={
                      choice === "approve"
                        ? "Approved test card"
                        : "Declined test card"
                    }
                    value={choice}
                    checked={card === choice}
                    onChange={() => setCard(choice)}
                  />
                  <span>
                    <span className="flowpay-cardnumber">
                      {choice === "approve"
                        ? "4242••••••4242"
                        : "4000••••••0002"}
                    </span>
                    <small>
                      {choice === "approve"
                        ? "Approved test card"
                        : "Declined test card"}
                    </small>
                  </span>
                </label>
              ))}
            </fieldset>
            {error && (
              <p role="alert" className="flowpay-error">
                {error}
              </p>
            )}
            <button
              className="flowpay-pay"
              disabled={!card || busy}
              type="submit"
            >
              {busy
                ? "Processing…"
                : quote.deferred
                  ? quote.signupPayment ? "Pay £1.00 and subscribe" : "Confirm £0.01 card check"
                  : `Pay ${formatPence(quote.todayPence)} and subscribe`}
            </button>
            <Link
              href="/dealer/billing-offer"
              className="flowpay-cancel block text-center"
            >
              Return to offer
            </Link>
          </form>
        </section>
      </div>
    </main>
  );
}
