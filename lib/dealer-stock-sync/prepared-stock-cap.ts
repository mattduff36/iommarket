import type { DealerTier } from "@prisma/client";
import { getDealerListingCap } from "@/lib/config/dealer-tiers";

export function preparedStockCap(input: {
  tier: DealerTier;
  dealerId: string;
  registryKey: string;
}) {
  return getDealerListingCap(input.tier);
}
