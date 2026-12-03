CREATE TABLE "DealerBillingOffer" (
"id" TEXT PRIMARY KEY, "dealerId" TEXT NOT NULL REFERENCES "DealerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE,
"contact" TEXT NOT NULL, "status" TEXT NOT NULL, "terms" JSONB NOT NULL, "mode" TEXT NOT NULL,
"fixedEnd" TIMESTAMP(3), "expiresAt" TIMESTAMP(3) NOT NULL, "firstDue" TIMESTAMP(3), "nextDue" TIMESTAMP(3),
"acceptedAt" TIMESTAMP(3), "paidCount" INTEGER NOT NULL DEFAULT 0, "history" JSONB NOT NULL,
"createdBy" TEXT NOT NULL, "claimId" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL);
ALTER TABLE "DealerBillingOffer" ENABLE ROW LEVEL SECURITY;
CREATE UNIQUE INDEX "DealerBillingOffer_claimId_key" ON "DealerBillingOffer"("claimId");
CREATE INDEX "DealerBillingOffer_dealerId_createdAt_idx" ON "DealerBillingOffer"("dealerId","createdAt");
CREATE INDEX "DealerBillingOffer_status_nextDue_idx" ON "DealerBillingOffer"("status","nextDue");
CREATE UNIQUE INDEX "DealerBillingOffer_one_open" ON "DealerBillingOffer"("dealerId") WHERE "status" IN ('INVITED','ARRANGED','ACTIVE','FAILED');
