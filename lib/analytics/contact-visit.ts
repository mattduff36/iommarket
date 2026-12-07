import { cookies, headers } from "next/headers";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { buildViewerHash } from "@/lib/privacy/viewer-hash";
import { COOKIE_CONSENT_COOKIE_NAME, isAnalyticsAllowed, parseCookieConsent } from "@/lib/consent/cookie-consent";

export async function contactAnalyticsAllowed() {
  const stored = (await cookies()).get(COOKIE_CONSENT_COOKIE_NAME)?.value;
  return isAnalyticsAllowed(parseCookieConsent(stored));
}

export async function listingViewer(listingId: string, userId?: string) {
  const request = await headers();
  const ip = request.get("x-forwarded-for")?.split(",")[0]?.trim() || request.get("x-real-ip");
  return { identifiable: Boolean(ip || userId), hash: buildViewerHash({ listingId, ip, userId }) };
}

export type ContactEvent = "phoneRevealed" | "diallerTapped" | "formOpened" | "messageSubmitted";

// Every event updates its original visit. Repeats are idempotent and cannot
// move the event to another day's cohort or create a missing denominator.
export async function markContactEvent(listingId: string, visitId: string | null, event: ContactEvent) {
  if (typeof visitId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(visitId)) return;
  try {
    if (!(await contactAnalyticsAllowed())) return;
    const viewer = await getCurrentUser();
    if (viewer?.role === "ADMIN") return;
    const { hash, identifiable } = await listingViewer(listingId, viewer?.id);
    if (!hash || !identifiable) return;
    await db.listingView.updateMany({
      where: {
        ...(viewer ? { listing: { userId: { not: viewer.id } } } : {}),
        id: visitId, listingId, viewerHash: hash.viewerHash,
        createdAt: { gt: new Date(Date.now() - 86_400_000) },
        contactSellerKind: { not: null },
        ...(event === "phoneRevealed" || event === "diallerTapped" ? { phoneOffered: true } : {}),
        ...(event === "diallerTapped" ? { phoneRevealed: true } : {}),
        [event]: false,
      },
      data: { [event]: true },
    });
  } catch {
    // Optional measurement must never interrupt contact or invite a repeat send.
  }
}
