ALTER TABLE "ListingView" ADD COLUMN "contactDealerId" TEXT;
CREATE INDEX "ListingView_contactDealerId_createdAt_idx" ON "ListingView" ("contactDealerId", "createdAt");

CREATE TABLE "SearchDemand" (
  "id" UUID PRIMARY KEY,
  "day" DATE NOT NULL,
  "criteria" JSONB NOT NULL CHECK (jsonb_typeof("criteria") = 'object'),
  "resultCount" INTEGER NOT NULL CHECK ("resultCount" >= 0)
);
CREATE INDEX "SearchDemand_day_idx" ON "SearchDemand" ("day");
ALTER TABLE "SearchDemand" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "SearchDemand" FROM PUBLIC, anon, authenticated;
