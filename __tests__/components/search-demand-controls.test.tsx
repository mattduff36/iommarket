// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SearchControls } from "@/components/marketplace/search/search-controls";
import { ListingResultsClient } from "@/components/marketplace/search/listing-results-client";
import { buildCookieConsent, COOKIE_CONSENT_STORAGE_KEY } from "@/lib/consent/cookie-consent";
const { push } = vi.hoisted(() => ({push:vi.fn()}));
vi.mock("@/components/navigation/navigation-pending", () => ({useNavigationRouter:() => ({push})}));
vi.mock("next/navigation", () => ({useRouter:() => ({push})}));
vi.mock("@/lib/analytics/track-client", () => ({trackMarketplaceEvent:vi.fn()}));
beforeEach(() => {
  push.mockClear();sessionStorage.clear();
  localStorage.setItem(COOKIE_CONSENT_STORAGE_KEY,JSON.stringify(buildCookieConsent(true)));
});
afterEach(() => {cleanup();localStorage.clear();});
it("marks Include sold as a committed filter and leaves sorting outside the submission count", () => {
  render(<ListingResultsClient initialListings={[]} total={0} pageSize={12} queryParams={{}} />);
  fireEvent.click(screen.getByRole("checkbox",{name:"Include sold"}));
  expect(push.mock.lastCall?.[0]).toMatch(/includeSold=true.+submission=/);
  fireEvent.change(screen.getByRole("combobox",{name:"Sort by"}),{target:{value:"price-asc"}});
  expect(push.mock.lastCall?.[0]).not.toContain("submission=");
});
it("retains the entered keyword on Search and measures Reset only when filters were applied", () => {
  const {rerender}=render(<SearchControls mode="instant" modelsByMake={{}} makes={[]} initial={{q:"Golf"}} />);
  fireEvent.click(screen.getByRole("button",{name:"Search"}));
  expect(push.mock.lastCall?.[0]).toMatch(/q=Golf.+submission=/);
  fireEvent.click(screen.getByRole("button",{name:"Reset filters"}));
  expect(push.mock.lastCall?.[0]).toMatch(/^\/search\?submission=/);
  rerender(<SearchControls mode="instant" modelsByMake={{}} makes={[]} initial={{}} />);
  fireEvent.click(screen.getByRole("button",{name:"Reset filters"}));
  expect(push.mock.lastCall?.[0]).toBe("/search");
});

