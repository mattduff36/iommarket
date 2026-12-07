import { beforeEach, expect, it, vi } from "vitest";
import { recordPublicVisit } from "@/lib/analytics/listing-contact-cohort";

const mocks = vi.hoisted(() => ({ record: vi.fn(), exempt: vi.fn(), allowed: vi.fn(), viewer: vi.fn() }));
vi.mock("@/lib/listings/record-view", () => ({ recordListingView: mocks.record }));
vi.mock("@/lib/rate-limit-exemptions", () => ({ isRateLimitExempt: mocks.exempt }));
vi.mock("@/lib/analytics/contact-visit", () => ({ contactAnalyticsAllowed: mocks.allowed, listingViewer: mocks.viewer }));
const input = { listingId: "live", ownerAuthUserId: "owner", viewer: null, sellerKind: "Dealer", dealerId: "dealer-at-first-view", phoneOffered: true, contactAvailable: true } as const;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.viewer.mockResolvedValue({ identifiable: true, hash: { viewerHash: "listing-specific", viewerHashVersion: 1 } });
  mocks.allowed.mockResolvedValue(true);
  mocks.exempt.mockResolvedValue(false);
  mocks.record.mockResolvedValue({ id: "visit", contactSellerKind: "Dealer" });
});

it("excludes previews, sample sellers, exempt QA traffic and missing consent on both sides", async () => {
  vi.stubEnv("VERCEL_ENV", "preview");
  expect(await recordPublicVisit(input)).toBeNull();
  vi.stubEnv("VERCEL_ENV", "production");
  expect(await recordPublicVisit({ ...input, ownerAuthUserId: "00000000-0000-0000-0000-sample" })).toBeNull();
  mocks.exempt.mockResolvedValueOnce(true);
  expect(await recordPublicVisit(input)).toBeNull();
  mocks.allowed.mockResolvedValueOnce(false);
  expect(await recordPublicVisit(input)).toBeNull();
  for (const [view] of mocks.record.mock.calls) {
    expect(view).not.toHaveProperty("contactDealerId");
    expect(view).not.toHaveProperty("phoneOffered");
    expect(view).not.toHaveProperty("contactSellerKind");
  }
  expect(await recordPublicVisit(input)).toBe("visit");
  expect(mocks.record.mock.lastCall?.[0]).toMatchObject({ phoneOffered: true, contactSellerKind: "Dealer", contactDealerId: "dealer-at-first-view" });
});

it("keeps pre-coverage visits unmeasured and tolerates a failed view write", async () => {
  mocks.record.mockResolvedValueOnce({ id: "old", contactSellerKind: null });
  expect(await recordPublicVisit(input)).toBeNull();
  mocks.record.mockRejectedValueOnce(new Error("Database unavailable"));
  expect(await recordPublicVisit(input)).toBeNull();
});
it("keeps owners and administrators outside measured visits and attributes another dealer's visit to the seller", async () => {
  const viewer={id:"local-account", authUserId:input.ownerAuthUserId,email:"test@example.com",role:"DEALER"};
  expect(await recordPublicVisit({...input,viewer})).toBeNull();
  expect(mocks.record.mock.lastCall?.[0]).not.toHaveProperty("contactDealerId");
  expect(await recordPublicVisit({...input,viewer:{...viewer,authUserId:"admin-auth",role:"ADMIN"}})).toBeNull();
  expect(mocks.record.mock.lastCall?.[0]).not.toHaveProperty("contactSellerKind");
  expect(await recordPublicVisit({...input,viewer:{...viewer,authUserId:"another-dealer"}})).toBe("visit");
  expect(mocks.record.mock.lastCall?.[0].contactDealerId).toBe(input.dealerId);
});
