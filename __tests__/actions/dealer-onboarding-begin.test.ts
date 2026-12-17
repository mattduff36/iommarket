import { resetRateLimitsForTests } from "@/lib/rate-limit";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockDb, recoveryMock, writeCookieMock } = vi.hoisted(() => ({
  mockDb: {
    dealerOnboardingInvite: { findUnique: vi.fn(), updateMany: vi.fn() },
    dealerBillingOffer: { count: vi.fn(), findFirst: vi.fn() },
    siteSetting: { findUnique: vi.fn(), create: vi.fn(), delete: vi.fn(), upsert: vi.fn() },
    $transaction: vi.fn(),
  },
  recoveryMock: vi.fn(),
  writeCookieMock: vi.fn(),
}));

const { live, deliver } = vi.hoisted(() => ({ live: vi.fn(), deliver: vi.fn() }));
vi.mock("@/lib/dealers/billing/ripple-links", () => ({ isLiveDealerOnboardingEnabled: live }));
vi.mock("@/lib/dealers/billing/delivery", () => ({
  billingEmailUrl: (path: string) => "https://itrader.im" + path, deliverBillingEmail: deliver,
}));
vi.mock("@/lib/db", () => ({ db: mockDb }));
vi.mock("@/lib/deployment/environment", async (original) => ({
  ...await original<typeof import("@/lib/deployment/environment")>(),
  isStagingOnlyFeatureEnabled: () => true,
}));
vi.mock("@/lib/dealers/onboarding/auth-admin", () => ({
  generateDealerRecoveryLink: (...args: unknown[]) => recoveryMock(...args),
  invalidateDealerAuthSessions: vi.fn(),
  revokeAuthUserSessions: vi.fn(),
  updateAuthUserEmail: vi.fn(),
}));
vi.mock("@/lib/dealers/onboarding/claim-cookie", () => ({
  writeOnboardingClaimCookie: (...args: unknown[]) => writeCookieMock(...args),
  readOnboardingClaimCookie: vi.fn(),
  clearOnboardingClaimCookie: vi.fn(),
}));
vi.mock("@/lib/monitoring", () => ({ captureException: vi.fn() }));
import { beginDealerOnboardingClaim } from "@/actions/dealer-onboarding";
import { buildOnboardingRedirectUrl } from "@/lib/dealers/onboarding/recovery-link";
import { resolveOnboardingOrigin } from "@/lib/dealers/onboarding/deployment-origin";
import { createOnboardingToken, hashOnboardingToken } from "@/lib/dealers/onboarding/tokens";

const token = createOnboardingToken();
const invite = {
  id: "invite-1",
  tokenHash: hashOnboardingToken(token),
  status: "SENT",
  expiresAt: new Date("2099-01-01T00:00:00.000Z"),
  claimedAt: null,
  originalEmail: "atholgarage@itrader.im.preview",
  recipientEmailNorm: "owner@athol.im",
  targetAuthUserId: "auth-1",
};

describe("beginDealerOnboardingClaim", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimitsForTests();
    live.mockReturnValue(false);
    mockDb.siteSetting.findUnique.mockResolvedValue(null);
    mockDb.dealerBillingOffer.findFirst.mockResolvedValue(null);
    mockDb.$transaction.mockImplementation(callback => callback(mockDb));
    mockDb.dealerOnboardingInvite.findUnique.mockResolvedValue(invite);
    mockDb.dealerOnboardingInvite.updateMany.mockResolvedValue({ count: 1 });
    recoveryMock.mockResolvedValue({
      actionLink:
        "https://itrader.im/auth/callback?token_hash=hashed-recovery-token&type=recovery&next=%2Fdealer%2Fonboarding%2Faccept",
      authUserId: "auth-1",
    });
    writeCookieMock.mockResolvedValue(undefined);
  });

  it("lets an old invitation restart securely and accepts an unused proof months later with membership mail off", async () => {
    live.mockReturnValue(true);
    vi.stubEnv("DEALER_MEMBERSHIP_MAIL", "0");
    try {
      const old = {...invite, dealerId:"dealer", campaign:{key:"live-dealer-billing-offers"},
        expiresAt:new Date("2020-01-01"), status:"EXPIRED"};
      mockDb.dealerBillingOffer.count.mockResolvedValue(1);
      mockDb.dealerOnboardingInvite.findUnique.mockResolvedValue(old);
      await expect(beginDealerOnboardingClaim({token})).resolves.toEqual({verificationSent:true});
      expect(recoveryMock).not.toHaveBeenCalled();
      expect(deliver).toHaveBeenCalledWith(invite.recipientEmailNorm, expect.anything(), expect.any(String), "dealer");
      await expect(beginDealerOnboardingClaim({token})).resolves.toHaveProperty("error");
      expect(deliver).toHaveBeenCalledTimes(1);
      const mail = deliver.mock.calls[0][1].text;
      expect(mail).not.toContain("minutes");
      const verification = new URL(mail.slice(mail.indexOf("https://"))).searchParams.get("token")!;
      const saved = mockDb.siteSetting.create.mock.calls[0][0].data;
      expect(JSON.stringify(saved)).not.toContain(verification);
      mockDb.siteSetting.findUnique.mockResolvedValue({...saved,updatedAt:new Date("2020-01-01")});
      mockDb.dealerOnboardingInvite.findUnique.mockResolvedValueOnce(null);
      await expect(beginDealerOnboardingClaim({token:verification})).resolves.toHaveProperty("data.actionLink");
      const session = writeCookieMock.mock.calls[0][0];
      expect(session).not.toBe(token);
      expect(session).not.toBe(verification);
      expect(mockDb.siteSetting.delete).toHaveBeenCalledWith({where:{key:saved.key}});
      const alias = mockDb.siteSetting.upsert.mock.calls[0][0].create;
      expect(alias.key).toContain(old.tokenHash);
      expect(alias.value.current).toBe(hashOnboardingToken(session));
      const rotated = {...old,status:"CLAIMING",tokenHash:alias.value.current};
      mockDb.dealerOnboardingInvite.findUnique.mockResolvedValueOnce(null).mockResolvedValue(rotated);
      await expect(beginDealerOnboardingClaim({token:verification})).resolves.toHaveProperty("error");
      mockDb.siteSetting.findUnique.mockResolvedValue(alias);
      mockDb.dealerOnboardingInvite.findUnique.mockResolvedValueOnce(null);
      await expect(beginDealerOnboardingClaim({token})).resolves.toMatchObject({error:expect.stringMatching(/inbox/)});
      resetRateLimitsForTests();
      mockDb.dealerOnboardingInvite.findUnique.mockResolvedValueOnce(null);
      await expect(beginDealerOnboardingClaim({token})).resolves.toEqual({verificationSent:true});
      expect(deliver).toHaveBeenCalledTimes(2);
      expect(recoveryMock).toHaveBeenCalledTimes(1);
    } finally { vi.unstubAllEnvs(); }
  });

  it.each(["recipientEmailNorm","targetAuthUserId","dealerId","tokenHash"])("rejects a verification link after %s changes", async field => {
    const current = {...invite,dealerId:"dealer",[field]:"changed"};
    mockDb.dealerOnboardingInvite.findUnique.mockResolvedValueOnce(null).mockResolvedValue(current);
    mockDb.siteSetting.findUnique.mockResolvedValue({value:{id:invite.id,current:invite.tokenHash,original:invite.tokenHash,
      target:invite.targetAuthUserId,dealerId:"dealer",recipient:invite.recipientEmailNorm}});
    await expect(beginDealerOnboardingClaim({token:"verify_"+token})).resolves.toHaveProperty("error");
    expect(deliver).not.toHaveBeenCalled();
    expect(recoveryMock).not.toHaveBeenCalled();
    expect(mockDb.dealerOnboardingInvite.updateMany).not.toHaveBeenCalled();
  });

  it.each(["ON_HOLD", "REVOKED", "WITHDRAWN"])("does not email or issue recovery for %s", async status => {
    live.mockReturnValue(true);
    mockDb.dealerOnboardingInvite.findUnique.mockResolvedValue({...invite, dealerId:"dealer", expiresAt:new Date(0),
      campaign:{key:"live-dealer-billing-offers"}, revokedAt:status==="REVOKED"?new Date():null});
    mockDb.dealerBillingOffer.count.mockResolvedValue(status==="WITHDRAWN"?0:1);
    mockDb.dealerBillingOffer.findFirst.mockResolvedValue({status});
    await expect(beginDealerOnboardingClaim({token})).resolves.toHaveProperty("error");
    expect(deliver).not.toHaveBeenCalled();
    expect(recoveryMock).not.toHaveBeenCalled();
  });

  it("continues a stored invitation on the current onboarding origin", async () => {
    await expect(beginDealerOnboardingClaim({ token })).resolves.toEqual({
      data: {
        actionLink:
          "https://itrader.im/auth/callback?token_hash=hashed-recovery-token&type=recovery&next=%2Fdealer%2Fonboarding%2Faccept",
      },
    });
    expect(writeCookieMock).toHaveBeenCalledWith(token);
    expect(recoveryMock).toHaveBeenCalledWith({
      email: invite.originalEmail,
      redirectTo: buildOnboardingRedirectUrl(resolveOnboardingOrigin().origin),
    });
    expect(mockDb.dealerOnboardingInvite.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "CLAIMING" }),
      }),
    );
  });

  it("refuses a production claim copied into staging before starting account recovery",async () => {
    mockDb.dealerOnboardingInvite.findUnique.mockResolvedValue({...invite,campaign:{key:"live-dealer-billing-offers"}});
    await expect(beginDealerOnboardingClaim({token})).resolves.toMatchObject({error:"This billing invitation is currently unavailable."});
    expect(recoveryMock).not.toHaveBeenCalled();
    expect(writeCookieMock).not.toHaveBeenCalled();
  });

  it("returns the invalid-link error when the token was never stored", async () => {
    mockDb.dealerOnboardingInvite.findUnique.mockResolvedValue(null);
    await expect(beginDealerOnboardingClaim({ token })).resolves.toEqual({
      error: "This invitation link is not valid.",
    });
    expect(recoveryMock).not.toHaveBeenCalled();
    expect(writeCookieMock).not.toHaveBeenCalled();
  });

  it("resumes ordinary billing sign-in without reissuing recovery credentials for a completed claim", async () => {
    mockDb.dealerOnboardingInvite.findUnique.mockResolvedValue({ ...invite, campaign:{key:"staging-billing-offers"},status: "COMPLETED" });
    mockDb.dealerBillingOffer.count.mockResolvedValue(1);
    await expect(beginDealerOnboardingClaim({ token })).resolves.toEqual({ resumeBilling: true });
    expect(recoveryMock).not.toHaveBeenCalled();
    expect(writeCookieMock).not.toHaveBeenCalled();
  });

  it("does not store the claim when recovery belongs to a different account", async () => {
    recoveryMock.mockResolvedValue({
      actionLink: "https://project.supabase.co/auth/v1/verify?token=secret",
      authUserId: "other-auth",
    });
    await expect(beginDealerOnboardingClaim({ token })).resolves.toEqual({
      error: "Unable to continue this invitation. Try the email link again.",
    });
    expect(writeCookieMock).not.toHaveBeenCalled();
  });
});
