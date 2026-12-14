export const ADMIN_OWNED_LISTING_ERROR =
  "Admin accounts cannot create or manage their own listings.";

export function isAdminSellerBlocked(role: string | null | undefined) {
  return role === "ADMIN";
}

export function canUseSellerControls(
  viewer: { id: string; role: string } | null | undefined,
  ownerId: string,
) {
  return Boolean(viewer && viewer.id === ownerId && !isAdminSellerBlocked(viewer.role));
}
