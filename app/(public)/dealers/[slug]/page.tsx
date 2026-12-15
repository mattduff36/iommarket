export const dynamic = "force-dynamic";

import type { Metadata } from "next";
import Link from "@/components/navigation/link";
import { notFound, permanentRedirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { ListingCard } from "@/components/marketplace/listing-card";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DealerLogo } from "@/components/dealers/dealer-logo";
import { NAVIGABLE_CARD_LINK_CLASS } from "@/components/ui/card-overlay-link";
import { cn } from "@/lib/cn";
import { Globe, Phone, Calendar } from "lucide-react";
import { Breadcrumbs } from "@/components/layout/breadcrumbs";
import { DealerReviewForm } from "./dealer-review-form";
import { expireStaleLiveListings } from "@/lib/listings/expiry";
import {
  ADMIN_PREVIEW_BADGE,
  marketplaceListingBadge,
  marketplaceListingWhereWithSettings,
} from "@/lib/listings/marketplace";
import { PreviewReviewNotice } from "@/components/preview/preview-review-notice";
import {
  listingPreviewCardProps,
  previewPackVisibilitySelect,
  readPreviewPackReview,
} from "@/lib/preview-packs/review";
import { getSampleVisibility, isHiddenSampleDealer } from "@/lib/listings/sample-visibility";
import { listingPhotoSelect, toListingPhotoSource } from "@/lib/images/photo";
import { graceFor } from "@/lib/dealers/billing/grace";
import { getDealerEntitlement } from "@/lib/dealers/entitlement";
import { canViewMarketplaceDealerProfile } from "@/lib/dealers/access";
import {
  buildDealerProfilePath,
  buildListingPath,
} from "@/lib/navigation-paths";
import { buildCanonicalUrl } from "@/lib/seo/structured-data";
import { JsonLd } from "@/components/seo/json-ld";
import { PhoneContactLink } from "@/components/advertising/phone-contact-link";
import { MARKETPLACE_REGIONS } from "@/lib/constants/regions";
import { buildDealerJsonLd } from "@/lib/seo/listing-json-ld";
import { defaultSocialImage, publicHttpsImageUrl, publicPageMetadata } from "@/lib/seo/page-metadata";
import { applySampleDealerReviewVisibility } from "@/lib/listings/sample-related-visibility";

interface Props {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<{ condition?: string }>;
}

function stars(rating: number) {
  return "★".repeat(rating) + "☆".repeat(Math.max(0, 5 - rating));
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { slug } = await params;
  const currentUser = await getCurrentUser();
  let dealer = await db.dealerProfile.findUnique({
    where: { slug },
    select: {
      id: true,
      name: true,
      bio: true,
      slug: true,
      logoUrl: true,
      tier: true,
      isAdminPreview: true,
      previewPack: { select: previewPackVisibilitySelect() },
      user: { select: { role: true, authUserId: true, disabledAt: true, deletedAt: true } },
    },
  });
  if (!dealer) {
    const historicalAddress = await db.dealerProfileSlugHistory.findUnique({
      where: { slug },
      select: {
        dealer: {
          select: {
            id: true,
            name: true,
            bio: true,
            slug: true,
            logoUrl: true,
            tier: true,
            isAdminPreview: true,
            previewPack: { select: previewPackVisibilitySelect() },
            user: {
              select: {
                role: true,
                authUserId: true,
                disabledAt: true,
                deletedAt: true,
              },
            },
          },
        },
      },
    });
    dealer = historicalAddress?.dealer ?? null;
  }
  const sampleVisibility = await getSampleVisibility();
  if (
    !dealer ||
    (dealer.user.role !== "DEALER" && dealer.user.role !== "ADMIN") ||
    dealer.user.disabledAt ||
    dealer.user.deletedAt ||
    isHiddenSampleDealer({
      dealerId: dealer.id,
      authUserId: dealer.user.authUserId,
      isAdminPreview: dealer.isAdminPreview,
      sampleVisibility,
    })
  ) {
    return {};
  }

  const entitlement = await getDealerEntitlement(dealer.id, dealer.tier);
  if (
    !canViewMarketplaceDealerProfile({
      viewer: currentUser,
      isAdminPreview: dealer.isAdminPreview,
      previewPackEnabled: dealer.previewPack?.enabled === true,
      hasEntitlement: Boolean(entitlement || await graceFor(dealer.id)),
      visibleInStagingSnapshot: sampleVisibility.visibleDealerIds?.includes(dealer.id),
      authUserId: dealer.user.authUserId,
    })
  ) {
    return {};
  }

  const viewerOnlyUnpaidProfile =
    !entitlement && currentUser?.role === "ADMIN" && !dealer.isAdminPreview;
  const indexable = !dealer.isAdminPreview && !viewerOnlyUnpaidProfile;
  const logo = publicHttpsImageUrl(dealer.logoUrl);
  let title = dealer.name;
  let description = `View the ${dealer.name} dealer profile on iTrader.im.`;
  if (indexable) {
    const stock = await db.listing.findMany({
      where: { AND: [{ dealerId: dealer.id }, await marketplaceListingWhereWithSettings({})] },
      distinct: ["categoryId", "regionId"],
      select: { category: { select: { slug: true } }, region: { select: { slug: true } } },
    });
    if (stock.length) {
      const labels = new Map([["car", "Cars"], ["van", "Vans"], ["motorbike", "Motorbikes"], ["motorhome", "Motorhomes"]]);
      const slugs = [...new Set(stock.map((item) => item.category.slug))];
      const categories = slugs.map((slug) => labels.get(slug)).filter((label) => label !== undefined);
      const subject = categories.length === 1 && slugs.length === 1 ? categories[0] : "Vehicles";
      const islandStock = stock.every((item) => MARKETPLACE_REGIONS.some(
        (region) => region.slug.startsWith("iom-") && region.slug === item.region.slug,
      ));
      const location = islandStock ? " on the Isle of Man" : "";
      title = `${dealer.name} – ${subject} for sale${location}`;
      const inventory = categories.length === slugs.length
        ? new Intl.ListFormat("en-GB", { type: "conjunction" }).format(categories.sort().map((label) => label.toLowerCase()))
        : "vehicles";
      description = `Browse ${inventory} for sale${location} from ${dealer.name} on iTrader.im. View current stock, prices and vehicle details.`;
    }
  }
  const hasVariants = Object.keys((await searchParams) ?? {}).length > 0;

  return publicPageMetadata({
    title,
    description,
    path: buildDealerProfilePath(dealer.slug),
    index: indexable && !hasVariants,
    follow: indexable,
    image: logo && indexable
      ? { url: `${buildDealerProfilePath(dealer.slug)}/social-image`, width: 1200, height: 630, alt: `${dealer.name} on iTrader.im` }
      : defaultSocialImage(`${dealer.name} on iTrader.im`),
  });
}

export default async function DealerProfilePage({ params, searchParams }: Props) {
  const { slug } = await params;
  const currentUser = await getCurrentUser();
  const sampleVisibility = await getSampleVisibility();

  const historicalAddress = await db.dealerProfileSlugHistory.findUnique({
    where: { slug },
    select: {
      dealer: {
        select: {
          id: true,
          name: true,
          slug: true,
          tier: true,
          isAdminPreview: true,
          previewPack: { select: previewPackVisibilitySelect() },
          userId: true,
          user: {
            select: {
              role: true,
              authUserId: true,
              disabledAt: true,
              deletedAt: true,
            },
          },
        },
      },
    },
  });
  if (historicalAddress?.dealer) {
    const historicalDealer = historicalAddress.dealer;
    const currentAddressOwner = await db.dealerProfile.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!currentAddressOwner) {
      if (
        (historicalDealer.user.role !== "DEALER" &&
          historicalDealer.user.role !== "ADMIN") ||
        historicalDealer.user.disabledAt ||
        historicalDealer.user.deletedAt ||
        isHiddenSampleDealer({
          dealerId: historicalDealer.id,
          authUserId: historicalDealer.user.authUserId,
          isAdminPreview: historicalDealer.isAdminPreview,
          sampleVisibility,
        })
      ) {
        notFound();
      }

      const entitlement = await getDealerEntitlement(
        historicalDealer.id,
        historicalDealer.tier,
      );
      if (
        !canViewMarketplaceDealerProfile({
          viewer: currentUser,
          isAdminPreview: historicalDealer.isAdminPreview,
          previewPackEnabled: historicalDealer.previewPack?.enabled === true,
          hasEntitlement: Boolean(entitlement || await graceFor(historicalDealer.id)),
          visibleInStagingSnapshot: sampleVisibility.visibleDealerIds?.includes(historicalDealer.id),
          authUserId: historicalDealer.user.authUserId,
        })
      ) {
        notFound();
      }

      permanentRedirect(buildDealerProfilePath(historicalDealer.slug));
    }
  }

  const query = await searchParams;
  const condition = query?.condition === "NEW" || query?.condition === "USED" ? query.condition : undefined;
  await expireStaleLiveListings();
  const liveWhere = await marketplaceListingWhereWithSettings({
    viewer: currentUser,
    includeDisabledPreviewPacks: true,
  });

  const dealer = await db.dealerProfile.findUnique({
    where: { slug },
    include: {
      listings: {
        where: { ...liveWhere, ...(condition ? { condition } : {}) },
        orderBy: [{ featured: "desc" }, { createdAt: "desc" }],
        include: {
          images: { take: 1, orderBy: { order: "asc" }, select: listingPhotoSelect },
          category: true,
          region: true,
          attributeValues: {
            where: { attributeDefinition: { slug: "write-off-category" } },
            select: {
              value: true,
              attributeDefinition: { select: { slug: true } },
            },
          },
        },
      },
      user: {
        select: {
          role: true,
          authUserId: true,
          disabledAt: true,
          deletedAt: true,
        },
      },
      previewPack: { select: previewPackVisibilitySelect() },
    },
  });

  if (
    !dealer ||
    (dealer.user.role !== "DEALER" && dealer.user.role !== "ADMIN") ||
    dealer.user.disabledAt ||
    dealer.user.deletedAt ||
    isHiddenSampleDealer({
      dealerId: dealer.id,
      authUserId: dealer.user.authUserId,
      isAdminPreview: dealer.isAdminPreview,
      sampleVisibility,
    })
  ) {
    notFound();
  }

  const approvedReviewWhere = applySampleDealerReviewVisibility(
    { dealerId: dealer.id, status: "APPROVED" },
    sampleVisibility,
  );
  const [entitlement, reviewStats, approvedReviews] = await Promise.all([
    getDealerEntitlement(dealer.id, dealer.tier),
    db.dealerReview.aggregate({
      where: approvedReviewWhere,
      _avg: { rating: true },
      _count: { _all: true },
    }),
    db.dealerReview.findMany({
      where: approvedReviewWhere,
      orderBy: { createdAt: "desc" },
      take: 20,
      select: {
        id: true,
        rating: true,
        comment: true,
        createdAt: true,
        reviewerType: true,
        reviewerName: true,
        response: {
          select: {
            approvedBody: true,
          },
        },
      },
    }),
  ]);
  if (
    !canViewMarketplaceDealerProfile({
      viewer: currentUser,
      isAdminPreview: dealer.isAdminPreview,
      previewPackEnabled: dealer.previewPack?.enabled === true,
      hasEntitlement: Boolean(entitlement || await graceFor(dealer.id)),
      visibleInStagingSnapshot: sampleVisibility.visibleDealerIds?.includes(dealer.id),
      authUserId: dealer.user.authUserId,
    })
  ) {
    notFound();
  }
  const reviewCount = reviewStats._count._all;
  const averageRating = reviewStats._avg.rating
    ? Number(reviewStats._avg.rating.toFixed(1))
    : null;
  const isProfileOwner = Boolean(currentUser && currentUser.id === dealer.userId);
  const profileFields = [
    dealer.name,
    dealer.slug,
    dealer.bio,
    dealer.website,
    dealer.phone,
    dealer.logoUrl,
  ];
  const profileCompletionPercent = Math.round(
    (profileFields.filter(Boolean).length / profileFields.length) * 100
  );
  const packReview = readPreviewPackReview(dealer.previewPack);

  return (
    <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
      {entitlement && !dealer.isAdminPreview ? (
        <JsonLd
          data={buildDealerJsonLd({
            name: dealer.name,
            url: buildCanonicalUrl(buildDealerProfilePath(dealer.slug)),
            description: dealer.bio?.replace(/\s+/g, " ").trim() || `Listings from ${dealer.name} on iTrader.im.`,
          })}
        />
      ) : null}
      <Breadcrumbs
        items={[
          { label: "Dealers", href: "/dealers" },
          { label: dealer.name, href: buildDealerProfilePath(dealer.slug) },
        ]}
      />
      {/* Dealer header */}
      <div className="flex flex-col sm:flex-row items-start gap-6 mb-12 pb-10 border-b border-border">
        <DealerLogo
          logoUrl={dealer.logoUrl}
          dealerName={dealer.name}
          className="h-24 w-24 rounded-lg bg-graphite-800 text-3xl shadow-low"
        />

        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-bold text-text-primary font-heading sm:text-3xl">
              {dealer.name}
            </h1>
            {dealer.verified && <Badge variant="success">Verified Dealer</Badge>}
            {dealer.isAdminPreview ? (
              <Badge variant="warning">{ADMIN_PREVIEW_BADGE}</Badge>
            ) : null}
            {dealer.isAdminPreview && dealer.previewPack?.enabled !== true ? (
              <Badge variant="neutral">Disabled pack</Badge>
            ) : null}
          </div>
          {packReview.required ? (
            <PreviewReviewNotice
              className="mt-4"
              reasons={packReview.reasons}
              sourceRunId={packReview.sourceRunId}
            />
          ) : null}

          {dealer.bio && (
            <p className="mt-3 text-text-secondary leading-relaxed">{dealer.bio}</p>
          )}

          <div className="mt-4 flex flex-wrap gap-5 text-sm text-metallic-400">
            {dealer.website && (
              <a
                href={dealer.website}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 hover:text-neon-blue-400 transition-colors"
              >
                <Globe className="h-4 w-4" /> Website
              </a>
            )}
            {dealer.phone && (
              <PhoneContactLink
                href={`tel:${dealer.phone}`}
                dealerKey={dealer.slug}
                className="inline-flex items-center gap-1.5 hover:text-neon-blue-400 transition-colors"
              >
                <Phone className="h-4 w-4" /> {dealer.phone}
              </PhoneContactLink>
            )}
            <span className="inline-flex items-center gap-1.5">
              <Calendar className="h-4 w-4" /> Member since{" "}
              {dealer.createdAt.toLocaleDateString("en-GB", {
                month: "long",
                year: "numeric",
              })}
            </span>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {dealer.phone ? <Badge variant="info">Phone Verified</Badge> : null}
            {dealer.website ? <Badge variant="info">Website Added</Badge> : null}
          </div>
        </div>
      </div>

      <div className="mb-8 grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm text-text-secondary">Live Listings</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-text-primary">{dealer.listings.length}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm text-text-secondary">Average Rating</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-premium-gold-500">
              {averageRating ?? "-"}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm text-text-secondary">Approved Reviews</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-neon-blue-500">{reviewCount}</p>
          </CardContent>
        </Card>
      </div>

      <DealerOpeningHours enabled={dealer.openingHoursEnabled} hours={dealer.openingHours} />
      {isProfileOwner ? (
        <Link
          href="/dealer/profile"
          aria-label="Manage dealer profile"
          className={cn(
            "mb-8 block rounded-lg border border-border bg-surface p-4",
            NAVIGABLE_CARD_LINK_CLASS,
          )}
        >
          <p className="text-sm font-medium text-text-primary">
            Profile completion: {profileCompletionPercent}%
          </p>
          <p className="mt-1 text-sm text-text-secondary">
            Add more profile details to improve trust with buyers.
          </p>
          <span aria-hidden="true" className="mt-2 inline-block text-sm text-text-trust">
            Manage dealer profile
          </span>
        </Link>
      ) : null}

      {/* Listings */}
      <div className="mb-12 grid gap-6 lg:grid-cols-3">
        <div className="rounded-lg border border-border bg-surface p-5 lg:col-span-2">
          <h2 className="text-lg font-semibold text-text-primary">
            Dealer Ratings
          </h2>
          <p className="mt-1 text-sm text-text-secondary">
            {reviewCount > 0
              ? `${averageRating}/5 from ${reviewCount} approved review${reviewCount === 1 ? "" : "s"}`
              : "No approved reviews yet."}
          </p>

          <div className="mt-4 space-y-3">
            {approvedReviews.map((review) => (
              <div key={review.id} className="rounded-md border border-border p-3">
                <p className="text-sm text-premium-gold-500" aria-label={`${review.rating} stars`}>
                  {stars(review.rating)}
                </p>
                <p className="mt-1 text-xs text-text-tertiary">
                  {review.reviewerType === "REGISTERED"
                    ? review.reviewerName || "Registered user"
                    : "Anonymous"}{" "}
                  · {review.createdAt.toLocaleDateString("en-GB")}
                </p>
                {review.comment ? (
                  <p className="mt-2 text-sm text-text-secondary whitespace-pre-wrap">
                    {review.comment}
                  </p>
                ) : null}
                {review.comment?.trim() && review.response?.approvedBody ? (
                  <div className="mt-3 rounded-md bg-canvas/40 p-3">
                    <p className="text-xs font-medium text-text-primary">
                      Response from {dealer.name}
                    </p>
                    <p className="mt-1 whitespace-pre-wrap text-sm text-text-secondary">
                      {review.response.approvedBody}
                    </p>
                  </div>
                ) : null}
              </div>
            ))}
            {approvedReviews.length === 0 ? (
              <p className="text-sm text-text-secondary">
                Be the first to leave a rating for this dealer.
              </p>
            ) : null}
          </div>
        </div>

        {dealer.isAdminPreview ? null : <div className="rounded-lg border border-border bg-surface p-5">
          <h3 className="text-base font-semibold text-text-primary">Leave a Review</h3>
          <p className="mt-1 text-xs text-text-secondary">
            Every review is moderated before it appears publicly. Reviews may be
            removed under our{" "}
            <Link href="/acceptable-use" className="text-text-trust hover:underline">
              Acceptable Use Policy
            </Link>
            . Read how we handle review data in our{" "}
            <Link href="/privacy" className="text-text-trust hover:underline">
              Privacy Policy
            </Link>
            .
          </p>
          <div className="mt-4">
            <DealerReviewForm dealerId={dealer.id} canComment={Boolean(currentUser)} />
          </div>
        </div>}
      </div>

      <h2 className="section-heading-accent text-xl font-bold text-text-primary font-heading mb-8">
        {dealer.listings.length} Active Listing{dealer.listings.length !== 1 ? "s" : ""}
      </h2>

        <form className="mb-4 flex items-center gap-3" method="get"><label htmlFor="dealer-stock-condition">Vehicle condition</label><select id="dealer-stock-condition" name="condition" defaultValue={condition ?? ""} className="rounded border border-border bg-surface px-3 py-2"><option value="">All stock</option><option value="NEW">New</option><option value="USED">Used</option></select><button type="submit" className="rounded border border-border px-3 py-2">Apply</button></form>
      {dealer.listings.length > 0 ? (
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6">
          {dealer.listings.map((listing) => (
            <ListingCard
              key={listing.id}
              title={listing.title}
              price={listing.price / 100}
              photo={toListingPhotoSource(listing.images[0])}
              location={listing.region.name}
              meta={listing.category.name}
              featured={listing.featured}
              badge={marketplaceListingBadge({
                status: listing.status,
                featured: listing.featured,
              })}
              writeOffCategory={listing.attributeValues[0]?.value ?? null}
              href={buildListingPath(listing.id)}
              {...listingPreviewCardProps(
                listing,
                Boolean(toListingPhotoSource(listing.images[0])),
              )}
            />
          ))}
        </div>
      ) : (
        <p className="text-center py-16 text-text-secondary">
          No active listings from this dealer.
        </p>
      )}
    </div>
  );
}
import { DealerOpeningHours } from "@/components/dealers/opening-hours";
