import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { canUseStagingDealerInvitation } from "@/lib/deployment/staging-dealer-invitation";
import { createOnboardingToken, ONBOARDING_CLAIM_COOKIE } from "@/lib/dealers/onboarding/tokens";

const lookup = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({db: {dealerOnboardingInvite: {findUnique: lookup}}}));
const token = createOnboardingToken();
const origin = "https://itrader.dev";
const claim = origin + "/dealer/onboarding/claim?token=" + token;
const invite = {recipientEmailNorm: "mattduff36@gmail.com", targetAuthUserId: "prepared",
  status: "SENT", expiresAt: new Date(Date.now()+3600000), user: {disabledAt: null, deletedAt: null}};
beforeEach(() => lookup.mockReset().mockResolvedValue(invite));
it("admits the invited tester before signup and binds acceptance to the recovered login", async () => {
  expect(await canUseStagingDealerInvitation(new NextRequest(claim))).toBe(true);
  const accept = new NextRequest(origin + "/dealer/onboarding/accept", {headers: {cookie: ONBOARDING_CLAIM_COOKIE + "=" + token}});
  expect(await canUseStagingDealerInvitation(accept,"prepared")).toBe(true);
  expect(await canUseStagingDealerInvitation(accept,"unrelated")).toBe(false);
  expect(await canUseStagingDealerInvitation(accept)).toBe(false);
});
it("requires an active invitation to an approved tester", async () => {
  for (const change of [{status:"REVOKED"}, {expiresAt: new Date(0)}, {recipientEmailNorm:"customer@example.org"}, {user:{disabledAt:new Date(), deletedAt:null}}]) {
    lookup.mockResolvedValueOnce({...invite, ...change});
    expect(await canUseStagingDealerInvitation(new NextRequest(claim))).toBe(false);
  }
});
