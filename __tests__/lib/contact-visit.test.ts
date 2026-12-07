import { beforeEach, expect, it, vi } from "vitest";
import { buildCookieConsent } from "@/lib/consent/cookie-consent";
import { markContactEvent } from "@/lib/analytics/contact-visit";
import { buildViewerHash } from "@/lib/privacy/viewer-hash";

const mocks = vi.hoisted(() => ({ update: vi.fn(), consent: vi.fn(), viewer: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { listingView: { updateMany: mocks.update } } }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.viewer }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-real-ip": "192.0.2.1" }),
  cookies: async () => ({ get: () => ({ value: mocks.consent() }) }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("VIEWER_HASH_SECRET", "local-fixture");
  mocks.consent.mockReturnValue(JSON.stringify(buildCookieConsent(true, false)));
});

it("binds dialler taps to an eligible, previously revealed visit for this listing and viewer", async () => {
  await markContactEvent("listing-a", "visit-a", "diallerTapped");
  const hash = buildViewerHash({ listingId: "listing-a", ip: "192.0.2.1" });
  expect(mocks.update).toHaveBeenCalledWith({
    where: {
      listingId: "listing-a", id: "visit-a", viewerHash: hash?.viewerHash, createdAt: { gt: expect.any(Date) },
      contactSellerKind: { not: null }, phoneOffered: true, phoneRevealed: true, diallerTapped: false,
    }, data: { diallerTapped: true },
  });
  await markContactEvent("listing-b", "visit-a", "phoneRevealed");
  expect(mocks.update.mock.lastCall?.[0].where.viewerHash).not.toBe(hash?.viewerHash);
});

it("rejects malformed visit identifiers, respects withdrawn analytics consent and tolerates failed writes", async () => {
  await markContactEvent("listing-a", "../other", "formOpened");
  mocks.consent.mockReturnValueOnce(JSON.stringify(buildCookieConsent(false, true)));
  await markContactEvent("listing-a", "visit-a", "formOpened");
  expect(mocks.update).not.toHaveBeenCalled();
  mocks.update.mockRejectedValueOnce(new Error("offline"));
  await expect(markContactEvent("listing-a", "visit-a", "messageSubmitted")).resolves.toBeUndefined();
});
it("prevents administrators and owners marking historical visit tokens", async () => {
  mocks.viewer.mockResolvedValueOnce({id:"local-user",role:"ADMIN"});
  await markContactEvent("listing-a","visit-a","messageSubmitted");
  expect(mocks.update).not.toHaveBeenCalled();
  mocks.viewer.mockResolvedValueOnce({id:"local-user",role:"DEALER"});
  await markContactEvent("listing-a","visit-a","formOpened");
  expect(mocks.update.mock.lastCall?.[0].where.listing).toEqual({userId:{not:"local-user"}});
});
