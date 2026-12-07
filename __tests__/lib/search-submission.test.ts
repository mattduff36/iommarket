// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import { demandSearchUrl, consumeSearchSubmission } from "@/lib/analytics/search-submission";
import { buildCookieConsent, COOKIE_CONSENT_STORAGE_KEY } from "@/lib/consent/cookie-consent";

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
it("records distinct deliberate submissions once even when their destinations are identical", () => {
  localStorage.setItem(COOKIE_CONSENT_STORAGE_KEY,JSON.stringify(buildCookieConsent(true)));
  const getId=() => new URL(demandSearchUrl("/search?q=private"),location.origin).searchParams.get("submission")!;
  const a=getId(), b=getId();
  expect(a).toBeTruthy();expect(b).not.toBe(a);
  expect(JSON.stringify(sessionStorage)).not.toContain("private");
  expect(consumeSearchSubmission(a)).toBe(true);
  expect(consumeSearchSubmission(a)).toBe(false);
  expect(consumeSearchSubmission(b)).toBe(true);
});
it("ignores shared links, ordinary visits, denied and withdrawn consent", () => {
  expect(demandSearchUrl("/search?q=Ford")).toBe("/search?q=Ford");
  expect(consumeSearchSubmission("shared")).toBe(false);
  localStorage.setItem(COOKIE_CONSENT_STORAGE_KEY,JSON.stringify(buildCookieConsent(true)));
  const id=new URL(demandSearchUrl("/search"), location.origin).searchParams.get("submission")!;
  localStorage.setItem(COOKIE_CONSENT_STORAGE_KEY,JSON.stringify(buildCookieConsent(false)));
  expect(consumeSearchSubmission(id)).toBe(false);
  expect(sessionStorage.length).toBe(0);
});
