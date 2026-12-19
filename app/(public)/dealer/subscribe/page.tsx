export const dynamic = "force-dynamic";

import { DEALER_PRO_PHOTO_LIMIT } from "@/lib/listings/photo-limits";
import type { Metadata } from "next";
import { graceFor } from "@/lib/dealers/billing/grace";
import { formatIsleOfManDateTime } from "@/lib/dealers/onboarding/campaign-window";
import { continuationGrant } from "@/lib/dealers/billing/self-service";
import { dealerBillingAvailable } from "@/lib/dealers/billing/ripple-links";
import { BillingContinuation } from "@/components/account/billing-continuation";
import { redirect } from "next/navigation";
import { isRipplePreviewRuntime } from "@/lib/payments/ripple-config";
import { isSampleCheckoutEnabled } from "@/lib/payments/sample-checkout-config";
import { requireAcceptedUser } from "@/lib/policy/gate";
import { getCurrentDealerEntitlement } from "@/lib/dealers/entitlement";
import {
  DEALER_TIER_LABELS,
  getDealerListingCapFeature,
} from "@/lib/config/dealer-tiers";
import { getDealerPlanPricePence, getMarketplacePricing } from "@/lib/config/marketplace-pricing";
import { formatGbpFromPence } from "@/lib/formatting/gbp";
import { SubscribeForm } from "./subscribe-form";

export const metadata: Metadata = {
  title: "Dealer Subscription",
  description: "Subscribe to a dealer plan on itrader.im.",
};

const TIER_DETAILS = {
  STARTER: {
    features: [
      getDealerListingCapFeature("STARTER"),
      "Dedicated dealer profile page",
      "Up to 20 photos per listing",
      "Dealer dashboard",
      "Phone number displayed",
      "Cancel anytime",
    ],
  },
  PRO: {
    features: [
      getDealerListingCapFeature("PRO"),
      "All Starter features",
      `Up to ${DEALER_PRO_PHOTO_LIMIT} photos per listing`,
      "Dealer dashboard",
      "Ideal for larger inventories",
      "Cancel anytime",
    ],
  },
} as const;

interface Props {
  searchParams?: Promise<{ tier?: string; plan?: string }>;
}

export default async function DealerSubscribePage({ searchParams }: Props) {
  const params = searchParams ? await searchParams : {};
  const tier = params.tier === "PRO" || params.tier === "STARTER"
    ? params.tier
    : "STARTER";
  const intendedSubscribePath = `/dealer/subscribe?tier=${tier}`;

  const [user, pricing] = await Promise.all([
    requireAcceptedUser(intendedSubscribePath),
    getMarketplacePricing(),
  ]);
  if (user.role === "ADMIN") redirect("/admin");

  const dealerProfile = user.dealerProfile;

  if (dealerProfile) {
    const entitlement = await getCurrentDealerEntitlement(user);
    if (entitlement) {
      if(dealerBillingAvailable() && await continuationGrant(dealerProfile.id)) redirect("/dealer/billing-offer");
      redirect("/dealer/dashboard");
    }
  }

  const grace = dealerProfile ? await graceFor(dealerProfile.id) : null;
  const tierLabel = DEALER_TIER_LABELS[tier];
  const details = TIER_DETAILS[tier];
  const tierPrice = formatGbpFromPence(getDealerPlanPricePence(pricing, tier));

  return (
    <div className="mx-auto max-w-lg">
      {dealerProfile && <BillingContinuation dealerId={dealerProfile.id}/>}
      {dealerProfile && (
        <div role="status" className="mb-8 rounded-lg border border-border bg-surface p-4 text-sm text-text-secondary">
          <p className="font-semibold text-text-primary">{grace ? "Your dealer membership is in its grace period" : "Your dealer membership is not active"}</p>
          <p className="mt-2">{grace
            ? "Eligible existing listings stay visible until " + formatIsleOfManDateTime(grace) + ". New publishing is paused until you choose a plan."
            : "Your dealer listings are hidden from buyers until membership is restored. Your account and saved listings are still available. Expired listings will still need renewal."}</p>
          <p className="mt-2">Choose a plan below, or contact iTrader if you believe your access should still be active.</p>
        </div>
      )}
      <div className="mb-8 text-center">
        <h1 className="section-heading-accent font-heading text-2xl font-bold text-text-primary sm:text-3xl">
          Dealer {tierLabel} Plan
        </h1>
        <p className="mt-2 text-sm text-text-secondary">
          {tierPrice}/month &middot; Cancel anytime
        </p>
      </div>

      <SubscribeForm
        checkoutUnavailable={isRipplePreviewRuntime() && !isSampleCheckoutEnabled()}
        tier={tier}
        tierLabel={tierLabel}
        tierPrice={tierPrice}
        features={details.features}
        hasDealerProfile={Boolean(dealerProfile)}
      />
    </div>
  );
}
