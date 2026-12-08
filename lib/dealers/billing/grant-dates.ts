import { formatIsleOfManDateTime, LAUNCH_PROMOTION_TIMEZONE, wallTimeToUtc } from "../onboarding/campaign-window";
import { localBillingDay } from "./schedule";

const inputDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: LAUNCH_PROMOTION_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit",
});

/** The last local calendar day with any access, including legacy part-day grants. */
export function grantLastDay(expiresAt: Date) {
  return inputDate.format(new Date(expiresAt.getTime() - 1));
}

/** Called with a validated YYYY-MM-DD. Calendar arithmetic preserves local midnight over DST. */
export function grantEndAfterDay(day: string) {
  const next = new Date(day + "T00:00:00Z");
  next.setUTCDate(next.getUTCDate() + 1);
  return wallTimeToUtc({
    year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate(),
    hour: 0, minute: 0,
  }, LAUNCH_PROMOTION_TIMEZONE);
}

export function formatGrantEnd(expiresAt: Date) {
  if (grantEndAfterDay(grantLastDay(expiresAt)).getTime() === expiresAt.getTime())
    return "Through " + localBillingDay(new Date(expiresAt.getTime() - 1));
  return "Ends " + formatIsleOfManDateTime(expiresAt);
}

export function starterGrantSwitchNotice(grantEnd: Date) {
  return "When payment setup is confirmed, access switches from Dealer Pro to Dealer Starter immediately. The first monthly payment cannot be taken before the current grant ends on " +
    formatIsleOfManDateTime(grantEnd) + ".";
}
