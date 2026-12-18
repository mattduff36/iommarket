"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { dealerBillingEmail } from "@/lib/email/dealer-billing";
import { invitationSchedule, offerAvailability, rippleInvitationOffers } from "@/lib/dealers/billing/ripple-offer-catalog";
import { localBillingDay } from "@/lib/dealers/billing/schedule";
import type { BillingDealer } from "@/lib/dealers/billing/types";
import { rippleDayStart } from "@/lib/payments/dated-onboarding-calendar";
import { effectiveBillingContact } from "@/lib/dealers/billing/contact";
import { starterGrantSwitchNotice } from "@/lib/dealers/billing/grant-dates";
import { grid, pounds } from "./billing-offer-fields";
import type { SubmitBilling } from "./billing-settings";
import { DealerOfferChoices } from "./dealer-offer-choices";

export function IssueOffer({ dealer, busy, submit, live = true }: { live?: boolean; dealer: BillingDealer; busy: boolean; submit: SubmitBilling }) {
  const now = new Date();
  const grantEnd = dealer.grantEnd ? new Date(dealer.grantEnd) : null;
  const saved = dealer.offer?.status === "DRAFT" ? dealer.offer : null;
  const availability = (offer: typeof rippleInvitationOffers[number]) =>
    offerAvailability(offer, dealer.slug, grantEnd, Boolean(dealer.agreedOffer), now);
  const eligible = rippleInvitationOffers.filter(offer => !availability(offer));
  const savedFirst = saved?.firstDue ?? saved?.fixedEnd;
  const canSave = !dealer.offer || Boolean(saved) || ["WITHDRAWN", "CANCELLED"].includes(dealer.offer.status);
  const initial = eligible.find(offer => offer.code === saved?.terms.id) ??
    eligible.find(offer => offer.terms.tier === saved?.terms.tier && offer.firstDay && rippleDayStart(offer.firstDay).toISOString() === savedFirst) ??
    (saved ? undefined : eligible.find(offer => offer.terms.tier === dealer.tier) ?? eligible[0]);
  const [code, setCode] = useState(initial?.code);
  const [review, setReview] = useState<FormData | null>(null);
  const offer = eligible.find(item => item.code === code);
  const unavailable = rippleInvitationOffers.find(item => item.code === code || (dealer.agreedOffer && item.dealerSlug === dealer.slug));
  const blocked = !offer && (unavailable ? availability(unavailable) : null);
  const contact = effectiveBillingContact({accountEmail: !dealer.accountEmail && saved?.contact ? saved.contact : dealer.email});
  const email = review && offer ? dealerBillingEmail({
    dealerName: dealer.name, terms: offer.terms, ...invitationSchedule(offer, grantEnd, now),
    expiresAt: now,
  }, "invitation", now, "https://example.invalid/preview") : null;
  const firstDate = offer?.firstDay && localBillingDay(rippleDayStart(offer.firstDay));
  const price = offer && pounds(offer.terms.monthlyPence);
  const switchNotice = dealer.tier === "PRO" && offer?.terms.tier === "STARTER" && grantEnd && grantEnd > now
    ? starterGrantSwitchNotice(grantEnd) : null;
  const months = offer?.monthsFromSignup;
  const timing = months
    ? `Monthly payments start ${months} calendar ${months === 1 ? "month" : "months"} after sign-up`
    : `First monthly payment on ${firstDate}`;
  const signup = months ? "£1.00 at sign-up" : "£0.01 card check at sign-up";
  return (
    <div className="space-y-4">
      {saved && !offer && <p role="alert">This draft needs a new eligible plan or payment date before you can continue.</p>}
      <DealerOfferChoices eligible={eligible} offer={offer} onSelect={next => {
        setCode(next.code);
        setReview(null);
      }} />
      <form noValidate className="space-y-4" onChange={() => setReview(null)} onSubmit={event => {
        event.preventDefault();
        if (busy || !offer) return;
        const saving = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "save-draft";
        const data = new FormData(event.currentTarget);
        if ((!saving || dealer.accountEmail || data.get("ownerEmail")) && !event.currentTarget.reportValidity()) return;
        data.set("op", "issue");
        data.set("packageCode", offer.code);
        data.set("dealerId", dealer.id);
        data.set("contact", String(data.get("ownerEmail")).trim().toLowerCase());
        data.set("expectedAccountEmail", dealer.accountEmail ?? "");
        data.set("expectedGrantEnd", dealer.grantEnd ?? "");
        data.set("expectedOfferId", dealer.offer?.id ?? "");
        data.set("expectedUpdatedAt", saved?.updatedAt ?? "");
        if (saving) {
          if (!canSave) return;
          data.set("op", "save-draft");
          setReview(null);
          submit(data, saved ? "Draft updated. No email sent." : "Draft saved. No email sent.");
          return;
        }
        setReview(data);
      }}>
        <div className={grid}>
          <Input label="Account owner email" type="email" name="ownerEmail" required defaultValue={contact}
            helperText={dealer.accountEmail ? "Used for onboarding invitations and reminders. The existing sign-in email stays the same." : canSave ? "Required to review and send. You can save a draft without an address." : "Used for activation, subscription invitations and reminders."} />
        </div>
        {!review && <div className={`space-y-1 rounded-md border p-3 text-sm ${offer ? "border-border bg-surface-elevated text-text-primary" : "border-premium-gold-500/40 bg-premium-gold-500/5 text-premium-gold-400"}`} aria-live="polite">
          {offer ? (
            <>
              <p><span className="text-2xl font-semibold tabular-nums">{price}</span>{" "}<span className="text-text-secondary">/ month</span></p>
              <p>{timing}</p>
              <p className="text-text-secondary">{signup}</p>
            </>
          ) : blocked || (eligible.length ? "Choose an available dealer plan." : "No registered invitation offer is available for this dealer’s current grant and signup window.")}
        </div>}
        {switchNotice && !review && <p className="text-sm">{switchNotice}</p>}
        <div className="flex flex-wrap gap-2">
          {!review && <Button type="submit" disabled={busy || !offer}>Review invitation</Button>}
          {canSave && <Button type="submit" value="save-draft" variant="ghost"
            disabled={busy || !offer}>{saved ? "Update draft" : "Save draft"}</Button>}
        </div>
      </form>
      {review && offer && email && (
        <section aria-label="Invitation preview" className="space-y-3 rounded-md border border-border bg-surface-elevated p-3 sm:p-4">
          <h5 className="font-semibold">Dealer email preview</h5>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            <dt className="text-text-secondary">To</dt><dd className="break-all">{String(review.get("contact"))}</dd>
            <dt className="text-text-secondary">Subject</dt><dd>{email.subject}</dd>
          </dl>
          <iframe title="Dealer invitation email" sandbox="" referrerPolicy="no-referrer"
            className="h-[min(75vh,48rem)] w-full rounded-md border border-border"
            srcDoc={email.html.replace(/\shref="[^"]*"/gi, "")} />
          {switchNotice && <p className="text-sm text-text-secondary">{switchNotice}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy} onClick={() => submit(review, live ? "Invitation accepted by email provider." : "Staging invitation created. No email sent.")}>
              {live ? "Send invitation" : "Create staging invitation"}
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
