"use server";

import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { z } from "zod";
import { db } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import { publicListingSellerWhere } from "@/lib/listings/dealer-visibility";
import { applySampleListingVisibility, getSampleVisibility } from "@/lib/listings/sample-visibility";
import { liveListingWhere } from "@/lib/listings/expiry";
import { contactPhone } from "@/lib/listings/contact-phone";
import { markContactEvent } from "@/lib/analytics/contact-visit";

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);

export async function revealListingPhone(listingId: string, visitId: string | null) {
  if (!id.safeParse(listingId).success) return null;
  const request = await headers();
  const address = request.get("x-vercel-forwarded-for") || request.get("x-forwarded-for")?.split(",")[0] || "unknown";
  const key = createHash("sha256").update(address).digest("hex");
  const limit = await checkRateLimit(key, { policy: "listing-phone", windowMs: 60_000, maxRequests: 30 });
  if (!limit.allowed) return null;
  const sample = await getSampleVisibility();
  const now = new Date();
  const listing = await db.listing.findFirst({
    where: applySampleListingVisibility({
      id: listingId, AND: [liveListingWhere(now), publicListingSellerWhere(now, sample)],
    }, { ...sample, excludePreviewPacks: true }),
    select: { dealer: { select: { phone: true } } },
  });
  const phone = contactPhone(listing?.dealer?.phone);
  if (phone) await markContactEvent(listingId, visitId, "phoneRevealed");
  return phone;
}

export async function recordContactInteraction(listingId: string, visitId: string | null, event: "diallerTapped" | "formOpened") {
  if (!id.safeParse(listingId).success || (event !== "diallerTapped" && event !== "formOpened")) return;
  await markContactEvent(listingId, visitId, event);
}
