"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import type { BillingSettings, OfferTerms } from "@/lib/dealers/billing/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AdminTable } from "@/components/admin/admin-table";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  OfferFields,
  panel,
  pounds,
  readTerms,
  selectClass,
} from "./billing-offer-fields";

export type SubmitBilling = (form: FormData, success: string) => void;

interface Props {
  settings: BillingSettings;
  submit: SubmitBilling;
  busy: boolean;
  liveBilling?: boolean;
  view: "Offers" | "Settings";
}

const reminders = [
  {
    label: "Complete signup",
    enabled: "signupEmails",
    days: "signupReminderDays",
  },
  {
    label: "First collection",
    enabled: "paymentEmails",
    days: "paymentReminderDays",
  },
  {
    label: "Introductory price ending",
    enabled: "priceEmails",
    days: "priceReminderDays",
  },
] as const;

const secondary =
  "rounded-md border border-border bg-surface-elevated px-3 text-text-primary";
const heading = "text-lg font-semibold text-text-primary";

function paymentSchedule(terms: OfferTerms) {
  const opening =
    terms.id === "continuation"
      ? "After the existing grant"
      : terms.freeMonths
        ? `${terms.freeMonths} calendar ${terms.freeMonths === 1 ? "month" : "months"} free`
        : "From signup";
  const discount = terms.introMonths
    ? `${terms.introMonths} payments of ${pounds(terms.introPence)}, then `
    : "";
  return `${opening} · ${discount}${pounds(terms.monthlyPence)} monthly`;
}

const empty: OfferTerms = {
  id: "",
  name: "",
  tier: "PRO",
  freeMonths: 0,
  introMonths: 0,
  introPence: 0,
  monthlyPence: 4999,
};

export function BillingSettingsView({
  settings,
  submit,
  busy,
  view,
  liveBilling = false,
}: Props) {
  const [editor, setEditor] = useState<string | null>(null);
  const existing = settings.templates.find((t) => t.id === editor);
  function save(next: BillingSettings, success: string) {
    const data = new FormData();
    data.set("op", "settings");
    data.set("settings", JSON.stringify(next));
    submit(data, success);
  }

  if (view === "Offers") {
    return (
      <section className={panel} aria-label="Offer templates">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className={heading}>Offer templates</h3>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={secondary}
            leftIcon={<Plus size={15} aria-hidden />}
            onClick={() => setEditor(crypto.randomUUID())}
          >
            Create template
          </Button>
        </div>
        <AdminTable aria-label="Offer templates">
          <TableHeader>
            <TableRow>
              <TableHead>Template</TableHead>
              <TableHead>Payment schedule</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {settings.templates.map((t) => (
              <TableRow key={t.id}>
                <TableCell className="font-medium text-text-primary">
                  {t.name}
                  {t.id === settings.defaultTemplate && (
                    <Badge variant="info" className="ml-2">
                      Default
                    </Badge>
                  )}
                </TableCell>
                <TableCell className="text-sm text-text-secondary">
                  {paymentSchedule(t)}
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className={secondary}
                    aria-label={`Edit ${t.name}`}
                    onClick={() => setEditor(t.id)}
                  >
                    Edit
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </AdminTable>
        {editor && (
          <form
            key={editor}
            aria-label={existing ? "Edit template" : "Create template"}
            className="space-y-4 rounded-md border border-border border-l-[3px] border-l-neon-blue-500 p-4 sm:p-5"
            onSubmit={(e) => {
              e.preventDefault();
              const next = readTerms(new FormData(e.currentTarget), editor);
              const templates = existing
                ? settings.templates.map((t) => (t.id === editor ? next : t))
                : [...settings.templates, next];
              save({ ...settings, templates }, "Offer template saved.");
            }}
          >
            <h4 className={heading}>
              {existing ? "Edit template" : "Create template"}
            </h4>
            <OfferFields terms={existing ?? empty} />
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy} variant="trust" type="submit">
                Save template
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => setEditor(null)}
              >
                Close
              </Button>
            </div>
          </form>
        )}
      </section>
    );
  }

  return (
    <form
      aria-label="Billing settings"
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const next = {
          ...settings,
          defaultTemplate: String(data.get("defaultTemplate")),
          defaultMode:
            data.get("defaultMode") === "fixed"
              ? ("fixed" as const)
              : ("signup" as const),
        };
        for (const r of reminders) {
          next[r.enabled] = data.has(r.enabled);
          next[r.days] = Number(data.get(r.days));
        }
        save(next, "Billing settings saved.");
      }}
    >
      <div className="grid items-stretch gap-4 md:grid-cols-2">
        <section className={panel}>
          <h3 className={heading}>Signup defaults</h3>
          <label className="block text-sm font-medium">
            Default offer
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
          <label className="block text-sm font-medium">
            Free period starts
            <select
              className={selectClass}
              name="defaultMode"
              defaultValue={settings.defaultMode}
            >
              {!liveBilling && (
                <option value="signup">When signup is completed</option>
              )}
              <option value="fixed">Fixed date</option>
            </select>
          </label>
        </section>
        <section className={panel}>
          <h3 className={heading}>Reminder timing</h3>
          <div className="divide-y divide-border">
            {reminders.map((r) => (
              <div
                key={r.enabled}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <label className="flex items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    className="size-4 accent-neon-blue-500"
                    name={r.enabled}
                    defaultChecked={settings[r.enabled]}
                  />
                  {r.label}
                </label>
                <div className="flex items-center gap-2 text-sm text-text-secondary">
                  <Input
                    type="number"
                    min={0}
                    max={365}
                    step={1}
                    required
                    className="w-16"
                    aria-label={`${r.label} days before`}
                    name={r.days}
                    defaultValue={settings[r.days]}
                  />
                  <span>days before</span>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
      <Button disabled={busy} variant="trust" type="submit">
        Save settings
      </Button>
    </form>
  );
}
