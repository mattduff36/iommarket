import { describe, expect, it } from "vitest";
import {
  billingDate,
  cancellationDay,
  cancellationNotice,
  billingInvitationExpiry,
  invitationExpiryNotice,
  firstChargeDate,
  priceAt,
} from "@/lib/dealers/billing/schedule";
import type { OfferTerms } from "@/lib/dealers/billing/types";

const terms: OfferTerms = {
  id: "intro",
  name: "Intro",
  tier: "PRO",
  freeMonths: 0,
  introMonths: 6,
  introPence: 2499,
  monthlyPence: 4999,
};
const now = new Date("2026-01-31T12:04:00Z");

describe("dealer billing schedule", () => {
  it.each([
    ["2026-06-01T23:00:00Z", "28 May 2026"], // Tuesday local; skip weekend.
    ["2027-01-01T14:00:00Z", "29 December 2026"],
    ["2027-01-02T00:00:00Z", "30 December 2026"],
    ["2026-10-25T00:30:00Z", "22 October 2026"],
    ["2027-06-15T00:00:00Z", "9 June 2027"], // TT and weekend.
    ["2027-07-08T00:00:00Z", "2 July 2027"], // Tynwald Day.
    ["2027-03-31T00:00:00Z", "24 March 2027"], // Easter and DST.
    ["2028-01-06T00:00:00Z", "31 December 2027"], // New Year substitute.
  ])("backs up two working days from the day before %s", (date, deadline) => {
    expect(cancellationDay(new Date(date))).toBe(deadline);
  });

  it("explains the rule without guessing holidays outside the published calendar", () => {
    expect(cancellationDay(new Date("2029-03-09"))).toBeNull();
    expect(cancellationNotice(new Date("2029-03-09"))).toContain("Isle of Man working days");
  });

  it("keeps an uncapped invitation valid through its advertised local date across DST", () => {
    const expiry = billingInvitationExpiry(new Date("2026-03-22T23:30:00Z"), null);
    expect(expiry.toISOString()).toBe("2026-03-29T23:00:00.000Z");
    expect(invitationExpiryNotice(expiry)).toContain("by 29 March 2026");
  });

  it("preserves an earlier part-day grant cutoff and describes its expiry without a time", () => {
    const cap = new Date("2027-01-01T18:26:00Z");
    expect(billingInvitationExpiry(new Date("2026-12-28T12:00:00Z"), cap)).toEqual(cap);
    expect(invitationExpiryNotice(cap)).toBe("Your invitation expires partway through 1 January 2027.");
  });

  it("starts six discounted payments immediately unless a grant is assigned", () => {
    expect(firstChargeDate(terms, "signup", null, now)).toEqual(now);
    expect(Array.from({ length: 7 }, (_, n) => priceAt(terms, n))).toEqual([
      2499, 2499, 2499, 2499, 2499, 2499, 4999,
    ]);
  });

  it("anchors to the initial day and Isle of Man wall clock", () => {
    expect(billingDate(now, 1).toISOString()).toBe("2026-02-28T12:04:00.000Z");
    expect(billingDate(now, 2).toISOString()).toBe("2026-03-31T11:04:00.000Z");
    const threeMonths = firstChargeDate(
      { ...terms, freeMonths: 3 },
      "signup",
      null,
      now,
    );
    expect(threeMonths.toISOString()).toBe("2026-04-30T11:04:00.000Z");
  });

  it("moves a missing spring wall-clock time forward by one hour", () => {
    const renewal = billingDate(new Date("2025-12-29T01:17:43.034Z"), 3);
    expect(renewal.toISOString()).toBe("2026-03-29T01:17:43.034Z");
  });

  it("preserves local midnight and rounds part-day expiries up across the clock change", () => {
    const midnight = firstChargeDate(
      terms,
      "grant",
      new Date("2026-03-29T00:00:00Z"),
      now,
    );
    const partDay = firstChargeDate(
      terms,
      "fixed",
      new Date("2026-03-29T00:00:00.001Z"),
      now,
    );
    const summer = firstChargeDate(
      terms,
      "grant",
      new Date("2026-06-01T23:00:00Z"),
      now,
    );
    expect(midnight.toISOString()).toBe("2026-03-29T00:00:00.000Z");
    expect(partDay.toISOString()).toBe("2026-03-29T23:00:00.000Z");
    expect(summer.toISOString()).toBe("2026-06-01T23:00:00.000Z");
  });

  it("rejects missing or elapsed fixed ends and invalid billing sequences", () => {
    expect(() => firstChargeDate(terms, "fixed", null, now)).toThrow();
    expect(() => firstChargeDate(terms, "grant", now, now)).toThrow();
    expect(() => billingDate(now, -1)).toThrow();
    expect(() => priceAt(terms, 0.5)).toThrow();
  });
});
