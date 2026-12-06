import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketplaceListingWhereWithSettings } from "@/lib/listings/marketplace";
import { buildSearchCanonicalPath, type SearchParams } from "@/lib/search/search-url";

interface CuratedSearch {
  filters: SearchParams;
  heading: string;
  description: string;
}

export const curatedCarSearches: CuratedSearch[] = [
  {
    filters: { condition: "USED", category: "car", transmission: "Automatic" },
    heading: "Used automatic cars for sale",
    description: "Browse used cars with automatic transmission. Compare asking prices and check the location and details of each car.",
  },
  {
    filters: { condition: "USED", category: "car", maxPrice: "10000" },
    heading: "Used cars up to £10,000",
    description: "Compare used cars advertised for £10,000 or less. Check mileage, seller and vehicle location on each listing.",
  },
  {
    filters: { category: "car", fuelType: "Electric" },
    heading: "Electric cars for sale",
    description: "Browse battery-electric cars from dealers and private sellers. Compare prices and check the location of each advertised car.",
  },
];

export function matchCuratedSearch(raw: Record<string, string | string[] | undefined>) {
  return curatedCarSearches.find(({ filters }) =>
    Object.keys(raw).length === Object.keys(filters).length &&
    Object.entries(filters).every(([key, value]) => raw[key] === value),
  );
}

export async function hasCuratedStock({ filters }: CuratedSearch) {
  const clauses: Prisma.ListingWhereInput[] = [
    await marketplaceListingWhereWithSettings({}),
    { category: { active: true, slug: filters.category } },
  ];
  if (filters.condition === "USED") clauses.push({ condition: "USED" });
  if (filters.maxPrice) clauses.push({ price: { lte: Number(filters.maxPrice) * 100 } });
  for (const [slug, value] of [["transmission", filters.transmission], ["fuel-type", filters.fuelType]]) {
    if (value) clauses.push({ attributeValues: { some: {
      attributeDefinition: { slug }, value: { equals: value, mode: "insensitive" },
    } } });
  }
  return Boolean(await db.listing.findFirst({ where: { AND: clauses }, select: { id: true } }));
}

export async function availableCuratedSearches() {
  const available = await Promise.all(curatedCarSearches.map(hasCuratedStock));
  return curatedCarSearches.filter((_, index) => available[index]).map(({ heading, filters }) =>
    ({ heading, path: buildSearchCanonicalPath(filters) }),
  );
}
