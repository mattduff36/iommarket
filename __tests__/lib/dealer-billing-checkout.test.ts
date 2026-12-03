import { describe, expect, it } from "vitest";
import { dealerCheckoutQuote } from "@/lib/dealers/billing/checkout";
import { defaults } from "@/lib/dealers/billing/types";

const now = new Date("2026-12-02T14:00:00Z");
const standard = defaults.templates.find((t) => t.id === "month")!;
const half = defaults.templates.find((t) => t.id === "half")!;

describe("dealer checkout terms", () => {
  it("charges the introductory rate immediately and quotes the full rate from payment seven", () => {
    expect(dealerCheckoutQuote(half, "signup", null, now)).toMatchObject({
      deferred: false,
      todayPence: 2499,
      firstPence: 2499,
      firstDay: "2 December 2026",
      regularDay: "2 June 2027",
    });
  });
  it("keeps the card check separate from monthly payments for every deferred start", () => {
    const later = new Date("2026-12-17T12:00:00Z");
    for (const mode of ["grant", "fixed"] as const) {
      expect(dealerCheckoutQuote(half, mode, later, now)).toMatchObject({
        todayPence: 1,
        firstPence: 2499,
        firstDay: "18 December 2026",
        regularDay: "18 June 2027",
      });
    }
    expect(dealerCheckoutQuote(standard, "signup", null, now)).toMatchObject({
      deferred: true,
      todayPence: 1,
      firstPence: 4999,
      firstDay: "2 January 2027",
    });
  });
  it("revalidates prices and the displayed day, independently of JSON object order", () => {
    const quote = (terms = standard, time = now) =>
      dealerCheckoutQuote(terms, "signup", null, time).confirmation;
    expect(
      quote(
        Object.fromEntries(
          Object.entries(standard).reverse(),
        ) as typeof standard,
      ),
    ).toBe(quote());
    expect(quote(standard, new Date("2026-12-02T15:00:00Z"))).toBe(quote());
    expect(quote(standard, new Date("2026-12-03T00:00:00Z"))).not.toBe(quote());
    expect(quote({ ...standard, monthlyPence: 5999 })).not.toBe(quote());
  });
});
