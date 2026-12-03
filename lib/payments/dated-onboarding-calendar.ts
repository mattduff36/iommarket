import { wallTimeToUtc } from "@/lib/dealers/onboarding/campaign-window";
import { billingDate } from "@/lib/dealers/billing/schedule";

const zone = "Europe/Isle_of_Man";
const dayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: zone,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function rippleDayStart(input: string | null | undefined): Date {
  let day = input ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(day)) {
      throw new Error("Missing or invalid Ripple billing date");
    }
    // Date.parse normalizes invalid month-day combinations, including 30 February.
    const originalDate = day.slice(0, 10);
    const parsedDate = new Date(originalDate + "T00:00:00Z");
    if (!Number.isFinite(+parsedDate) || parsedDate.toISOString().slice(0, 10) !== originalDate) {
      throw new Error("Invalid Ripple billing date");
    }
    const instant = new Date(day);
    if (!Number.isFinite(instant.getTime())) throw new Error("Invalid Ripple billing date");
    day = dayFormat.format(instant);
  }
  const [year, month, date] = day.split("-").map(Number);
  return wallTimeToUtc({ year, month, day: date, hour: 0, minute: 0 }, zone);
}

/** Coverage is anchored to the billed cycle, regardless of the order of webhook delivery. */
export function datedChargeEnd(first: Date, collected: Date, reported?: string | null): Date {
  if (collected < first) throw new Error("Payment predates the first billing day");
  const [year, month] = dayFormat.format(first).split("-").map(Number);
  const [paidYear, paidMonth] = dayFormat.format(collected).split("-").map(Number);
  const cycles = (paidYear - year) * 12 + paidMonth - month;
  const current = billingDate(first, cycles);
  const end = current > collected ? current : billingDate(first, cycles + 1);
  if (reported && rippleDayStart(reported).getTime() !== end.getTime()) {
    throw new Error("Unexpected next billing date for recurring charge");
  }
  return end;
}
