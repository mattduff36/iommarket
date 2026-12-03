BEGIN;
ALTER TABLE "DealerBillingOffer"
  ADD COLUMN "rippleLinkCode" TEXT,
  ADD COLUMN "rippleMerchantReference" TEXT,
  ADD COLUMN "rippleCheckoutStartedAt" TIMESTAMP(3),
  ADD COLUMN "rippleSignupId" TEXT,
  ADD COLUMN "rippleLastEventAt" TIMESTAMP(3),
  ADD COLUMN "rippleLastEventType" TEXT;
CREATE UNIQUE INDEX "DealerBillingOffer_rippleMerchantReference_key" ON "DealerBillingOffer"("rippleMerchantReference");
CREATE UNIQUE INDEX "DealerBillingOffer_rippleSignupId_key" ON "DealerBillingOffer"("rippleSignupId");
CREATE INDEX "DealerBillingOffer_rippleLinkCode_idx" ON "DealerBillingOffer"("rippleLinkCode");
ALTER TABLE "ProviderPaymentClaim"
  ADD COLUMN "onboardingSetupOfferId" TEXT REFERENCES "DealerBillingOffer"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  DROP CONSTRAINT "ProviderPaymentClaim_owner_check",
  ADD CONSTRAINT "ProviderPaymentClaim_owner_check" CHECK (num_nonnulls("paymentId", "subscriptionChargeId", "onboardingSetupOfferId") = 1);
CREATE UNIQUE INDEX "ProviderPaymentClaim_onboardingSetupOfferId_key" ON "ProviderPaymentClaim"("onboardingSetupOfferId");

-- A confirmed setup bridges only the gap between the original grant and first collection.
-- Keep the existing uniqueness rules for real manual grants and simulated bridges.
CREATE UNIQUE INDEX "Subscription_one_manual_grant_v2" ON "Subscription" ("dealerId")
WHERE "source" = 'ADMIN_GRANT' AND "status" = 'ACTIVE'
AND NOT ("paymentProvider" = 'DEV' AND left(id, 15) = 'billing-bridge-')
AND NOT ("paymentProvider" = 'RIPPLE' AND left(id, 22) = 'billing-bridge-ripple-');
DROP INDEX "Subscription_one_manual_grant";
ALTER INDEX "Subscription_one_manual_grant_v2" RENAME TO "Subscription_one_manual_grant";
CREATE UNIQUE INDEX "Subscription_one_ripple_bridge" ON "Subscription" ("dealerId")
WHERE "source" = 'ADMIN_GRANT' AND "status" = 'ACTIVE'
AND "paymentProvider" = 'RIPPLE' AND left(id, 22) = 'billing-bridge-ripple-';
COMMIT;
