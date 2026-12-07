import { COOKIE_CONSENT_STORAGE_KEY, isAnalyticsAllowed, parseCookieConsent } from "@/lib/consent/cookie-consent";

const storageKey = "itrader-search-submissions";
function analyticsAllowed() {
  return isAnalyticsAllowed(parseCookieConsent(localStorage.getItem(COOKIE_CONSENT_STORAGE_KEY)));
}
function pending(): string[] {
  const value: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? "[]");
  return Array.isArray(value) ? value.filter((s): s is string => typeof s === "string").slice(-16) : [];
}

export function demandSearchUrl(href: string): string {
  try {
    if (!analyticsAllowed()) return href;
    const url = new URL(href, location.origin);
    const id = crypto.randomUUID();
    sessionStorage.setItem(storageKey, JSON.stringify([...pending().slice(-15), id]));
    url.searchParams.set("submission", id);
    return url.pathname + url.search;
  } catch { return href; }
}

export function consumeSearchSubmission(id: string): boolean {
  try {
    const ids = pending();
    if (!ids.includes(id)) return false;
    const remaining = ids.filter(other => other !== id);
    if (remaining.length) sessionStorage.setItem(storageKey, JSON.stringify(remaining));
    else sessionStorage.removeItem(storageKey);
    return analyticsAllowed();
  } catch { return false; }
}
