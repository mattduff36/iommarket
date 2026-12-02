import { ExternalLink } from "lucide-react";
import Link from "@/components/navigation/link";
import { DealerLogo } from "@/components/dealers/dealer-logo";
import { ListingPhoto } from "@/components/marketplace/listing-photo";
import { Button } from "@/components/ui/button";
import { HERO_GRADIENT } from "@/lib/brand/hero-gradient";
import { db } from "@/lib/db";
import {
  formatPence,
  type DealerCheckoutQuote,
} from "@/lib/dealers/billing/checkout";
import { cancellationDay } from "@/lib/dealers/billing/schedule";
import type { OfferTerms } from "@/lib/dealers/billing/types";
import { formatIsleOfManDateTime } from "@/lib/dealers/onboarding/campaign-window";
import { listingPhotoSelect, toListingPhotoSource } from "@/lib/images/photo";
import { marketplaceListingWhereWithSettings } from "@/lib/listings/marketplace";
import { ShowroomGallery } from "./showroom-gallery";

export async function OfferShowroom({
  dealer,
  ownerId,
  avatar,
  terms,
  quote,
  firstDue,
  fixedEnd,
  expires,
}: {
  dealer: { id: string; name: string; logoUrl: string | null };
  ownerId: string;
  avatar: string | null;
  terms: OfferTerms;
  quote: DealerCheckoutQuote;
  firstDue: Date;
  fixedEnd: Date | null;
  expires: Date;
}) {
  const publicStock = await marketplaceListingWhereWithSettings({});
  const rows = await db.listing.findMany({
    where: {
      AND: [
        publicStock,
        {
          dealerId: dealer.id,
          userId: ownerId,
          status: "LIVE",
          soldAt: null,
          previewPackId: null,
          stockReviewHeld: false,
          retentionPurgedAt: null,
        },
      ],
    },
    select: {
      id: true,
      title: true,
      price: true,
      images: {
        where: { OR: [{ format: null }, { format: { not: "mp4" } }] },
        orderBy: { order: "asc" },
        take: 1,
        select: listingPhotoSelect,
      },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 12,
  });
  const listings = rows.map(({ images, ...row }) => ({
    ...row,
    photo: toListingPhotoSource(images[0]),
  }));
  const hero = listings.find((l) => l.photo)?.photo;
  const packageName = terms.tier === "PRO" ? "Dealer Pro" : "Dealer Starter";
  return (
    <div className="mx-auto w-full max-w-7xl space-y-4 px-4 py-6 sm:px-6 lg:py-8">
      <div className="grid items-stretch gap-4 lg:grid-cols-[1.48fr_1fr]">
        <section
          className="relative isolate flex min-h-60 items-end overflow-hidden rounded-lg border border-border p-5 sm:min-h-80 sm:p-7"
          style={{ background: HERO_GRADIENT }}
        >
          {hero && (
            <div className="absolute inset-0 -z-20">
              <ListingPhoto
                photo={hero}
                frame="gallery"
                fillContainer
                priority
                alt=""
                sizes="(min-width: 1024px) 680px, 96vw"
              />
            </div>
          )}
          <div
            aria-hidden="true"
            className="absolute inset-0 -z-10 bg-gradient-to-t from-black via-black/55 to-transparent"
          />
          <div className="space-y-3 text-white">
            <div className="flex items-center gap-3">
              <DealerLogo
                dealerName={dealer.name}
                logoUrl={dealer.logoUrl || avatar}
                fallbackText={dealer.name
                  .split(/\s+/)
                  .filter(Boolean)
                  .slice(0, 3)
                  .map((w) => w[0])
                  .join("")
                  .toUpperCase()}
                className="size-14 rounded-lg border border-white/30 bg-white text-slate-900 sm:size-16"
              />
              <div>
                <p className="text-lg font-bold">{dealer.name}</p>
                <p className="text-sm text-white/85">{packageName}</p>
              </div>
            </div>
            <h1 className="font-display text-3xl font-bold tracking-tight sm:text-4xl">
              Review your offer
            </h1>
          </div>
        </section>
        <section
          aria-labelledby="offer-heading"
          className="flex flex-col justify-center gap-4 rounded-lg border border-border bg-surface p-5 sm:p-6"
        >
          <div>
            <h2 id="offer-heading" className="font-display text-xl font-bold">
              Your {packageName} offer
            </h2>
            <p className="mt-1 text-sm text-text-secondary">
              {fixedEnd
                ? `Free access ends ${formatIsleOfManDateTime(fixedEnd)}.`
                : terms.freeMonths
                  ? `Your ${terms.freeMonths === 1 ? "first calendar month is" : "first " + terms.freeMonths + " calendar months are"} free from completed signup.`
                  : "Your membership starts when you complete checkout."}
            </p>
          </div>
          <dl className="grid grid-cols-2 gap-2">
            <div className="rounded-md border border-border bg-surface-subtle p-3">
              <dt className="text-xs text-text-secondary">
                {quote.deferred ? "Card check today" : "First payment today"}
              </dt>
              <dd className="mt-1 text-2xl font-bold tabular-nums">
                {formatPence(quote.todayPence)}
              </dd>
            </div>
            <div className="rounded-md border border-border bg-surface-subtle p-3">
              <dt className="text-xs text-text-secondary">
                {quote.deferred
                  ? `From ${quote.firstDay}`
                  : terms.introMonths
                    ? `From ${quote.regularDay}`
                    : "Ongoing rate"}
              </dt>
              <dd className="mt-1 text-2xl font-bold tabular-nums">
                {formatPence(
                  quote.deferred ? quote.firstPence : terms.monthlyPence,
                )}
              </dd>
              <dd className="text-xs text-text-secondary">per month</dd>
            </div>
          </dl>
          {terms.introMonths > 0 && (
            <p className="text-sm text-text-secondary">
              Your first {terms.introMonths} payments are{" "}
              {formatPence(terms.introPence)} each, then{" "}
              {formatPence(terms.monthlyPence)} monthly from {quote.regularDay}.
            </p>
          )}
          <Button asChild variant="trust" className="w-full">
            <Link
              href="/dealer/billing-offer?checkout=1"
              target="_blank"
              rel="noopener noreferrer"
              aria-description="Opens in a new tab"
              title="Opens in a new tab"
            >
              Continue to payment
              <ExternalLink aria-hidden="true" className="size-4" />
            </Link>
          </Button>
          <p className="text-xs text-text-secondary">
            {quote.deferred &&
              `To avoid the first monthly payment, request cancellation by ${cancellationDay(firstDue)}. `}
            Accept by {formatIsleOfManDateTime(expires)}.
          </p>
        </section>
      </div>
      {listings.length > 0 && <ShowroomGallery listings={listings} />}
      <Link
        className="inline-block text-sm text-text-secondary underline"
        href="/dealer/dashboard"
      >
        Back to dealer dashboard
      </Link>
    </div>
  );
}
