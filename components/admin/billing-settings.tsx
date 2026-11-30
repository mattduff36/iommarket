"use client";

import { useState } from "react";
import type { BillingSettings, OfferTerms } from "@/lib/dealers/billing/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  grid,
  OfferFields,
  panel,
  readTerms,
  selectClass,
  termsText,
} from "./billing-offer-fields";

export type SubmitBilling = (form: FormData, success: string) => void;

interface Props {
  settings: BillingSettings;
  submit: SubmitBilling;
  busy: boolean;
  view: "Offers" | "Settings";
}

const reminders = [
  {
    label: "Signup reminder",
    enabled: "signupEmails",
    days: "signupReminderDays",
  },
  {
    label: "First payment reminder",
    enabled: "paymentEmails",
    days: "paymentReminderDays",
  },
  {
    label: "Full-price reminder",
    enabled: "priceEmails",
    days: "priceReminderDays",
  },
] as const;

export function BillingSettingsView({ settings, submit, busy, view }: Props) {
  const [templateId, setTemplateId] = useState(settings.defaultTemplate);
  const isNew = templateId === "";
  const empty: OfferTerms = {
    id: "",
    name: "",
    tier: "PRO",
    freeMonths: 0,
    introMonths: 0,
    introPence: 0,
    monthlyPence: 4999,
  };
  const chosen = settings.templates.find((t) => t.id === templateId) ?? empty;

  function save(next: BillingSettings, success: string) {
    const data = new FormData();
    data.set("op", "settings");
    data.set("settings", JSON.stringify(next));
    submit(data, success);
  }

  if (view === "Offers")
    return (
      <section className={panel}>
        <h3 className="text-lg font-semibold">Offer templates</h3>
        <label>
          Template
          <select
            className={selectClass}
            value={templateId}
            onChange={(e) => setTemplateId(e.target.value)}
          >
            {settings.templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
            <option value="">Create a new template</option>
          </select>
        </label>
        <form
          key={templateId}
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            const next = readTerms(
              new FormData(e.currentTarget),
              isNew ? crypto.randomUUID() : templateId,
            );
            const templates = isNew
              ? [...settings.templates, next]
              : settings.templates.map((t) => (t.id === templateId ? next : t));
            save({ ...settings, templates }, "Offer template saved.");
          }}
        >
          <OfferFields terms={chosen} />
          <Button disabled={busy} type="submit">
            {isNew ? "Create template" : "Save template"}
          </Button>
        </form>
        <details>
          <summary>Current offer wording</summary>
          <ul className="mt-2 space-y-2 text-sm">
            {settings.templates.map((t) => (
              <li key={t.id}>
                <strong>{t.name}</strong> · {termsText(t)}
              </li>
            ))}
          </ul>
        </details>
      </section>
    );

  return (
    <form
      className={panel}
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const next: BillingSettings = {
          ...settings,
          defaultTemplate: String(data.get("defaultTemplate")),
          defaultMode: data.get("defaultMode") === "fixed" ? "fixed" : "signup",
        };
        for (const reminder of reminders) {
          next[reminder.enabled] = data.has(reminder.enabled);
          next[reminder.days] = Number(data.get(reminder.days));
        }
        save(next, "Billing settings saved.");
      }}
    >
      <h3 className="text-lg font-semibold">Defaults and reminders</h3>
      <div className={grid}>
        <label>
          Default new-dealer template
          <select
            className={selectClass}
            name="defaultTemplate"
            defaultValue={settings.defaultTemplate}
          >
            {settings.templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Default start rule
          <select
            className={selectClass}
            name="defaultMode"
            defaultValue={settings.defaultMode}
          >
            <option value="signup">On completed signup</option>
            <option value="fixed">Use an agreed end date</option>
          </select>
        </label>
      </div>
      {reminders.map((r) => (
        <div className={`${grid} items-center`} key={r.enabled}>
          <label>
            <input
              type="checkbox"
              name={r.enabled}
              defaultChecked={settings[r.enabled]}
            />{" "}
            {r.label} enabled
          </label>
          <Input
            type="number"
            min={0}
            step={1}
            required
            name={r.days}
            label={`${r.label} days in advance`}
            defaultValue={settings[r.days]}
          />
        </div>
      ))}
      <Button disabled={busy} type="submit">
        Save settings
      </Button>
    </form>
  );
}
