"use client";

import { demandSearchUrl } from "@/lib/analytics/search-submission";
import { ReportableError } from "@/components/monitoring/reportable-error";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigationRouter as useRouter } from "@/components/navigation/navigation-pending";
import { ListingCard } from "@/components/marketplace/listing-card";
import { Button } from "@/components/ui/button";
import { BrandedSpinner } from "@/components/ui/branded-spinner";
import { cn } from "@/lib/cn";
import { buildSearchUrl, type SearchParams } from "@/lib/search/search-url";
import { LISTING_CARD_LIST_SIZES } from "@/lib/images/delivery-widths";
import type { ListingPhotoSource } from "@/lib/images/photo";
import { SEARCH_SORT_OPTIONS, parseSearchSort } from "@/lib/search/search-order";

interface ListingItem {
  id: string;
  title: string;
  price: number;
  featured: boolean;
  condition?: "NEW" | "USED";
  isFavourite?: boolean;
  sold?: boolean;
  photo?: ListingPhotoSource;
  categoryName: string;
  regionName: string;
  writeOffCategory?: string | null;
  badge?: string;
  showFavourite?: boolean;
  needsManualReview?: boolean;
  noImageReview?: boolean;
}

interface Props {
  initialListings: ListingItem[];
  total: number;
  pageSize: number;
  initialPage?: number;
  nextPageCategory?: string;
  queryParams: SearchParams;
  enableFavourites?: boolean;
}

type ViewMode = "grid" | "list";

export function ListingResultsClient({
  initialListings,
  total,
  pageSize,
  initialPage = 1,
  nextPageCategory,
  queryParams,
  enableFavourites = false,
}: Props) {
  const router = useRouter();
  const [items, setItems] = useState<ListingItem[]>(initialListings);
  const [page, setPage] = useState(initialPage);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const includeSold = queryParams.includeSold === "true";
  const sort = parseSearchSort(queryParams.sort);
  const loaderRef = useRef<HTMLDivElement | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const hasMore = (initialPage - 1) * pageSize + items.length < total;

  const queryString = useMemo(() => {
    const url = buildSearchUrl(queryParams, {});
    const [, qs] = url.split("?");
    return qs ?? "";
  }, [queryParams]);

  useEffect(() => {
    setItems(initialListings);
    setPage(initialPage);
    setLoadError(null);
    setIsLoading(false);
    return () => {
      requestRef.current?.abort();
      requestRef.current = null;
    };
  }, [initialListings, initialPage, queryString]);

  useEffect(() => {
    if (!hasMore || isLoading || loadError) return;
    const target = loaderRef.current;
    if (!target) return;

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          void loadMore();
        });
      },
      { rootMargin: "200px" }
    );
    observer.observe(target);
    return () => observer.disconnect();
  });

  async function loadMore() {
    if (requestRef.current || !hasMore) return;
    const controller = new AbortController();
    requestRef.current = controller;
    const deadline = setTimeout(() => controller.abort(new DOMException("Request timed out", "TimeoutError")), 15_000);
    setIsLoading(true);
    setLoadError(null);
    const nextPage = page + 1;
    try {
      const response = await fetch(`/api/search?${queryString}&page=${nextPage}`, {
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`Search request failed with status ${response.status}`);
      }
      const data = (await response.json()) as { listings?: ListingItem[] };
      if (requestRef.current !== controller || controller.signal.aborted) return;
      if (!Array.isArray(data.listings)) {
        throw new Error("Search response did not contain listings");
      }
      const listings = data.listings;
      setItems((prev) => [...prev, ...listings]);
      setPage(nextPage);
    } catch {
      if (requestRef.current === controller) {
        setLoadError("Unable to load more listings. Check your connection and try again.");
      }
    } finally {
      clearTimeout(deadline);
      if (requestRef.current === controller) {
        requestRef.current = null;
        setIsLoading(false);
      }
    }
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-text-secondary">
          {total} result{total !== 1 ? "s" : ""} found
        </p>
        <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-3 sm:w-auto sm:justify-start">
          <label className="flex w-full min-w-0 items-center gap-2 whitespace-nowrap text-sm text-text-secondary sm:w-auto">
            Sort by
            <select
              value={sort}
              onChange={(event) => {
                const nextSort = event.target.value === "featured" ? undefined : event.target.value;
                router.push(buildSearchUrl(queryParams, { sort: nextSort, page: undefined }));
              }}
              className="h-9 min-w-0 flex-1 rounded-md border border-border bg-surface px-2 text-sm text-text-primary focus:outline-none focus:border-border-focus"
            >
              {SEARCH_SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 text-sm text-text-secondary cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeSold}
              onChange={(e) => {
                const next = e.target.checked ? "true" : undefined;
                router.push(demandSearchUrl(buildSearchUrl(queryParams, { includeSold: next, page: undefined })));
              }}
              className="h-4 w-4 rounded border-border accent-neon-blue-500"
            />
            Include sold
          </label>
          <div className="inline-flex rounded-md border border-border overflow-hidden">
            <Button
              type="button"
              size="sm"
              variant={viewMode === "grid" ? "energy" : "ghost"}
              onClick={() => setViewMode("grid")}
            >
              Grid
            </Button>
            <Button
              type="button"
              size="sm"
              variant={viewMode === "list" ? "energy" : "ghost"}
              onClick={() => setViewMode("list")}
            >
              List
            </Button>
          </div>
        </div>
      </div>

      <div
        className={cn(
          viewMode === "grid"
            ? "grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-6"
            : "space-y-3"
        )}
      >
        {items.map((listing) => (
          <div
            key={listing.id}
            className={cn(
              viewMode === "list" &&
                "rounded-lg border border-border p-3 bg-surface"
            )}
          >
            <ListingCard
              title={listing.title}
              price={listing.price / 100}
              photo={listing.photo}
              location={listing.regionName}
              meta={listing.categoryName}
              featured={listing.featured}
              sold={listing.sold}
              badge={listing.badge ?? (listing.featured ? "Featured" : undefined)}
              writeOffCategory={listing.writeOffCategory}
              href={`/listings/${listing.id}`}
              imageSizes={viewMode === "list" ? LISTING_CARD_LIST_SIZES : undefined}
              listingId={listing.id}
              showFavourite={enableFavourites && listing.showFavourite !== false}
              initialIsFavourite={Boolean(listing.isFavourite)}
              needsManualReview={listing.needsManualReview}
              noImageReview={listing.noImageReview}
            />
          </div>
        ))}
      </div>

      {hasMore ? (
        <div ref={loaderRef} className="py-6 text-center text-sm text-text-secondary">
          {loadError ? (
            <ReportableError as="div" className="flex flex-col items-center gap-3" role="alert">
              <span>{loadError}</span>
              <Button type="button" size="sm" variant="ghost" onClick={() => void loadMore()}>
                Try again
              </Button>
            </ReportableError>
          ) : isLoading ? (
            <span className="inline-flex items-center gap-2">
              <BrandedSpinner size="sm" />
              Loading more listings...
            </span>
          ) : (
            nextPageCategory ? (
              <Button asChild size="sm" variant="ghost" className="border border-border">
                <a rel="next" href={buildSearchUrl(queryParams, { page: String(page + 1) })}>
                  Next page of {nextPageCategory} <span aria-hidden="true">→</span>
                </a>
              </Button>
            ) : "Scroll for more"
          )}
        </div>
      ) : (
        <p className="py-6 text-center text-sm text-text-secondary">End of results</p>
      )}
    </>
  );
}
