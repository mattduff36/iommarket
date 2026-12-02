import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OfferShowroom } from "@/app/(public)/dealer/billing-offer/offer-showroom";
import { dealerCheckoutQuote } from "@/lib/dealers/billing/checkout";
import { defaults } from "@/lib/dealers/billing/types";

const mocks = vi.hoisted(() => ({ listings: vi.fn(), publicStock: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { listing: { findMany: mocks.listings } } }));
vi.mock("@/lib/listings/marketplace", () => ({
  marketplaceListingWhereWithSettings: mocks.publicStock,
}));
vi.mock("@/components/navigation/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("@/components/marketplace/listing-photo", () => ({
  ListingPhoto: ({ photo }: { photo: { id: string } }) => (
    <span data-photo={photo.id} />
  ),
}));
vi.mock("@/components/dealers/dealer-logo", () => ({
  DealerLogo: ({
    logoUrl,
    fallbackText,
  }: {
    logoUrl: string | null;
    fallbackText: string;
  }) => <span data-logo={logoUrl}>{fallbackText}</span>,
}));

const firstDue = new Date("2027-01-02T00:00:00Z"),
  grantEnd = new Date("2027-01-01T19:48:00Z"),
  now = new Date("2026-12-02T12:00:00Z");
const terms = defaults.templates.find((t) => t.id === "month")!;
const params = {
  dealer: { id: "dealer-a", name: "Van Mossel Motor Mall", logoUrl: null },
  ownerId: "owner-a",
  avatar: "/avatars/own-logo",
  terms,
  firstDue,
  fixedEnd: grantEnd,
  expires: grantEnd,
  quote: dealerCheckoutQuote(terms, "grant", grantEnd, now),
};
beforeEach(() => {
  mocks.publicStock.mockResolvedValue({
    status: "LIVE",
    expiresAt: { gt: now },
  });
  mocks.listings.mockResolvedValue([]);
});
describe("signed-in dealer showroom", () => {
  it("scopes its gallery to the dealer’s publicly eligible, unsold stock", async () => {
    mocks.listings.mockResolvedValue([
      {
        id: "own-stock",
        title: "Dealer vehicle",
        price: 1899500,
        images: [{ id: "own-image", url: "/image", publicId: "demo/one" }],
      },
    ]);
    const html = renderToStaticMarkup(await OfferShowroom(params));
    expect(mocks.publicStock).toHaveBeenCalledWith({});
    expect(mocks.listings).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            { status: "LIVE", expiresAt: { gt: now } },
            {
              dealerId: "dealer-a",
              userId: "owner-a",
              status: "LIVE",
              soldAt: null,
              previewPackId: null,
              stockReviewHeld: false,
              retentionPurgedAt: null,
            },
          ],
        },
      }),
    );
    expect(html).toContain("Your live listings");
    expect(html).toContain('href="/listings/own-stock"');
    expect(html).toContain('data-photo="own-image"');
  });
  it("keeps the personalised offer and payment available without stock", async () => {
    const html = renderToStaticMarkup(await OfferShowroom(params));
    expect(html).toContain('data-logo="/avatars/own-logo"');
    expect(html).toContain("Your Dealer Pro offer");
    expect(html).toContain("£0.01");
    expect(html).toContain("request cancellation by 1 January 2027");
    expect(html).toContain('href="/dealer/billing-offer?checkout=1"');
    expect(html).not.toContain("Your live listings");
  });
  it("shows six introductory payments and the dated ongoing rate on an immediate offer", async () => {
    const half = defaults.templates.find((t) => t.id === "half")!;
    const html = renderToStaticMarkup(
      await OfferShowroom({
        ...params,
        terms: half,
        firstDue: now,
        fixedEnd: null,
        quote: dealerCheckoutQuote(half, "signup", null, now),
      }),
    );
    expect(html).toContain("First payment today");
    expect(html).toContain("£24.99");
    expect(html).toContain("£49.99");
    expect(html).toContain("2 June 2027");
    expect(html).not.toContain("Card check today");
  });
});
