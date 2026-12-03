import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const {
  mockDb,
  getUserMock,
  updateUserMock,
  loginMock,
  signOutMock,
  getSessionMock,
  commitMock,
  markMock,
  updateAuthEmailMock,
  revokeMock,
  invalidateMock,
  clearCookieMock,
  rawToken,
} = vi.hoisted(() => ({
  mockDb: {
    dealerOnboardingInvite: { findUnique: vi.fn(), updateMany: vi.fn() },
    dealerBillingOffer: { count: vi.fn() },
    $transaction: vi.fn(),
  },
  getUserMock: vi.fn(),
  updateUserMock: vi.fn(),
  loginMock: vi.fn(),
  signOutMock: vi.fn(),
  getSessionMock: vi.fn(),
  commitMock: vi.fn(),
  markMock: vi.fn(),
  updateAuthEmailMock: vi.fn(),
  revokeMock: vi.fn(),
  invalidateMock: vi.fn(),
  clearCookieMock: vi.fn(),
  rawToken: "claim-token-claim-token-claim-token-xyz",
}));

vi.mock("@/lib/dealers/billing/campaign", async original => ({
  ...await original<object>(), billingCampaignAvailable: () => true,
}));
vi.mock("@/lib/db", () => ({ db: mockDb }));
vi.mock("@/lib/dealers/onboarding/claim-cookie", () => ({
  readOnboardingClaimCookie: vi.fn(async () => rawToken),
  writeOnboardingClaimCookie: vi.fn(),
  clearOnboardingClaimCookie: clearCookieMock,
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    auth: {
      getUser: getUserMock,
      updateUser: updateUserMock,
      getSession: getSessionMock,
      signOut: signOutMock,
      signInWithPassword: loginMock,
    },
  }),
}));
vi.mock("@/lib/dealers/onboarding/activate", () => ({
  commitOnboardingClaim: commitMock,
  markOnboardingCompleted: markMock,
  OnboardingClaimError: class OnboardingClaimError extends Error {},
}));
vi.mock("@/lib/dealers/onboarding/auth-admin", () => ({
  findAuthUserByEmail: vi.fn(async () => null),
  updateAuthUserEmail: updateAuthEmailMock,
  revokeAuthUserSessions: revokeMock,
  invalidateDealerAuthSessions: invalidateMock,
  generateDealerRecoveryLink: vi.fn(),
}));
vi.mock("@/lib/monitoring", () => ({ captureException: vi.fn() }));

import { hashOnboardingToken } from "@/lib/dealers/onboarding/tokens";
import { completeDealerOnboardingClaim } from "@/actions/dealer-onboarding";

const token = rawToken;
const invite = {
  id: "invite-1",
  tokenHash: hashOnboardingToken(token),
  status: "CLAIMING",
  targetAuthUserId: "auth-1",
  userId: "user-1",
  dealerId: "dealer-1",
  recipientEmailNorm: "owner@dealer.im",
};

describe("completeDealerOnboardingClaim", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDb.dealerOnboardingInvite.findUnique.mockResolvedValue(invite);
    mockDb.dealerOnboardingInvite.updateMany.mockResolvedValue({ count: 1 });
    getUserMock.mockResolvedValue({ data: { user: { id: "auth-1" } } });
    updateUserMock.mockResolvedValue({ error: null });
    commitMock.mockResolvedValue({ kind: "finalizing" });
    updateAuthEmailMock.mockResolvedValue({ id: "auth-1", email: "owner@dealer.im" });
    markMock.mockResolvedValue({ already: false });
    getSessionMock.mockResolvedValue({ data: { session: { access_token: "access-token" } } });
    signOutMock.mockResolvedValue({ error: null });
    revokeMock.mockResolvedValue(undefined);
    invalidateMock.mockResolvedValue(undefined);
    mockDb.$transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({}));
  });

  it.each([true, false])("routes the activated billing dealer according to fresh sign-in success (%s)", async (success) => {
    mockDb.dealerOnboardingInvite.findUnique.mockResolvedValue({
      ...invite, campaign: { key: "live-dealer-billing-offers" },
    });
    mockDb.dealerBillingOffer.count.mockResolvedValue(1);
    loginMock.mockResolvedValue({ error: success ? null : new Error("Unavailable"), data: {
      session: success ? { user: { id: invite.targetAuthUserId }, access_token: "fresh" } : null,
    } });
    await expect(completeDealerOnboardingClaim({
      password: "new-password", confirmPassword: "new-password", ageAttested: true,
      accountPoliciesAccepted: true, dealerPoliciesAccepted: true,
    })).rejects.toThrow(success ? "redirect:/dealer/billing-offer" : "redirect:/sign-in?next=%2Fdealer%2Fbilling-offer");
    expect(loginMock).toHaveBeenCalledWith({email: invite.recipientEmailNorm, password: "new-password"});
    expect(markMock.mock.invocationCallOrder[0]).toBeLessThan(loginMock.mock.invocationCallOrder[0]);
  });

  it("requires all three explicit checks", async () => {
    const result = await completeDealerOnboardingClaim({
      password: "new-password",
      confirmPassword: "new-password",
      ageAttested: true,
      accountPoliciesAccepted: true,
      dealerPoliciesAccepted: false,
    });
    expect(result.error).toBeTruthy();
    expect(commitMock).not.toHaveBeenCalled();
  });

  it("rejects a recovered session for a different account", async () => {
    getUserMock.mockResolvedValue({ data: { user: { id: "other-auth" } } });
    const result = await completeDealerOnboardingClaim({
      password: "new-password",
      confirmPassword: "new-password",
      ageAttested: true,
      accountPoliciesAccepted: true,
      dealerPoliciesAccepted: true,
    });
    expect(result).toMatchObject({ error: "This secure link does not match the invitation." });
    expect(updateUserMock).not.toHaveBeenCalled();
  });

  it("keeps finalization open when the old session cannot be revoked", async () => {
    revokeMock.mockRejectedValue(new Error("Unable to finish signing out the old session."));
    const result = await completeDealerOnboardingClaim({
      password: "new-password",
      confirmPassword: "new-password",
      ageAttested: true,
      accountPoliciesAccepted: true,
      dealerPoliciesAccepted: true,
    });
    expect(result).toMatchObject({
      error: "We couldn't confirm that this dealer account was activated. Check the invitation before submitting again.", code: "unknown", retryable: false,
    });
    expect(markMock).not.toHaveBeenCalled();
  });

  it("does not finish when the browser session is still signed in", async () => {
    signOutMock.mockResolvedValue({ error: new Error("sign-out failed") });
    const result = await completeDealerOnboardingClaim({
      password: "new-password",
      confirmPassword: "new-password",
      ageAttested: true,
      accountPoliciesAccepted: true,
      dealerPoliciesAccepted: true,
    });
    expect(result).toMatchObject({
      error: "We couldn't confirm that this dealer account was activated. Check the invitation before submitting again.", code: "unknown", retryable: false,
    });
    expect(markMock).not.toHaveBeenCalled();
  });

  it("finishes email transfer without clearing the short-lived completion context", async () => {
    const result = await completeDealerOnboardingClaim({
      password: "new-password",
      confirmPassword: "new-password",
      ageAttested: true,
      accountPoliciesAccepted: true,
      dealerPoliciesAccepted: true,
    });
    expect(result).toMatchObject({ data: { completed: true } });
    expect(updateAuthEmailMock).toHaveBeenCalledWith({
      authUserId: "auth-1",
      email: "owner@dealer.im",
    });
    expect(revokeMock).toHaveBeenCalledWith("access-token");
    expect(signOutMock).toHaveBeenCalledWith({ scope: "global" });
    expect(clearCookieMock).not.toHaveBeenCalled();
  });

  it("rechecks the grant after a concurrent active admin grant wins the unique index", async () => {
    mockDb.$transaction.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError(
      "Unique constraint failed on the fields: (dealerId)",
      { code: "P2002", clientVersion: "test", meta: { modelName: "Subscription", target: ["dealerId"] } },
    ));

    const result = await completeDealerOnboardingClaim({
      password: "new-password",
      confirmPassword: "new-password",
      ageAttested: true,
      accountPoliciesAccepted: true,
      dealerPoliciesAccepted: true,
    });

    expect(result).toMatchObject({ data: { completed: true } });
    expect(mockDb.$transaction).toHaveBeenCalledTimes(3);
    expect(commitMock).toHaveBeenCalledTimes(1);
  });

  it("does not retry unrelated unique conflicts", async () => {
    mockDb.$transaction.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError(
      "Unique constraint failed on the fields: (email)",
      { code: "P2002", clientVersion: "test", meta: { modelName: "User", target: ["email"] } },
    ));

    const result = await completeDealerOnboardingClaim({
      password: "new-password",
      confirmPassword: "new-password",
      ageAttested: true,
      accountPoliciesAccepted: true,
      dealerPoliciesAccepted: true,
    });

    expect(result).toMatchObject({ error: "We couldn't confirm that this dealer account was activated. Check the invitation before submitting again.", code: "unknown", retryable: false });
    expect(mockDb.$transaction).toHaveBeenCalledTimes(1);
    expect(commitMock).not.toHaveBeenCalled();
  });
});
