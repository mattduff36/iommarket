import Link from "@/components/navigation/link";
import { continuationGrant } from "@/lib/dealers/billing/self-service";
import { currentOffer } from "@/lib/dealers/billing/repository";
import { isStagingOnlyFeatureEnabled } from "@/lib/deployment/environment";
export async function BillingContinuation({ dealerId }: { dealerId: string }) {
  if (!isStagingOnlyFeatureEnabled()) return null;
  const offer = await currentOffer(dealerId);
  if (
    offer
      ? ["DRAFT", "WITHDRAWN","ON_HOLD"].includes(offer.status)
      : !(await continuationGrant(dealerId))
  )
    return null;
  return (
    <section className="mb-5 rounded-lg border border-border p-4">
      <Link className="font-semibold underline" href="/dealer/billing-offer">
        {!offer
          ? "Continue your dealer membership"
          : offer.status === "INVITED"
            ? "Continue with Dealer " +
              (offer.terms &&
              typeof offer.terms === "object" &&
              "tier" in offer.terms &&
              offer.terms.tier === "STARTER"
                ? "Starter"
                : "Pro")
            : offer.status === "ARRANGED"
              ? "Billing arranged · View schedule"
              : "Manage simulated billing"}
      </Link>
    </section>
  );
}
