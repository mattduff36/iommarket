import { rollingPackage } from "./ripple-package-register";
import {
  addCalendarMonths,
  LAUNCH_PROMOTION_TIMEZONE as zone,
  wallTimeToUtc,
  type WallTime,
} from "../onboarding/campaign-window";
import type { OfferTerms } from "./types";

const wallFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: zone,
  hourCycle: "h23",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
});

export function localBillingDay(value: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(value);
}

function localParts(value: Date): WallTime {
  const parts = Object.fromEntries(
    wallFormatter
      .formatToParts(value)
      .map((part) => [part.type, Number(part.value)]),
  );
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
  };
}

// Published Isle of Man Government bank holidays. Extend coverage when Treasury
// publishes another year, including exceptional or substitute dates.
// https://iom-web.matrix.squiz.cloud/categories/home-and-neighbourhood/bank-holidays
const bankHolidays: Record<number, ReadonlySet<string>> = {
  2026: new Set(["01-01", "04-03", "04-06", "05-04", "05-25", "06-05", "07-06", "08-31", "12-25", "12-28"]),
  2027: new Set(["01-01", "03-26", "03-29", "05-03", "05-31", "06-11", "07-05", "08-30", "12-27", "12-28"]),
  2028: new Set(["01-03", "04-14", "04-17", "05-01", "05-29", "06-09", "07-05", "08-28", "12-25", "12-26"]),
};

/** Two working days before the provider's previous-calendar-day cutoff. */
export function cancellationDay(first: Date): string | null {
  const { year, month, day } = localParts(first);
  const date = new Date(Date.UTC(year, month - 1, day - 1, 12));
  let remaining = 2;
  while (remaining > 0) {
    date.setUTCDate(date.getUTCDate() - 1);
    if (date.getUTCDay() === 0 || date.getUTCDay() === 6) continue;
    const holidays = bankHolidays[date.getUTCFullYear()];
    if (!holidays) return null;
    if (!holidays.has(date.toISOString().slice(5, 10))) remaining--;
  }
  return localBillingDay(date);
}

export function cancellationNotice(first?: Date): string {
  const day = first && cancellationDay(first);
  return day
    ? "To avoid the first subscription payment, please request cancellation by " + day + "."
    : "To avoid the first subscription payment, please request cancellation two Isle of Man working days before the day preceding payment. Weekends and Isle of Man bank holidays do not count.";
}

/** Exclusive local midnight after the last advertised day, capped by the grant. */
export function billingInvitationExpiry(now: Date, end: Date | null): Date {
  const { year, month, day } = localParts(now);
  const invitationDays = 7;
  const next = new Date(Date.UTC(year, month - 1, day + invitationDays + 1));
  const midnight = wallTimeToUtc({
    year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate(),
    hour: 0, minute: 0,
  }, zone);
  return end && end < midnight ? end : midnight;
}

export function invitationExpiryNotice(expires: Date): string {
  const { hour, minute } = localParts(expires);
  if (!hour && !minute && !expires.getUTCSeconds() && !expires.getUTCMilliseconds()) {
    return "Accept your invitation by " + localBillingDay(new Date(expires.getTime() - 1)) + ".";
  }
  // Existing invitations and short grants can have a part-day cutoff.
  return "Your invitation expires partway through " + localBillingDay(expires) + ".";
}

function validateCount(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error("Invalid number of billing periods.");
  }
}

/** Each renewal uses the original local day, including after a short month. */
export function billingDate(first: Date, cycles: number): Date {
  validateCount(cycles);
  if (!Number.isFinite(first.getTime()))
    throw new Error("Invalid billing date.");
  if (cycles === 0) return new Date(first);

  const wall = addCalendarMonths(localParts(first), cycles);
  let start: Date;
  try {
    start = wallTimeToUtc(wall, zone);
  } catch (error) {
    // The Isle of Man skips the 01:00 hour on the spring clock change.
    if (wall.hour !== 1) throw error;
    start = wallTimeToUtc({ ...wall, hour: 2 }, zone);
  }
  return new Date(
    start.getTime() + first.getUTCSeconds() * 1000 + first.getUTCMilliseconds(),
  );
}

/** Ripple counts whole calendar months from the signup day in Isle of Man time. */
export function rollingFirstDue(signup: Date, months: number) {
  const day = addCalendarMonths({ ...localParts(signup), hour: 0, minute: 0 }, months);
  return wallTimeToUtc(day, zone);
}

export function firstChargeDate(
  terms: OfferTerms,
  mode: "signup" | "fixed" | "grant",
  end: Date | null,
  now: Date,
): Date {
  if (mode === "signup") {
    const rolling = rollingPackage(terms.id);
    if (rolling) return rollingFirstDue(now, rolling.monthsFromSignup);
    return billingDate(now, terms.freeMonths);
  }
  if (!end || !Number.isFinite(end.getTime()) || end <= now) {
    throw new Error("The free period has ended. Request an updated offer.");
  }
  const wall = localParts(end);
  if (
    !wall.hour &&
    !wall.minute &&
    !end.getUTCSeconds() &&
    !end.getUTCMilliseconds()
  ) {
    return new Date(end);
  }
  const next = new Date(Date.UTC(wall.year, wall.month - 1, wall.day + 1));
  return wallTimeToUtc(
    {
      year: next.getUTCFullYear(),
      month: next.getUTCMonth() + 1,
      day: next.getUTCDate(),
      hour: 0,
      minute: 0,
    },
    zone,
  );
}

export function priceAt(terms: OfferTerms, paidCount: number): number {
  validateCount(paidCount);
  return paidCount < terms.introMonths ? terms.introPence : terms.monthlyPence;
}
