"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { offerAvailability, rippleInvitationOffers } from "@/lib/dealers/billing/ripple-offer-catalog";
import { localBillingDay } from "@/lib/dealers/billing/schedule";
import type { BillingDealer } from "@/lib/dealers/billing/types";
import { rippleDayStart } from "@/lib/payments/dated-onboarding-calendar";
import { effectiveBillingContact } from "@/lib/dealers/billing/contact";
import { starterGrantSwitchNotice } from "@/lib/dealers/billing/grant-dates";
import { grid, pounds, selectClass } from "./billing-offer-fields";
import type { SubmitBilling } from "./billing-settings";

export function IssueOffer({ dealer, busy, submit }: { dealer: BillingDealer; busy: boolean; submit: SubmitBilling }) {
  const now = new Date();
  const grantEnd = dealer.grantEnd ? new Date(dealer.grantEnd) : null;
  const saved = dealer.offer?.status === "DRAFT" ? dealer.offer : null;
  const availability = (offer: typeof rippleInvitationOffers[number]) =>
    offerAvailability(offer, dealer.slug, grantEnd, Boolean(dealer.agreedOffer), now);
  const eligible = rippleInvitationOffers.filter(offer => !availability(offer));
  const initial = eligible.find(offer => offer.code === saved?.terms.id) ??
    eligible.find(offer => offer.firstDay && saved?.fixedEnd && rippleDayStart(offer.firstDay).toISOString() === saved.fixedEnd) ??
    eligible[0];
  const [code, setCode] = useState(initial?.code ?? rippleInvitationOffers[0].code);
  const [review, setReview] = useState<FormData | null>(null);
  const offer = rippleInvitationOffers.find(item => item.code === code)!;
  const blocked = availability(offer);
  const contact = effectiveBillingContact({accountEmail: dealer.email, agreedContact: dealer.agreedOffer?.contact});
  const firstDate = offer.firstDay && localBillingDay(rippleDayStart(offer.firstDay));
  const price = pounds(offer.terms.monthlyPence);
  const switchNotice = !blocked && dealer.tier === "PRO" && offer.terms.tier === "STARTER" && grantEnd && grantEnd > now
    ? starterGrantSwitchNotice(grantEnd) : null;
  const paymentSummary = offer.monthsFromSignup
    ? `£1.00 at signup. Monthly payments of ${price} start ${offer.monthsFromSignup} calendar ${offer.monthsFromSignup === 1 ? "month" : "months"} after signup.`
    : `£0.01 card check at signup. First monthly payment of ${price} on ${firstDate}.`;
  return (
    <div className="space-y-4">
      <form className="space-y-4" onChange={() => setReview(null)} onSubmit={event => {
        event.preventDefault();
        if (!contact || busy || blocked) return;
        const data = new FormData(event.currentTarget);
        data.set("op", "issue");
        data.set("dealerId", dealer.id);
        data.set("contact", contact);
        data.set("expectedGrantEnd", dealer.grantEnd ?? "");
        data.set("expectedOfferId", dealer.offer?.id ?? "");
        setReview(data);
      }}>
        <div className={grid}>
          <label className="text-sm font-medium">
            Offers
            <select className={selectClass} name="packageCode" value={code} onChange={e => setCode(e.target.value)}>
              {rippleInvitationOffers.map(item => (
                <option key={item.code} value={item.code}>{item.name} · {pounds(item.terms.monthlyPence)}/month</option>
              ))}
            </select>
          </label>
          <Input label="Account owner email (optional)" type="email" name="ownerEmail" defaultValue={dealer.agreedOffer?.contact}
            helperText="For a new account, leave blank to use the billing email." />
        </div>
        <p className="text-sm text-text-secondary" aria-live="polite">
          {blocked ?? paymentSummary}
        </p>
        {switchNotice && !review && <p className="text-sm">{switchNotice}</p>}
        {!contact && <p className="text-sm">Add a billing email to review this invitation.</p>}
        <Button type="submit" disabled={busy || !contact || Boolean(blocked)}>Review invitation</Button>
      </form>
      {review && !blocked && (
        <section aria-label="Invitation preview" className="space-y-3 rounded-md border border-border p-4">
          <h5 className="font-semibold">Invitation preview for {dealer.name}</h5>
          <p>Billing email · {contact}</p>
          {review.get("ownerEmail") && review.get("ownerEmail") !== contact ? <p>Account owner email · {String(review.get("ownerEmail"))}</p> : null}
          <p>{offer.terms.name} · {price} per month</p>
          <p>{paymentSummary}</p>
          {switchNotice && <p className="text-sm">{switchNotice}</p>}
          {dealer.agreedOffer && (!dealer.offer || saved) && <Button type="button" variant="ghost" disabled={busy} onClick={() => {
            const draft = new FormData();
            review.forEach((value, key) => draft.set(key, value));
            draft.set("op", "save-draft");
            submit(draft, "Draft saved.");
          }}>Save draft</Button>}
          <Button type="button" disabled={busy} onClick={() => submit(review, "Invitation sent.")}>Send invitation</Button>
        </section>
      )}
    </div>
  );
}
