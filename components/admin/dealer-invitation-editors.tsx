"use client";

import { localBillingDay } from "@/lib/dealers/billing/schedule";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { SubmitBilling } from "./billing-settings";
import type { BillingDealer } from "@/lib/dealers/billing/types";
import { effectiveBillingContact } from "@/lib/dealers/billing/contact";
import { formatGrantEnd, grantEndAfterDay, grantLastDay } from "@/lib/dealers/billing/grant-dates";

type Props = { dealer: BillingDealer; busy: boolean; submit: SubmitBilling };

function InlineEditor({ label, value, display, type, busy, editable, needsAttention = false, allowSameDay = false, preview, onSave }: {
  label: string;
  value: string;
  display: string;
  type: "email" | "date";
  busy: boolean;
  editable: boolean;
  needsAttention?: boolean;
  allowSameDay?: boolean;
  preview?: (value: string) => React.ReactNode;
  onSave: (value: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  return (
    <div className={`min-w-0 rounded-md border p-3 ${needsAttention ? "border-premium-gold-500/40 bg-premium-gold-500/5" : "border-border bg-surface-elevated"}`}>
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <p className="text-xs font-medium text-text-secondary">{label}</p>
          {!editing && (
            <p className={`break-words text-sm font-medium ${needsAttention ? "text-premium-gold-400" : "text-text-primary"}`}>{display}</p>
          )}
        </div>
        {editable && !editing && (
          <Button type="button" variant="ghost" size="sm" className="shrink-0" aria-label={`Edit ${label.toLowerCase()}`}
            disabled={busy} onClick={() => { setDraft(value); setEditing(true); }}>Edit</Button>
        )}
      </div>
      {editing && (
        <form className="mt-2 space-y-2" onSubmit={event => {
          event.preventDefault();
          onSave(draft.trim());
        }}>
          <Input type={type} value={draft} required autoFocus disabled={busy}
            aria-label={type === "date" ? "Last day of free access" : label}
            helperText={type === "date" ? "Free access includes this whole day, Isle of Man time." : undefined}
            onChange={event => setDraft(event.target.value)} />
          {draft && draft !== value && preview?.(draft)}
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy || !draft.trim() || (!allowSameDay && draft.trim().toLowerCase() === value.toLowerCase())}>Save</Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>Cancel</Button>
          </div>
        </form>
      )}
    </div>
  );
}

export function BillingEmailEditor({ dealer, busy, submit }: Props) {
  const value = effectiveBillingContact({ accountEmail: dealer.email, agreedContact: dealer.agreedOffer?.contact });
  return <InlineEditor key={dealer.id + value} label="Billing email" type="email" value={value}
    display={value || "Required to review invitation"} needsAttention={!value} editable busy={busy} onSave={next => {
      const form = new FormData();
      form.set("op", "contact");
      form.set("dealerId", dealer.id);
      form.set("expectedEmail", value);
      form.set("email", next);
      submit(form, "Billing email saved.");
    }} />;
}

export function FreeGrantEditor({ dealer, busy, submit }: Props) {
  const end = dealer.grantEnd ? new Date(dealer.grantEnd) : null;
  const value = end ? grantLastDay(end) : "";
  const partialDay = Boolean(end && grantEndAfterDay(value).getTime() !== end.getTime());
  const display = end ? formatGrantEnd(end) : "No current free grant";
  const lockedByOffer = dealer.offer && !["INVITED","DRAFT", "WITHDRAWN", "CANCELLED", "ON_HOLD"].includes(dealer.offer.status);
  const editable = Boolean(!dealer.paid && !dealer.agreedOffer && !dealer.offer?.ripplePending && !lockedByOffer && (!end || dealer.grantDateEditable !== false));
  return <div><InlineEditor
    preview={day => dealer.offer?.status === "INVITED" && dealer.offer.mode !== "signup" && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
      <p role="status" className="rounded border border-border p-3 text-sm">
        Proposed first payment · {localBillingDay(grantEndAfterDay(day))}. The invitation link stays the same.
        {" "}Notice preview for {dealer.email || "missing owner email"}. Only registered payment dates can be saved.
      </p>}
    key={dealer.id + dealer.grantEnd} label="Current free grant" type="date" value={value}
    display={display} editable={editable} busy={busy} allowSameDay={partialDay} onSave={next => {
      const form = new FormData();
      form.set("op", "edit-grant");
      form.set("dealerId", dealer.id);
      form.set("expectedEnd", dealer.grantEnd ?? "");
      form.set("lastDay", next);
      submit(form, "Free grant end date saved.");
    }} />
    {end && !editable && <p className="mt-1 text-xs text-text-secondary">{dealer.agreedOffer ? "The agreed payment schedule is protected." : lockedByOffer || dealer.offer?.ripplePending
      ? "Resolve the current invitation or billing arrangement before editing the grant."
      : "Only a single active manual grant can be edited here."}</p>}
  </div>;
}
