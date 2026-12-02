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

/** Use the previous Isle of Man calendar date, including around clock changes. */
export function cancellationDay(first: Date): string {
  const { year, month, day } = localParts(first);
  return localBillingDay(new Date(Date.UTC(year, month - 1, day - 1, 12)));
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

export function firstChargeDate(
  terms: OfferTerms,
  mode: "signup" | "fixed" | "grant",
  end: Date | null,
  now: Date,
): Date {
  if (mode === "signup") return billingDate(now, terms.freeMonths);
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
