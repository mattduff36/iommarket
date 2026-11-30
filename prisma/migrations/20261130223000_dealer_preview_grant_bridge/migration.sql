-- A DEV billing bridge keeps listings visible between grant expiry and first collection.
-- Keep the original uniqueness guarantee for all administrator-issued grants.
BEGIN;
CREATE UNIQUE INDEX "Subscription_one_manual_grant" ON "Subscription" ("dealerId")
WHERE "source" = 'ADMIN_GRANT' AND "status" = 'ACTIVE'
AND NOT ("paymentProvider" = 'DEV' AND left(id, 15) = 'billing-bridge-');
CREATE UNIQUE INDEX "Subscription_one_simulation_bridge" ON "Subscription" ("dealerId")
WHERE "source" = 'ADMIN_GRANT' AND "status" = 'ACTIVE'
AND "paymentProvider" = 'DEV' AND left(id, 15) = 'billing-bridge-';
DROP INDEX "Subscription_active_admin_grant_dealerId_key";
COMMIT;
