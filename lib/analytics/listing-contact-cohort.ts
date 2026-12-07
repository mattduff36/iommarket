import { contactAnalyticsAllowed, listingViewer } from "./contact-visit";
import { recordListingView } from "@/lib/listings/record-view";
import { isPlaceholderAuthUserId } from "@/lib/listings/sample-visibility";
import { isPreviewPackUser } from "@/lib/preview-packs/frontend-visibility";
import { isRateLimitExempt } from "@/lib/rate-limit-exemptions";
import { requiresStagingAdmin } from "@/lib/deployment/staging-access-policy";

interface VisitContext {
  listingId: string;
  ownerAuthUserId: string;
  viewer: { id: string; authUserId: string; email: string; role: string } | null;
  sellerKind: "Dealer" | "Private";
  dealerId?: string | null;
  contactAvailable: boolean;
  phoneOffered: boolean;
}

async function measureContact(input: VisitContext) {
  if (!input.contactAvailable || requiresStagingAdmin() || isPlaceholderAuthUserId(input.ownerAuthUserId)) return false;
  const viewer = input.viewer;
  if (viewer && (viewer.role === "ADMIN" || viewer.authUserId === input.ownerAuthUserId
    || isPlaceholderAuthUserId(viewer.authUserId) || isPreviewPackUser(viewer))) return false;
  try {
    return await contactAnalyticsAllowed() && !(await isRateLimitExempt());
  } catch {
    return false;
  }
}

export async function recordPublicVisit(input: VisitContext) {
  try {
    const { identifiable, hash } = await listingViewer(input.listingId, input.viewer?.id);
    if (!hash) return null;
    const measure = identifiable && await measureContact(input);
    const visit = await recordListingView({
      listingId: input.listingId, viewerId: input.viewer?.id, ...hash,
      ...(measure ? {
        contactSellerKind: input.sellerKind,
        phoneOffered: input.phoneOffered,
        ...(input.sellerKind === "Dealer" && input.dealerId ? { contactDealerId: input.dealerId } : {}),
      } : {}),
    });
    return measure && visit.contactSellerKind ? visit.id : null;
  } catch {
    // A failed analytics write must leave both contact methods available.
    return null;
  }
}
