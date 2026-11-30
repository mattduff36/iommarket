import { isStagingOnlyFeatureEnabled } from "@/lib/deployment/environment";
import { STAGING_ORIGIN } from "@/lib/deployment/staging-origin";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  assertRecoveryRedirectTarget,
  assertSupabaseActionLink,
  buildOnboardingRecoveryVerificationUrl,
} from "@/lib/dealers/onboarding/recovery-link";
import { ONBOARDING_SESSION_INVALID_BEFORE } from "@/lib/dealers/onboarding/session-cutoff";

const MAX_AUTH_PAGES = 20;
const AUTH_PAGE_SIZE = 200;

export interface AuthUserMatch {
  id: string;
  email: string | null;
  appMetadata: Record<string, unknown>;
}

export async function findAuthUserByEmail(
  email: string,
): Promise<AuthUserMatch | null> {
  const admin = createSupabaseAdminClient();
  const needle = email.trim().toLowerCase();
  for (let page = 1; page <= MAX_AUTH_PAGES; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({
      page,
      perPage: AUTH_PAGE_SIZE,
    });
    if (error) {
      throw new Error("Unable to confirm that email is available.");
    }
    const users = data.users ?? [];
    const match = users.find(
      (user) => (user.email ?? "").trim().toLowerCase() === needle,
    );
    if (match) {
      return {
        id: match.id,
        email: match.email ?? null,
        appMetadata: match.app_metadata ?? {},
      };
    }
    if (users.length < AUTH_PAGE_SIZE) return null;
  }
  throw new Error("Unable to confirm that email is available.");
}

export async function generateDealerRecoveryLink(input: {
  email: string;
  redirectTo: string;
}) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!supabaseUrl) throw new Error("Authentication is not configured.");
  const admin = createSupabaseAdminClient();
  // The isolated preview auth project registers the hosted staging callback.
  // A local simulator consumes the verified OTP on its configured loopback origin.
  const callback = new URL(input.redirectTo);
  const localSimulation = process.env.NODE_ENV === "development" && isStagingOnlyFeatureEnabled()
    && (callback.hostname === "localhost" || callback.hostname === "127.0.0.1")
    && callback.origin === process.env.NEXT_PUBLIC_APP_URL && callback.pathname === "/auth/callback";
  const providerRedirect = localSimulation
    ? new URL(callback.pathname + callback.search, STAGING_ORIGIN).href : input.redirectTo;
  const { data, error } = await admin.auth.admin.generateLink({
    type: "recovery",
    email: input.email,
    options: { redirectTo: providerRedirect },
  });
  if (
    error ||
    !data.properties?.action_link ||
    !data.properties.hashed_token ||
    data.properties.verification_type !== "recovery" ||
    !data.user?.id
  ) {
    throw new Error("Unable to start secure account claim.");
  }
  const actionLink = assertSupabaseActionLink(
    data.properties.action_link,
    supabaseUrl,
  );
  assertRecoveryRedirectTarget(actionLink, providerRedirect);
  return {
    actionLink: buildOnboardingRecoveryVerificationUrl(
      input.redirectTo,
      data.properties.hashed_token,
    ),
    authUserId: data.user.id,
  };
}

export async function updateAuthUserEmail(input: {
  authUserId: string;
  email: string;
}) {
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.auth.admin.updateUserById(
    input.authUserId,
    {
      email: input.email,
      email_confirm: true,
    },
  );
  if (error || !data.user) {
    throw new Error(error?.message ?? "Unable to update the account email.");
  }
  return { id: data.user.id, email: data.user.email ?? "" };
}

export async function revokeAuthUserSessions(accessToken: string) {
  const admin = createSupabaseAdminClient();
  const { error } = await admin.auth.admin.signOut(accessToken, "global");
  if (error) throw new Error("Unable to finish signing out the old session.");
}

export async function invalidateDealerAuthSessions(authUserId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(authUserId)) {
    throw new Error("Unable to revoke the dealer session.");
  }
  const admin = createSupabaseAdminClient();
  const existing = await admin.auth.admin.getUserById(authUserId);
  if (existing.error || !existing.data.user) {
    throw new Error("Unable to revoke the dealer session.");
  }
  const invalidBefore = Math.floor(Date.now() / 1000);
  const { error } = await admin.auth.admin.updateUserById(authUserId, {
    app_metadata: {
      ...(existing.data.user.app_metadata ?? {}),
      [ONBOARDING_SESSION_INVALID_BEFORE]: invalidBefore,
    },
  });
  if (error) throw new Error("Unable to revoke the dealer session.");
}
