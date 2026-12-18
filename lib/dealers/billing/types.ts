import { z } from "zod";
const months = z.number().int().min(0).max(120);
const pence = z.number().int().min(0).max(1_000_000);
export const termsSchema = z
  .object({
    id: z.string().min(1).max(100),
    name: z.string().trim().min(1).max(100),
    tier: z.enum(["STARTER", "PRO"]),
    freeMonths: months,
    introMonths: months,
    introPence: pence,
    monthlyPence: pence.min(1),
  })
  .refine(
    (t) => !t.introMonths || t.introPence > 0,
    "Enter the introductory price.",
  );
export type OfferTerms = z.infer<typeof termsSchema>;
const days = z.number().int().min(0).max(365);
export const settingsSchema = z
  .object({
    templates: z.array(termsSchema).min(1).max(100),
    defaultTemplate: z.string(),
    defaultMode: z.enum(["signup", "fixed"]),
    signupReminderDays: days,
    paymentReminderDays: days,
    priceReminderDays: days,
    signupEmails: z.boolean(),
    paymentEmails: z.boolean(),
    priceEmails: z.boolean(),
  })
  .refine(
    (s) =>
      s.templates.some((t) => t.id === s.defaultTemplate) &&
      new Set(s.templates.map((t) => t.id)).size === s.templates.length,
  );
export type BillingSettings = z.infer<typeof settingsSchema>;
export type BillingMode = "signup" | "fixed" | "grant";
export interface BillingOffer {
  updatedAt?: string;
  id: string;
  contact: string;
  status: string;
  terms: OfferTerms;
  mode: BillingMode;
  fixedEnd: string | null;
  firstDue: string | null;
  nextDue: string | null;
  paidCount: number;
  ripplePending?: boolean;
  liveCampaign?: boolean;
  delivery?: import("./invitation-delivery").DeliveryState;
  canCheckDelivery?: boolean;
  verificationAfter?: string;
  history: { at: string; message: string }[];
}
export interface BillingDealer {
  slug?: string;
  agreedOffer?: { firstDay: string; contact: string };
  tier: "STARTER" | "PRO";
  id: string;
  name: string;
  email: string;
  accountEmail?: string;
  paid: boolean;
  preview: boolean;
  paused: boolean;
  grantEnd: string | null;
  grantDateEditable?: boolean;
  offer: BillingOffer | null;
}
const pro = {
  tier: "PRO" as const,
  monthlyPence: 4999,
  introMonths: 0,
  introPence: 0,
};
export const defaults: BillingSettings = {
  templates: [
    {
      ...pro,
      id: "continuation",
      name: "Existing grant continuation",
      freeMonths: 0,
    },
    { ...pro, id: "month", name: "One month free", freeMonths: 1 },
    { ...pro, id: "quarter", name: "Three months free", freeMonths: 3 },
    {
      ...pro,
      id: "half",
      name: "Six months half price",
      freeMonths: 0,
      introMonths: 6,
      introPence: 2499,
    },
  ],
  defaultTemplate: "month",
  defaultMode: "signup",
  signupReminderDays: 7,
  paymentReminderDays: 7,
  priceReminderDays: 14,
  signupEmails: true,
  paymentEmails: true,
  priceEmails: true,
};
