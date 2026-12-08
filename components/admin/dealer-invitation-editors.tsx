"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { SubmitBilling } from "./billing-settings";
import type { BillingDealer } from "@/lib/dealers/billing/types";
import { formatGrantEnd, grantEndAfterDay, grantLastDay } from "@/lib/dealers/billing/grant-dates";

type Props = { dealer: BillingDealer; busy: boolean; submit: SubmitBilling };

function InlineEditor({ label, value, display, type, busy, editable, allowSameDay = false, onSave }: {
  label: string;
  value: string;
  display: string;
  type: "email" | "date";
  busy: boolean;
  editable: boolean;
  allowSameDay?: boolean;
  onSave: (value: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex items-center gap-2">
        <span className="text-sm font-medium">{label}</span>
        {editable && !editing && (
          <Button type="button" variant="ghost" size="sm" aria-label={`Edit ${label.toLowerCase()}`}
            disabled={busy} onClick={() => { setDraft(value); setEditing(true); }}>Edit</Button>
        )}
      </div>
      {editing ? (
        <form className="space-y-2" onSubmit={event => {
          event.preventDefault();
          onSave(draft.trim());
        }}>
          <Input type={type} value={draft} required autoFocus disabled={busy}
            aria-label={type === "date" ? "Last day of free access" : label}
            helperText={type === "date" ? "Free access includes this whole day, Isle of Man time." : undefined}
            onChange={event => setDraft(event.target.value)} />
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy || !draft.trim() || (!allowSameDay && draft.trim().toLowerCase() === value.toLowerCase())}>Save</Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>Cancel</Button>
          </div>
        </form>
      ) : <p className="break-words text-sm text-text-secondary">{display}</p>}
    </div>
  );
}

export function BillingEmailEditor({ dealer, busy, submit }: Props) {
  const email = dealer.agreedOffer?.contact || dealer.email;
  const value = email && !/\.preview$/i.test(email) ? email : "";
  return <InlineEditor key={dealer.id + value} label="Billing email" type="email" value={value}
    display={value || "Missing"} editable busy={busy} onSave={next => {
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
  const lockedByOffer = dealer.offer && !["DRAFT", "WITHDRAWN", "CANCELLED", "ON_HOLD"].includes(dealer.offer.status);
  const editable = Boolean(end && !lockedByOffer && dealer.grantDateEditable !== false);
  return <div><InlineEditor key={dealer.id + dealer.grantEnd} label="Current free grant" type="date" value={value}
    display={display} editable={editable} busy={busy} allowSameDay={partialDay} onSave={next => {
      const form = new FormData();
      form.set("op", "edit-grant");
      form.set("dealerId", dealer.id);
      form.set("expectedEnd", dealer.grantEnd!);
      form.set("lastDay", next);
      submit(form, "Free grant end date saved.");
    }} />
    {end && !editable && <p className="mt-1 text-xs text-text-secondary">{lockedByOffer
      ? "Resolve the current invitation or billing arrangement before editing the grant."
      : "Only a single active manual grant can be edited here."}</p>}
  </div>;
}
