import Link from "@/components/navigation/link";
import { formatPence } from "@/lib/dealers/billing/checkout";
import { continuationGrant } from "@/lib/dealers/billing/self-service";
import { currentOffer, offerView } from "@/lib/dealers/billing/repository";
import { localBillingDay, priceAt } from "@/lib/dealers/billing/schedule";
import { dealerBillingAvailable, isLiveDealerOnboardingEnabled } from "@/lib/dealers/billing/ripple-links";

export async function BillingContinuation({ dealerId }: { dealerId: string }) {
  if (!dealerBillingAvailable(dealerId)) return null;
  const offer = await currentOffer(dealerId);
  if (offer && Boolean(offer.rippleLinkCode) !== isLiveDealerOnboardingEnabled(process.env, dealerId)) return null;
  if (!offer && !(await continuationGrant(dealerId))) return null;
  if (offer && ["DRAFT", "WITHDRAWN", "ON_HOLD"].includes(offer.status))
    return null;
  const arranged = offer?.status === "ARRANGED" || offer?.status === "ACTIVE";
  return (
    <section className="mb-5 space-y-2 rounded-lg border border-border bg-surface p-4">
      {arranged && (
        <>
          <h2 className="text-lg font-semibold">Your billing is set up</h2>
          {offer.nextDue && (
            <p>
              {offer.status === "ARRANGED"
                ? "Your card has been verified. Your first monthly payment is "
                : "Your next monthly payment is "}
              {formatPence(priceAt(offerView(offer).terms, offer.paidCount))} on{" "}
              {localBillingDay(offer.nextDue)}.
            </p>
          )}
        </>
      )}
      <Link className="font-semibold underline" href="/dealer/billing-offer">
        {!offer
          ? "Continue your dealer membership"
          : offer.status === "INVITED"
            ? "Review your membership offer"
            : "Manage billing"}
      </Link>
    </section>
  );
}
