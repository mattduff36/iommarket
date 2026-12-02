"use client";

import { useEffect, useState } from "react";
import useEmblaCarousel from "embla-carousel-react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "@/components/navigation/link";
import { ListingPhoto } from "@/components/marketplace/listing-photo";
import { Button } from "@/components/ui/button";
import type { ListingPhotoSource } from "@/lib/images/photo";

export type ShowroomListing = {
  id: string;
  title: string;
  price: number;
  photo?: ListingPhotoSource;
};
const priceFormat = new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: "GBP",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

export function ShowroomGallery({ listings }: { listings: ShowroomListing[] }) {
  const [viewport, api] = useEmblaCarousel({
    align: "start",
    containScroll: "trimSnaps",
  });
  const [navigation, setNavigation] = useState({
    previous: false,
    next: false,
  });
  useEffect(() => {
    if (!api) return;
    const sync = () => {
      setNavigation({
        previous: api.canScrollPrev(),
        next: api.canScrollNext(),
      });
    };
    sync();
    api.on("select", sync).on("reInit", sync);
    return () => {
      api.off("select", sync).off("reInit", sync);
    };
  }, [api]);
  return (
    <section
      aria-labelledby="showroom-stock-heading"
      className="min-w-0 rounded-lg border border-border bg-surface p-4 sm:p-6"
    >
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2
          id="showroom-stock-heading"
          className="font-display text-lg font-bold"
        >
          Your live listings
        </h2>
        {(navigation.previous || navigation.next) && (
          <div className="flex gap-2">
            <Button
              variant="ghost"
              size="icon"
              aria-label="Previous vehicle"
              disabled={!navigation.previous}
              onClick={() => api?.scrollPrev()}
            >
              <ChevronLeft className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Next vehicle"
              disabled={!navigation.next}
              onClick={() => api?.scrollNext()}
            >
              <ChevronRight className="size-4" />
            </Button>
          </div>
        )}
      </div>
      <div className="overflow-hidden" ref={viewport}>
        <ul className="-ml-3 flex touch-pan-y">
          {listings.map((listing) => (
            <li
              key={listing.id}
              className="min-w-0 flex-[0_0_82%] pl-3 sm:flex-[0_0_50%] lg:flex-[0_0_33.333%]"
            >
              <Link
                href={`/listings/${listing.id}`}
                className="block overflow-hidden rounded-md border border-border bg-surface-subtle hover:border-neon-blue-500 focus-visible:outline-offset-[-2px]"
              >
                {listing.photo && (
                  <div className="h-36 sm:h-40">
                    <ListingPhoto
                      photo={listing.photo}
                      frame="thumb"
                      fillContainer
                      alt=""
                      sizes="(min-width: 1024px) 360px, (min-width: 640px) 45vw, 80vw"
                    />
                  </div>
                )}
                <div className="p-3">
                  <p
                    className="truncate text-sm font-semibold"
                    title={listing.title}
                  >
                    {listing.title}
                  </p>
                  <p className="mt-1 text-sm text-text-secondary">
                    {priceFormat.format(listing.price / 100)}
                  </p>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
