ALTER TABLE "ListingView"
  ADD COLUMN "contactSellerKind" TEXT,
  ADD COLUMN "phoneOffered" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "phoneRevealed" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "diallerTapped" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "formOpened" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "messageSubmitted" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "ListingView_contactSellerKind_createdAt_idx" ON "ListingView" ("contactSellerKind", "createdAt");
