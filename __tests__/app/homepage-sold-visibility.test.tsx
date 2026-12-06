import { beforeEach, describe, expect, it, vi } from "vitest";

const dbMock = {
  $transaction: vi.fn((queries: Promise<unknown>[]) => Promise.all(queries)),
  category: { findMany: vi.fn() },
  region: { findMany: vi.fn() },
  attributeDefinition: { findMany: vi.fn() },
  dealerProfile: { findMany: vi.fn() },
  listing: { count: vi.fn(), findMany: vi.fn() },
  listingAttributeValue: { findMany: vi.fn() },
};

vi.mock("@/lib/db", () => ({ db: dbMock }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => null }));
vi.mock("@/lib/listings/expiry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/listings/expiry")>();
  return {
    ...actual,
    expireStaleLiveListings: vi.fn(),
  };
});
vi.mock("@/lib/listings/sample-visibility", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/listings/sample-visibility")>();
  return {
    ...actual,
    getSampleVisibility: async () => ({
      privateListings: true,
      dealerListings: true,
    }),
  };
});
vi.mock("@/lib/config/marketplace-pricing", () => ({
  getMarketplacePricing: async () => ({
    privateListingPence: 499,
    featuredUpgradePence: 500,
  }),
}));
vi.mock("@/lib/dealers/spotlights", () => ({
  getMarketplaceDealerSpotlightQuery: () => ({}),
  shuffleDealerSpotlights: (dealers: unknown[]) => dealers,
}));

describe("homepage sold visibility", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMock.category.findMany.mockResolvedValue([]);
    dbMock.region.findMany.mockResolvedValue([]);
    dbMock.attributeDefinition.findMany.mockResolvedValue([]);
    dbMock.dealerProfile.findMany.mockResolvedValue([]);
    dbMock.listing.count.mockResolvedValue(0);
    dbMock.listing.findMany.mockResolvedValue([]);
    dbMock.listingAttributeValue.findMany.mockResolvedValue([]);
  });

  it("groups the three search reference reads in one transaction and leaves other homepage reads outside it", async () => {
    const { default: HomePage } = await import("@/app/(public)/page");

    await HomePage();

    expect(dbMock.$transaction).toHaveBeenCalledExactlyOnceWith([
      dbMock.category.findMany.mock.results[0].value,
      dbMock.region.findMany.mock.results[0].value,
      dbMock.attributeDefinition.findMany.mock.results[0].value,
    ]);
  });

  it("does not fetch a SOLD count after the homepage banner is removed", async () => {
    const { default: HomePage } = await import("@/app/(public)/page");

    await HomePage();

    expect(dbMock.listing.count).not.toHaveBeenCalled();
  });

  it("fetches the make and model definitions together and uses the correct IDs for each", async () => {
    dbMock.attributeDefinition.findMany.mockResolvedValue([{ id: "model-id", slug: "model" }, { id: "make-id", slug: "make" }]);
    const { default: HomePage } = await import("@/app/(public)/page");

    await HomePage();

    expect(dbMock.attributeDefinition.findMany).toHaveBeenCalledTimes(1);
    expect(dbMock.attributeDefinition.findMany).toHaveBeenCalledWith({
      where: { slug: { in: ["make", "model"] } }, select: { id: true, slug: true },
    });
    const filters = dbMock.listingAttributeValue.findMany.mock.calls.map(([query]) => query.where.attributeDefinitionId.in);
    expect(filters).toEqual([["make-id"], ["model-id"]]);
  });
});
