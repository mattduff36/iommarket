import { describe, expect, it } from "vitest";
import { dealerBillingEmail } from "@/lib/email/dealer-billing";

const now = new Date("2026-12-02T09:00:00Z");
const end = new Date("2027-01-01T18:26:00Z");
const terms = { id: "pro", name: "Standard", tier: "PRO", freeMonths: 0, introMonths: 0, introPence: 0, monthlyPence: 4999 };
const offer = { dealerName: "H&H Motorcycles", terms, mode: "grant", fixedEnd: end, expiresAt: new Date("2026-12-09T09:00:00Z") };

describe("dealer billing customer mail", () => {
  it("describes the £1 signup payment and rolling monthly schedule in invitation and reminder emails", () => {
    const rolling = { ...offer, mode: "signup", fixedEnd: null, terms: {
      ...terms, id: "BB930FFCDBF14D05", tier: "STARTER", monthlyPence: 2999, freeMonths: 1,
    } };
    for (const kind of ["invitation", "signupReminder"] as const) {
      const { text } = dealerBillingEmail(rolling, kind, now);
      expect(text).toContain("You pay £1.00 when you complete signup.");
      expect(text).toContain("£29.99 is due 1 calendar month after you complete signup");
      expect(text).not.toContain("1p card check");
    }
  });
  it("identifies the profile, uses the protected grant schedule and brands both versions", () => {
    const mail = dealerBillingEmail(offer, "invitation", now, "https://itrader.dev/dealer/billing-offer");
    expect(mail.subject).toContain("H&H Motorcycles");
    expect(mail.text).toContain("£49.99 is due on 2 January 2027");
    expect(mail.text).toContain("1p card check");
    for (const body of [mail.html, mail.text]) {
      expect(body).toContain("Your dealer invitation");
      expect(body).not.toContain("request cancellation");
      expect(body).toContain("https://itrader.im/dealer-terms");
      expect(body).toContain("Your invitation stays open");
      expect(body.indexOf("Cancellation policy")).toBeGreaterThan(body.indexOf("Review your offer"));
    }
    expect(mail.html).toContain('href="https://itrader.im/dealer-terms"');
    expect(mail.html).toContain("logo-itrader");
    expect(mail.html).toContain("H&amp;H Motorcycles");
    expect(mail.html).toContain("https://itrader.dev/dealer/billing-offer");
    expect(mail.text).not.toMatch(/simulated|staging|refund/i);
  });
  it("links to the policy and keeps the first payment date at local midnight", () => {
    const summer = { ...offer, fixedEnd: new Date("2027-05-31T23:00:00Z") };
    const { text } = dealerBillingEmail(summer, "invitation", now);
    expect(text).toContain("£49.99 is due on 1 June 2027");
    expect(text).toContain("Cancellation policy");
  });
  it("describes a signup-relative trial without promising a date before acceptance", () => {
    const mail = dealerBillingEmail({ ...offer, mode: "signup", terms: { ...terms, freeMonths: 3 } }, "signupReminder", now);
    expect(mail.text).toContain("3 calendar months after you complete signup");
    expect(mail.text).toContain("most recent iTrader invitation");
    expect(mail.text).toContain("https://itrader.im/dealer-terms");
    expect(mail.text).not.toContain("request cancellation");
    expect(mail.text).toContain("1p card check");
  });
  it("takes the introductory amount immediately for a signup without a trial", () => {
    const mail = dealerBillingEmail({ ...offer, mode: "signup", terms: { ...terms, introMonths: 6, introPence: 2499 } }, "invitation", now);
    expect(mail.text).toContain("£24.99 is due when you complete signup");
    expect(mail.text).toContain("6 monthly payments of £24.99, then £49.99 monthly");
    expect(mail.text).not.toContain("1p card check");
  });
  it("uses the accepted schedule for both post-signup reminders", () => {
    const arranged = { ...offer, terms: { ...terms, introMonths: 6, introPence: 2499 }, firstDue: new Date("2027-01-31T00:00:00Z") };
    expect(dealerBillingEmail(arranged, "firstPayment", now).text).toContain("£24.99 is due on 31 January 2027");
    const text = dealerBillingEmail(arranged, "fullPrice", now).text;
    expect(text).toContain("£49.99 on 31 July 2027");
    expect(text).not.toContain("card check");
  });
});
