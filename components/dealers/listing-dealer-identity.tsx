import { DealerIdentityLink } from "@/components/dealers/dealer-identity-link";
import type { PublicListingDealer } from "@/lib/dealers/public-listing-dealer";

interface ListingDealerIdentityProps {
  fallbackName: string;
  publicDealer: PublicListingDealer | null;
}

export function ListingDealerIdentity({
  fallbackName,
  publicDealer,
}: ListingDealerIdentityProps) {
  return (
    <>
      {publicDealer ? (
        <DealerIdentityLink
          name={publicDealer.name}
          slug={publicDealer.slug}
          verified={publicDealer.verified}
        />
      ) : (
        <p className="text-sm font-semibold text-text-primary">{fallbackName}</p>
      )}
    </>
  );
}
