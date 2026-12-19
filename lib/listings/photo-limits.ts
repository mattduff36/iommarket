export const DEALER_PRO_PHOTO_LIMIT = 70;
export const PRIVATE_LISTING_PHOTO_LIMIT = 10;
export const FEATURED_LISTING_PHOTO_LIMIT = 20;

export function dealerPhotoLimit(tier?: string) {
  return tier === "PRO" ? DEALER_PRO_PHOTO_LIMIT : FEATURED_LISTING_PHOTO_LIMIT;
}

type ListingPhotoAccessSubject = {
  role: "USER" | "DEALER" | "ADMIN";
  dealerProfile: { id: string; tier?: string } | null;
};

export function getListingPhotoLimit({
  dealerTier,
  isDealer,
  isFeatured,
}: {
  dealerTier?: string;
  isDealer: boolean;
  isFeatured: boolean;
}): number {
  if (isDealer && dealerTier === "PRO") return DEALER_PRO_PHOTO_LIMIT;
  return isDealer || isFeatured
    ? FEATURED_LISTING_PHOTO_LIMIT
    : PRIVATE_LISTING_PHOTO_LIMIT;
}

export function getSellerListingPhotoLimit(
  user: ListingPhotoAccessSubject | null | undefined,
  listing: { dealerId: string | null; featured: boolean },
) {
  const hasDealerAccess =
    user !== null &&
    user !== undefined &&
    (user.role === "DEALER" || user.role === "ADMIN") &&
    user.dealerProfile !== null;

  return getListingPhotoLimit({
    dealerTier: user?.dealerProfile?.id === listing.dealerId ? user?.dealerProfile?.tier : undefined,
    isDealer: listing.dealerId !== null && hasDealerAccess,
    isFeatured: listing.featured,
  });
}

export function getListingPhotoLimitError(maxImages: number): string {
  return `Maximum ${maxImages} images allowed`;
}

// Upload requests precede the listing mutation. Stock admins may prepare a full
// Pro batch, but attachment still checks the listing owner's actual allowance.
export function listingUploadWindow(user: {role:string;dealerProfile?:{tier?:string}|null}, fallback:number) {
  return user.role === "ADMIN" || (user.role === "DEALER" && user.dealerProfile?.tier === "PRO")
    ? DEALER_PRO_PHOTO_LIMIT : fallback;
}
