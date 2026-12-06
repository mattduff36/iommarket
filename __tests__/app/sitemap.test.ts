// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveSitemap } from "next/dist/build/webpack/loaders/metadata/resolve-route-data";
import { setNodeEnv } from "@/__tests__/lib/seo-test-env";
import { buildCanonicalUrl } from "@/lib/seo/structured-data";

const mocks = vi.hoisted(() => ({
  expireStaleLiveListings: vi.fn(),
  listingFindMany: vi.fn(),
  listingFindFirst: vi.fn(),
  dealerFindMany: vi.fn(),
  categoryFindMany: vi.fn(),
}));

vi.mock("@/lib/listings/expiry", () => ({
  expireStaleLiveListings: mocks.expireStaleLiveListings,
  liveListingWhere: () => ({ status: "LIVE" }),
}));

vi.mock("@/lib/listings/marketplace", () => ({
  marketplaceListingWhereWithSettings: async () => ({ status: "LIVE" }),
}));

vi.mock("@/lib/listings/sample-visibility", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/listings/sample-visibility")>();
  return {
    ...actual,
    getSampleVisibility: async () => ({ privateListings: true, dealerListings: true }),
  };
});

vi.mock("@/lib/db", () => ({
  db: {
    listing: { findMany: mocks.listingFindMany, findFirst: mocks.listingFindFirst },
    dealerProfile: { findMany: mocks.dealerFindMany },
    category: { findMany: mocks.categoryFindMany },
  },
}));

const { default: sitemap } = await import("@/app/catalogue/sitemap");

describe("sitemap", () => {
  const originalLaunch = process.env.PRODUCTION_LAUNCH_ENABLED;
  const originalVercel = process.env.VERCEL_ENV;
  const originalNode = process.env.NODE_ENV;

  afterEach(() => {
    if (originalLaunch === undefined) delete process.env.PRODUCTION_LAUNCH_ENABLED;
    else process.env.PRODUCTION_LAUNCH_ENABLED = originalLaunch;
    if (originalVercel === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = originalVercel;
    setNodeEnv(originalNode);
    vi.useRealTimers();
  });

  beforeEach(() => {
    process.env.VERCEL_ENV = "preview";
    delete process.env.PRODUCTION_LAUNCH_ENABLED;
    vi.clearAllMocks();
    mocks.expireStaleLiveListings.mockResolvedValue(undefined);
    mocks.listingFindMany.mockResolvedValue([
      {
        id: "listing/one",
        updatedAt: new Date("2026-08-16T00:00:00.000Z"),
      },
    ]);
    mocks.dealerFindMany.mockResolvedValue([
      {
        slug: "public/dealer",
        updatedAt: new Date("2026-08-15T00:00:00.000Z"),
      },
    ]);
    mocks.categoryFindMany.mockResolvedValue([
      {
        slug: "classic cars",
        createdAt: new Date("2026-08-14T00:00:00.000Z"),
      },
    ]);
  });

  it("returns no preview entries and does not query the catalogue", async () => {
    const entries = await sitemap();
    expect(entries).toEqual([]);
    expect(mocks.listingFindMany).not.toHaveBeenCalled();
    expect(mocks.dealerFindMany).not.toHaveBeenCalled();
  });

  it("includes first-class routes and only dealer rows selected by public rules", async () => {
    process.env.VERCEL_ENV = "production";
    setNodeEnv("production");
    process.env.PRODUCTION_LAUNCH_ENABLED = "1";
    process.env.NEXT_PUBLIC_APP_URL ??= "http://localhost:3000";
    const entries = await sitemap();
    const urls = entries.map((entry) => entry.url);

    expect(urls).toContain(buildCanonicalUrl("/dealers"));
    expect(urls).toContain(buildCanonicalUrl("/contact"));
    expect(urls).toContain(buildCanonicalUrl("/faq"));
    expect(urls).toContain(buildCanonicalUrl("/vehicle-check"));
    expect(urls).toContain(
      buildCanonicalUrl("/listings/listing%2Fone"),
    );
    expect(urls).toContain(
      buildCanonicalUrl("/dealers/public%2Fdealer"),
    );
    expect(urls).not.toContain(
      buildCanonicalUrl("/dealers/private-dealer"),
    );
    expect(urls).toContain(
      buildCanonicalUrl("/search?category=classic+cars"),
    );
    const dealerWhere = JSON.stringify(mocks.dealerFindMany.mock.calls[0][0].where);
    expect(dealerWhere).toContain('"isAdminPreview":false');
    expect(dealerWhere).toContain('"disabledAt":null');
    expect(dealerWhere).toContain('"deletedAt":null');
    expect(dealerWhere).toContain("DEALER");
    expect(mocks.listingFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: "LIVE" },
      }),
    );
    expect(mocks.categoryFindMany).toHaveBeenCalledWith({
      where: { active: true },
      select: { slug: true, createdAt: true },
      orderBy: { sortOrder: "asc" },
    });
    expect(mocks.expireStaleLiveListings).not.toHaveBeenCalled();
  });

  it("includes stocked curated searches and excludes the empty one", async () => {
    process.env.VERCEL_ENV = "production";
    setNodeEnv("production");
    process.env.PRODUCTION_LAUNCH_ENABLED = "1";
    mocks.categoryFindMany.mockResolvedValue([{ slug: "car", createdAt: new Date() }]);
    mocks.listingFindFirst.mockResolvedValueOnce({ id: "auto" }).mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "ev" });
    const xml = resolveSitemap(await sitemap({ id: Promise.resolve("0") }));
    const document = new DOMParser().parseFromString(xml, "application/xml");
    const urls = Array.from(document.querySelectorAll("loc"), (loc) => loc.textContent);
    expect(urls).toContain(buildCanonicalUrl("/search?condition=USED&category=car&transmission=Automatic"));
    expect(urls).toContain(buildCanonicalUrl("/search?category=car&fuelType=Electric"));
    expect(urls).not.toContain(buildCanonicalUrl("/search?condition=USED&category=car&maxPrice=10000"));
  });

  it("omits catalogue URLs and does not query the database while production is gated", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-03T08:00:00Z"));
    process.env.VERCEL_ENV = "production";
    delete process.env.PRODUCTION_LAUNCH_ENABLED;
    const entries = await sitemap();
    expect(entries).toEqual([]);
    expect(mocks.listingFindMany).not.toHaveBeenCalled();
    expect(mocks.dealerFindMany).not.toHaveBeenCalled();
    expect(mocks.categoryFindMany).not.toHaveBeenCalled();
  });
});
