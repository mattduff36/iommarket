import { isStagingOnlyFeatureEnabled } from "@/lib/deployment/environment";
import { isLiveDealerOnboardingEnabled } from "./ripple-links";

export const liveBillingCampaign = "live-dealer-billing-offers";
export const stagingBillingCampaign = "staging-billing-offers";
export function isBillingCampaign(key?: string) {
  return key === liveBillingCampaign || key === stagingBillingCampaign;
}
export function billingCampaignAvailable(key?: string) {
  if (key === liveBillingCampaign) return isLiveDealerOnboardingEnabled();
  if (key === stagingBillingCampaign) return isStagingOnlyFeatureEnabled();
  return true;
}
