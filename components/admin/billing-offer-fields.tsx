"use client";

import { Input } from "@/components/ui/input";
import type { OfferTerms } from "@/lib/dealers/billing/types";
import { rollingPackage } from "@/lib/dealers/billing/ripple-package-register";

export const panel =
  "space-y-4 rounded-lg border border-border bg-surface p-4 shadow-low sm:p-5";
export const selectClass =
  "mt-1 block h-10 w-full rounded-md border border-border bg-surface-elevated px-3 text-sm font-normal text-text-primary focus-visible:outline-2 focus-visible:outline-neon-blue-500";
export const grid = "grid gap-4 sm:grid-cols-2";
const money = new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: "GBP",
});
const date = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Isle_of_Man",
  dateStyle: "medium",
  timeStyle: "short",
});

export const pounds = (pence: number) => money.format(pence / 100);
export const dateLabel = (iso: string | null) =>
  iso ? date.format(new Date(iso)) : "—";

export function termsText(t: OfferTerms) {
  const setup = rollingPackage(t.id);
  if (setup) return `${pounds(setup.setupPence)} at signup, then ${pounds(t.monthlyPence)} monthly after ${t.freeMonths} calendar ${t.freeMonths === 1 ? "month" : "months"}.`;
  const free = t.freeMonths
    ? `${t.freeMonths} calendar month${t.freeMonths === 1 ? "" : "s"} free. `
    : "";
  const intro = t.introMonths
    ? `${t.introMonths} monthly payments of ${pounds(t.introPence)}, then `
    : "";
  return `${free}${intro}${pounds(t.monthlyPence)} monthly for Dealer ${t.tier === "PRO" ? "Pro" : "Starter"}.`;
}

export function readTerms(data: FormData, id: string): OfferTerms {
  return {
    id,
    name: String(data.get("name") ?? "").trim(),
    tier: data.get("tier") === "STARTER" ? "STARTER" : "PRO",
    freeMonths: Number(data.get("freeMonths")),
    introMonths: Number(data.get("introMonths")),
    introPence: Math.round(Number(data.get("introPrice")) * 100),
    monthlyPence: Math.round(Number(data.get("monthlyPrice")) * 100),
  };
}

export function OfferFields({ terms }: { terms: OfferTerms }) {
  return (
    <div className={grid}>
      <Input
        label="Offer name"
        required
        maxLength={100}
        name="name"
        defaultValue={terms.name}
      />
      <label className="text-sm font-medium text-text-primary">
        Dealer plan
        <select className={selectClass} name="tier" defaultValue={terms.tier}>
          <option value="PRO">Dealer Pro</option>
          <option value="STARTER">Dealer Starter</option>
        </select>
      </label>
      <Input
        label="Free calendar months"
        name="freeMonths"
        type="number"
        min={0}
        step={1}
        max={120}
        required
        defaultValue={terms.freeMonths}
      />
      <Input
        label="Introductory monthly payments"
        name="introMonths"
        type="number"
        min={0}
        step={1}
        max={120}
        required
        defaultValue={terms.introMonths}
      />
      <Input
        label="Introductory monthly price (£)"
        name="introPrice"
        type="number"
        min="0"
        step="0.01"
        max={10000}
        required
        defaultValue={(terms.introPence / 100).toFixed(2)}
      />
      <Input
        label="Ongoing monthly price (£)"
        name="monthlyPrice"
        type="number"
        min="0.01"
        step="0.01"
        max={10000}
        required
        defaultValue={(terms.monthlyPence / 100).toFixed(2)}
      />
    </div>
  );
}
