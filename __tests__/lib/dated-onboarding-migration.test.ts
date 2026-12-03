import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

it("retains one manual grant alongside each permitted bridge, and exactly one owner per provider claim", async () => {
  const db = new PGlite();
  try {
    // Recreate the predecessor tables and indexes in memory, including ordinary records.
    await db.exec(`
      CREATE TABLE "DealerBillingOffer"(id text PRIMARY KEY);
      CREATE TABLE "ProviderPaymentClaim" (id text, "paymentId" text, "subscriptionChargeId" text,
        CONSTRAINT "ProviderPaymentClaim_owner_check" CHECK (num_nonnulls("paymentId","subscriptionChargeId") = 1));
      CREATE TABLE "Subscription" (id text PRIMARY KEY, "dealerId" text, source text, status text, "paymentProvider" text);
      CREATE UNIQUE INDEX "Subscription_active_admin_grant_dealerId_key" ON "Subscription" ("dealerId") WHERE source='ADMIN_GRANT' AND status='ACTIVE';
      INSERT INTO "DealerBillingOffer" VALUES ('offer');
      INSERT INTO "ProviderPaymentClaim" VALUES ('legacy','payment',NULL);
      INSERT INTO "Subscription" VALUES ('original','dealer','ADMIN_GRANT','ACTIVE','ADMIN');
    `);
    for (const migration of [
      "20261130223000_dealer_preview_grant_bridge",
      "20261203010000_dated_dealer_ripple",
    ]) {
      await db.exec(await readFile("prisma/migrations/" + migration + "/migration.sql", "utf8"));
    }
    await db.exec(`INSERT INTO "Subscription" VALUES ('billing-bridge-test','dealer','ADMIN_GRANT','ACTIVE','DEV'),
      ('billing-bridge-ripple-test','dealer','ADMIN_GRANT','ACTIVE','RIPPLE');`);
    await expect(
      db.exec(`INSERT INTO "Subscription" VALUES ('second','dealer','ADMIN_GRANT','ACTIVE','ADMIN')`),
    ).rejects.toThrow(/duplicate/);
    await expect(
      db.exec(
        `INSERT INTO "Subscription" VALUES ('billing-bridge-ripple-other','dealer','ADMIN_GRANT','ACTIVE','RIPPLE')`,
      ),
    ).rejects.toThrow(/duplicate/);
    await db.exec(
      `INSERT INTO "ProviderPaymentClaim" (id,"onboardingSetupOfferId") VALUES ('setup','offer')`,
    );
    await expect(
      db.exec(`UPDATE "ProviderPaymentClaim" SET "subscriptionChargeId"='charge' WHERE id='setup'`),
    ).rejects.toThrow(/check constraint/);
  } finally {
    await db.close();
  }
}, 20000);
