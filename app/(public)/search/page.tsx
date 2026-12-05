export const dynamic = "force-dynamic";

import type { Metadata } from "next";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { SearchControls } from "@/components/marketplace/search/search-controls";
import { ListingResultsClient } from "@/components/marketplace/search/listing-results-client";
import { SaveSearchButton } from "@/components/marketplace/save-search-button";
import { Breadcrumbs } from "@/components/layout/breadcrumbs";
import {
  getSearchSeoState,
  normalizeSearchParams,
  type SearchParams,
} from "@/lib/search/search-url";
import {
  categoryExactFilters,
  categoryNumericFilters,
  categoryNumericListingIdQuery,
  knownVehicleCategorySlug,
  scopeCategorySearchRecord,
} from "@/lib/search/category-filters";
import { availableCuratedSearches, hasCuratedStock, matchCuratedSearch } from "@/lib/seo/curated-search";
import { categoryLandingCopy } from "@/lib/seo/category-copy";
import { publicPageMetadata } from "@/lib/seo/page-metadata";
import { buildCategorySearchPath } from "@/lib/navigation-paths";
import Link from "@/components/navigation/link";
import { listingPhotoSelect, toListingPhotoSource } from "@/lib/images/photo";
import { findListingsInAttributeOrder } from "@/lib/search/attribute-sort";
import {
  getSearchOrderBy,
  isAttributeSearchSort,
  parseSearchSort,
} from "@/lib/search/search-order";
import {
  getFuelTypeFilterValues,
  isEvCompatibleFuelType,
  parseFuelTypeFilter,
} from "@/lib/constants/fuel-types";
import {
  expireStaleLiveListings,
} from "@/lib/listings/expiry";
import {
  numericAttributeListingIdQuery,
  parseNumericAttributeBound,
} from "@/lib/listings/numeric-attribute-search";
import {
  combineMarketplaceListingWhere,
  marketplaceListingWhereWithSettings,
  marketplaceListingBadge,
} from "@/lib/listings/marketplace";
import { listingPreviewCardProps } from "@/lib/preview-packs/review";
import {
  FUEL_CONSUMPTION_MAX,
  FUEL_CONSUMPTION_MIN,
  MILEAGE_MAX,
  MILEAGE_MIN,
  PRICE_MAX,
  PRICE_MIN,
  TAX_MAX,
  TAX_MIN,
  YEAR_MIN,
  getCurrentYear,
  parseOptionalBoundedInteger,
} from "@/lib/constants/search-filters";
import { normalizeVehicleMakeModel } from "@/lib/vehicle-catalogue/vehicle-normalization";
import {
  buildVehicleInventory,
  matchingVehicleListingIds,
  vehicleInventoryRows,
} from "@/lib/search/vehicle-inventory";

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const raw = await searchParams;
  const sp = normalizeSearchParams(raw);
  const activeCategory = sp.category
    ? await db.category.findFirst({
        where: {
          active: true,
          OR: [{ slug: sp.category }, { id: sp.category }],
        },
        select: { slug: true, name: true },
      })
    : null;
  const seo = getSearchSeoState(sp, activeCategory?.slug);
  const categoryCopy = activeCategory
    ? categoryLandingCopy(activeCategory.slug, activeCategory.name)
    : null;
  const curated = activeCategory?.slug === "car" ? matchCuratedSearch(raw) : undefined;
  const canonicalOrder = Object.keys(raw).join("&") === Object.keys(curated?.filters ?? {}).join("&");
  return publicPageMetadata({
    title: curated?.heading ?? (sp.q ? `Search: ${sp.q}` : categoryCopy?.title ?? "Search"),
    description:
      curated?.description ?? categoryCopy?.description ??
      "Search cars, vans, motorbikes and motorhomes on iTrader.im, including vehicles located in the Isle of Man and the United Kingdom.",
    path: seo.canonicalPath,
    index: curated ? canonicalOrder && await hasCuratedStock(curated) : seo.indexable,
  });
}

interface NumericRangeFilter {
  slug: string;
  min?: number;
  max?: number;
}

export default async function SearchPage({ searchParams }: Props) {
  await expireStaleLiveListings();
  const raw = await searchParams;
  const requested = normalizeSearchParams(raw);
  const selectedCategory = requested.category
    ? await db.category.findFirst({
        where: {
          active: true,
          OR: [{ slug: requested.category }, { id: requested.category }],
        },
        select: { id: true, name: true, slug: true },
      })
    : null;
  const vehicleSlug = knownVehicleCategorySlug(selectedCategory?.slug);
  const scoped = scopeCategorySearchRecord(requested, vehicleSlug);
  const identity = normalizeVehicleMakeModel(scoped.make, scoped.model);
  const sp = {
    ...scoped,
    ...(scoped.make ? { make: identity.make ?? scoped.make } : {}),
    ...(scoped.model ? { model: identity.model ?? scoped.model } : {}),
  };
  const currentUser = await getCurrentUser();
  const query = sp.q?.trim() ?? "";
  const page = Math.max(1, parseInt(sp.page ?? "1", 10));
  const pageSize = 12;
  const sort = parseSearchSort(sp.sort);
  const fuelTypeFilter = parseFuelTypeFilter(sp.fuelType);

  const includeSold = sp.includeSold === "true";
  const now = new Date();
  const liveVisibilityWhere = await marketplaceListingWhereWithSettings({
    viewer: currentUser,
    now,
    includeDisabledPreviewPacks: true,
  });
  const currentYear = getCurrentYear();
  const minPrice = parseOptionalBoundedInteger(sp.minPrice, PRICE_MIN, PRICE_MAX);
  const maxPrice = parseOptionalBoundedInteger(sp.maxPrice, PRICE_MIN, PRICE_MAX);
  const minPricePence = minPrice !== undefined ? minPrice * 100 : undefined;
  const maxPricePence = maxPrice !== undefined ? maxPrice * 100 : undefined;
  const canApplyBatteryFilters = !fuelTypeFilter || isEvCompatibleFuelType(fuelTypeFilter);

  const numericRangeFilters: NumericRangeFilter[] = [
    {
      slug: "mileage",
      min: parseOptionalBoundedInteger(sp.minMileage, MILEAGE_MIN, MILEAGE_MAX),
      max: parseOptionalBoundedInteger(sp.maxMileage, MILEAGE_MIN, MILEAGE_MAX),
    },
    {
      slug: "year",
      min: parseOptionalBoundedInteger(sp.minYear, YEAR_MIN, currentYear),
      max: parseOptionalBoundedInteger(sp.maxYear, YEAR_MIN, currentYear),
    },
    {
      slug: "engine-size",
      min: parseNumericAttributeBound(sp.minEngineSize, "engine-size"),
      max: parseNumericAttributeBound(sp.maxEngineSize, "engine-size"),
    },
    {
      slug: "engine-power",
      min: parseNumericAttributeBound(sp.minEnginePower, "engine-power"),
      max: parseNumericAttributeBound(sp.maxEnginePower, "engine-power"),
    },
    ...(canApplyBatteryFilters
      ? [
          {
            slug: "battery-range",
            min: parseNumericAttributeBound(sp.minBatteryRange, "battery-range"),
            max: parseNumericAttributeBound(sp.maxBatteryRange, "battery-range"),
          },
          {
            slug: "charging-time",
            min: parseNumericAttributeBound(sp.minChargingTime, "charging-time"),
            max: parseNumericAttributeBound(sp.maxChargingTime, "charging-time"),
          },
        ]
      : []),
    {
      slug: "acceleration",
      min: parseNumericAttributeBound(sp.minAcceleration, "acceleration"),
      max: parseNumericAttributeBound(sp.maxAcceleration, "acceleration"),
    },
    {
      slug: "fuel-consumption",
      min: parseOptionalBoundedInteger(
        sp.minFuelConsumption,
        FUEL_CONSUMPTION_MIN,
        FUEL_CONSUMPTION_MAX,
      ),
      max: parseOptionalBoundedInteger(
        sp.maxFuelConsumption,
        FUEL_CONSUMPTION_MIN,
        FUEL_CONSUMPTION_MAX,
      ),
    },
    {
      slug: "co2-emissions",
      min: parseNumericAttributeBound(sp.minCo2, "co2-emissions"),
      max: parseNumericAttributeBound(sp.maxCo2, "co2-emissions"),
    },
    {
      slug: "tax-per-year",
      min: parseOptionalBoundedInteger(sp.minTax, TAX_MIN, TAX_MAX),
      max: parseOptionalBoundedInteger(sp.maxTax, TAX_MIN, TAX_MAX),
    },
    {
      slug: "insurance-group",
      min: parseNumericAttributeBound(sp.minInsuranceGroup, "insurance-group"),
      max: parseNumericAttributeBound(sp.maxInsuranceGroup, "insurance-group"),
    },
    {
      slug: "boot-space",
      min: parseNumericAttributeBound(sp.minBootSpace, "boot-space"),
      max: parseNumericAttributeBound(sp.maxBootSpace, "boot-space"),
    },
    {
      slug: "doors",
      min: parseNumericAttributeBound(sp.doors, "doors"),
      max: parseNumericAttributeBound(sp.doors, "doors"),
    },
    {
      slug: "seats",
      min: parseNumericAttributeBound(sp.seats, "seats"),
      max: parseNumericAttributeBound(sp.seats, "seats"),
    },
  ].filter((f) => f.min !== undefined || f.max !== undefined);

  let listingIdsFromAttributes: string[] | null = null;
  if (numericRangeFilters.length > 0) {
    const result = await db.$queryRaw<{ id: string }[]>(
      numericAttributeListingIdQuery(numericRangeFilters),
    );
    listingIdsFromAttributes = result.map((r) => r.id);
  }
  const categoryRanges = categoryNumericFilters(sp, vehicleSlug);
  if (categoryRanges.length > 0) {
    const result = await db.$queryRaw<{ id: string }[]>(
      categoryNumericListingIdQuery(categoryRanges),
    );
    const categoryIds = new Set(result.map((row) => row.id));
    listingIdsFromAttributes = listingIdsFromAttributes
      ? listingIdsFromAttributes.filter((id) => categoryIds.has(id))
      : [...categoryIds];
  }

  const exactAttrFilters: Array<{ slug: string; values: readonly string[] }> = [];
  if (fuelTypeFilter) {
    exactAttrFilters.push({
      slug: "fuel-type",
      values: getFuelTypeFilterValues(fuelTypeFilter),
    });
  }
  if (sp.transmission) exactAttrFilters.push({ slug: "transmission", values: [sp.transmission] });
  if (sp.bodyType) exactAttrFilters.push({ slug: "body-type", values: [sp.bodyType] });
  if (sp.colour) exactAttrFilters.push({ slug: "colour", values: [sp.colour] });
  if (sp.driveType) exactAttrFilters.push({ slug: "drive-type", values: [sp.driveType] });
  if (sp.location) exactAttrFilters.push({ slug: "location", values: [sp.location] });
  exactAttrFilters.push(...categoryExactFilters(sp, vehicleSlug));

  const statusFilter = await marketplaceListingWhereWithSettings({
    viewer: currentUser,
    includeSold,
    now,
    includeDisabledPreviewPacks: true,
  });
  const [makeRows, modelRows, liveMakeRows] = await Promise.all([
    db.listingAttributeValue.findMany({
      where: { attributeDefinition: { slug: "make" }, listing: statusFilter },
      select: { listingId: true, value: true },
    }),
    db.listingAttributeValue.findMany({
      where: { attributeDefinition: { slug: "model" }, listing: statusFilter },
      select: { listingId: true, value: true },
    }),
    includeSold
      ? db.listingAttributeValue.findMany({
          where: { attributeDefinition: { slug: "make" }, listing: liveVisibilityWhere },
          select: { listingId: true, value: true },
        })
      : Promise.resolve(null),
  ]);
  const inventoryRows = vehicleInventoryRows(makeRows, modelRows);
  const { makes, modelsByMake, modelCountsByMake } = buildVehicleInventory(
    vehicleInventoryRows(liveMakeRows ?? makeRows, modelRows),
  );

  const attrAndClauses = [
    ...(sp.make || sp.model
      ? [{ id: { in: matchingVehicleListingIds(inventoryRows, sp) } }]
      : []),
    ...exactAttrFilters.map((f) => ({
      attributeValues: {
        some: {
          attributeDefinition: { slug: f.slug },
          value:
            f.values.length === 1
              ? { equals: f.values[0], mode: "insensitive" as const }
              : { in: [...f.values] },
        },
      },
    })),
  ];

  const where = combineMarketplaceListingWhere({
    visibility: statusFilter,
    clauses: [
      ...(query
        ? [{
            OR: [
              { title: { contains: query, mode: "insensitive" as const } },
              { description: { contains: query, mode: "insensitive" as const } },
            ],
          }]
        : []),
      ...attrAndClauses,
    ],
    filters: {
    ...(listingIdsFromAttributes !== null
      ? { id: { in: listingIdsFromAttributes } }
      : {}),
    ...(requested.category
      ? selectedCategory
        ? { categoryId: selectedCategory.id }
        : { category: { slug: requested.category } }
      : {}),
    ...(sp.condition === "NEW" || sp.condition === "USED" ? { condition: sp.condition as "NEW" | "USED" } : {}),
    ...(sp.featured === "true" ? { featured: true } : {}),
    ...(sp.region ? { region: { slug: sp.region } } : {}),
    ...(minPricePence !== undefined || maxPricePence !== undefined
      ? {
          price: {
            ...(minPricePence !== undefined ? { gte: minPricePence } : {}),
            ...(maxPricePence !== undefined ? { lte: maxPricePence } : {}),
          },
        }
      : {}),
    ...(sp.sellerType === "private" ? { dealerId: null } : {}),
    ...(sp.sellerType === "dealer" ? { dealerId: { not: null } } : {}),
    },
  });

  const listingInclude = {
    images: { take: 1, orderBy: { order: "asc" as const }, select: listingPhotoSelect },
    category: true,
    region: true,
    attributeValues: {
      where: { attributeDefinition: { slug: "write-off-category" } },
      select: {
        value: true,
        attributeDefinition: { select: { slug: true } },
      },
    },
  };
  const skip = (page - 1) * pageSize;
  const listingsQuery = isAttributeSearchSort(sort)
    ? findListingsInAttributeOrder({
        where,
        sort,
        skip,
        take: pageSize,
        load: (ids) =>
          db.listing.findMany({
            where: { id: { in: ids } },
            include: listingInclude,
          }),
      })
    : db.listing.findMany({
        where,
        orderBy: getSearchOrderBy(sort),
        skip,
        take: pageSize,
        include: listingInclude,
      });

  const [
    listings,
    total,
    categories,
    regions,
  ] = await Promise.all([
    listingsQuery,
    db.listing.count({ where }),
    db.category.findMany({
      where: { active: true, parentId: null },
      orderBy: { sortOrder: "asc" },
      include: {
        _count: { select: { listings: { where: liveVisibilityWhere } } },
      },
    }),
    db.region.findMany({
      where: { active: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    }),
  ]);
  const favouriteListingIds = currentUser
    ? new Set(
        (
          await db.favourite.findMany({
            where: {
              userId: currentUser.id,
              listingId: { in: listings.map((listing) => listing.id) },
            },
            select: { listingId: true },
          })
        ).map((favourite) => favourite.listingId)
      )
    : new Set<string>();

  const searchSeo = getSearchSeoState(sp, selectedCategory?.slug);
  const canonicalPath = searchSeo.canonicalPath;
  const categoryCopy = selectedCategory
    ? categoryLandingCopy(selectedCategory.slug, selectedCategory.name)
    : null;
  const categoryLanding = Boolean(categoryCopy && !query && searchSeo.indexable);
  const curated = vehicleSlug === "car" ? matchCuratedSearch(raw) : undefined;
  const relatedSearches = vehicleSlug === "car" && categoryLanding ? await availableCuratedSearches() : [];
  const resultHeading = curated?.heading ?? (query ? `Results for “${query}”` : categoryCopy?.heading ?? "All Listings");
  const breadcrumbLabel = query
    ? resultHeading
    : selectedCategory?.name ??
      (sp.sellerType === "dealer" ? "Dealer listings" : "All listings");

  const currentParams: SearchParams = {
    q: sp.q, category: selectedCategory?.slug ?? sp.category, region: sp.region,
    make: sp.make, model: sp.model,
    minPrice: sp.minPrice, maxPrice: sp.maxPrice,
    minMileage: sp.minMileage, maxMileage: sp.maxMileage,
    minYear: sp.minYear, maxYear: sp.maxYear,
    bodyType: sp.bodyType, colour: sp.colour,
    doors: sp.doors, seats: sp.seats,
    fuelType: fuelTypeFilter, transmission: sp.transmission,
    driveType: sp.driveType, sellerType: sp.sellerType, location: sp.location,
    includeSold: sp.includeSold,
    sort: sp.sort, featured: sp.featured, condition: sp.condition,
    minEngineSize: sp.minEngineSize, maxEngineSize: sp.maxEngineSize,
    minEnginePower: sp.minEnginePower, maxEnginePower: sp.maxEnginePower,
    minBatteryRange: sp.minBatteryRange, maxBatteryRange: sp.maxBatteryRange,
    minChargingTime: sp.minChargingTime, maxChargingTime: sp.maxChargingTime,
    minAcceleration: sp.minAcceleration, maxAcceleration: sp.maxAcceleration,
    minFuelConsumption: sp.minFuelConsumption, maxFuelConsumption: sp.maxFuelConsumption,
    minCo2: sp.minCo2, maxCo2: sp.maxCo2,
    minTax: sp.minTax, maxTax: sp.maxTax,
    minInsuranceGroup: sp.minInsuranceGroup, maxInsuranceGroup: sp.maxInsuranceGroup,
    minBootSpace: sp.minBootSpace, maxBootSpace: sp.maxBootSpace,
    wheelbase: sp.wheelbase, roofHeight: sp.roofHeight,
    minPayload: sp.minPayload, maxPayload: sp.maxPayload,
    minLoadLength: sp.minLoadLength, maxLoadLength: sp.maxLoadLength,
    minGvw: sp.minGvw, maxGvw: sp.maxGvw,
    minBerths: sp.minBerths, maxBerths: sp.maxBerths,
    minBeltedSeats: sp.minBeltedSeats, maxBeltedSeats: sp.maxBeltedSeats,
    sleepingLayout: sp.sleepingLayout, mainLayout: sp.mainLayout,
    minOverallLength: sp.minOverallLength, maxOverallLength: sp.maxOverallLength,
    minMtplm: sp.minMtplm, maxMtplm: sp.maxMtplm,
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:py-12 sm:px-6 lg:px-8">
      <Breadcrumbs
        items={[
          { label: "Buy", href: "/categories" },
          { label: breadcrumbLabel, href: canonicalPath },
        ]}
      />
      <div className="mb-6 sm:mb-10">
        <h1 className="section-heading-accent text-2xl sm:text-3xl font-bold text-text-primary font-heading">
          {resultHeading}
        </h1>
        {categoryLanding && categoryCopy ? (
          <div className="mt-3 max-w-3xl space-y-3 text-sm leading-relaxed text-text-secondary">
            <p>{categoryCopy.intro}</p>
            <p>
              <Link href="/sell-on-the-isle-of-man" className="text-text-trust hover:underline">
                Sell a vehicle on the Isle of Man
              </Link>
              {" · "}
              <Link href="/dealer-advertising" className="text-text-trust hover:underline">
                Advertise as a dealer
              </Link>
            </p>
            <ul className="flex flex-wrap gap-x-4 gap-y-2">
              {categories
                .filter((category) => category.slug !== selectedCategory?.slug)
                .map((category) => (
                  <li key={category.slug}>
                    <Link href={buildCategorySearchPath(category.slug)} className="text-text-trust hover:underline">
                      {category.name}
                    </Link>
                  </li>
                ))}
            </ul>
          </div>
        ) : null}
      </div>
      <div className="sticky top-16 z-20 bg-canvas/95 backdrop-blur-sm py-2 mb-5 border-b border-border">
        <SearchControls
          makes={makes}
          modelsByMake={modelsByMake}
          modelCountsByMake={modelCountsByMake}
          categories={categories.map((c) => ({
            label: c.name,
            value: c.slug,
            count: c._count.listings,
          }))}
          regions={regions.map((r) => ({
            label: r.name,
            value: r.slug,
          }))}
          initial={currentParams}
          mode="instant"
          showAdvancedInline
          className="mb-0"
        />
      </div>

      <div className="mb-4 flex justify-end">
        {currentUser ? (
          <SaveSearchButton
            queryParams={Object.fromEntries(
              Object.entries(currentParams).filter(([, value]) => Boolean(value))
            ) as Record<string, string>}
          />
        ) : null}
      </div>

      {listings.length > 0 ? (
        <ListingResultsClient
          initialListings={listings.map((listing) => ({
            id: listing.id,
            title: listing.title,
            price: listing.price,
            featured: listing.featured,
      condition: listing.condition,
            isFavourite: favouriteListingIds.has(listing.id),
            sold: listing.status === "SOLD",
            photo: toListingPhotoSource(listing.images[0]),
            categoryName: listing.category.name,
            regionName: listing.region?.name ?? "Location not provided",
            writeOffCategory: listing.attributeValues[0]?.value ?? null,
            badge: marketplaceListingBadge({
              status: listing.status,
              featured: listing.featured,
            }),
            showFavourite: listing.status !== "ADMIN_PREVIEW",
            ...listingPreviewCardProps(
              listing,
              Boolean(toListingPhotoSource(listing.images[0])),
            ),
          }))}
          total={total}
          pageSize={pageSize}
          initialPage={page}
          nextPageCategory={vehicleSlug && Object.entries(requested).every(([key, value]) => !value || key === "category" || key === "page")
            ? selectedCategory?.name.toLowerCase()
            : undefined}
          queryParams={currentParams}
          enableFavourites={Boolean(currentUser)}
        />
      ) : (
        <p className="text-center py-16 text-text-secondary">
          No listings found. Try adjusting your search.
        </p>
      )}
      {vehicleSlug === "car" && categoryLanding && (
        <nav aria-label="More about cars" className="mt-6 flex flex-wrap gap-x-4 gap-y-2 text-sm">
          {relatedSearches.map(({ path, heading }) => (
            <Link key={path} href={path} className="text-text-trust hover:underline">{heading}</Link>
          ))}
          <Link href="/market-reports/used-car-prices-2026-12-05" className="text-text-trust hover:underline">
            Isle of Man used-car asking prices
          </Link>
        </nav>
      )}
    </div>
  );
}
