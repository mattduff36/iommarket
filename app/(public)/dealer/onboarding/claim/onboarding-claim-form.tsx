"use client";

import { ReportableError } from "@/components/monitoring/reportable-error";
import { useState, useTransition } from "react";
import { beginDealerOnboardingClaim } from "@/actions/dealer-onboarding";
import { Button } from "@/components/ui/button";

export function safeOnboardingRecoveryUrl(
  value: string,
  currentOrigin: string,
) {
  try {
    const recovery = new URL(value);
    if (
      recovery.origin !== currentOrigin ||
      recovery.pathname !== "/auth/callback" ||
      recovery.searchParams.get("type") !== "recovery" ||
      !recovery.searchParams.get("token_hash") ||
      recovery.searchParams.get("next") !== "/dealer/onboarding/accept" ||
      recovery.username ||
      recovery.password ||
      recovery.hash
    ) {
      return null;
    }
    return recovery.toString();
  } catch {
    return null;
  }
}

export function OnboardingClaimForm({ token }: { token: string }) {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  if (sent) return <p role="status">Check the account owner inbox for a verification link. Your invitation stays open.</p>;

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        startTransition(async () => {
          const result = await beginDealerOnboardingClaim({ token });
          if (result?.verificationSent) {
            setSent(true);
            return;
          }
          if (result?.resumeBilling) {
            window.location.assign("/sign-in?next=%2Fdealer%2Fbilling-offer");
            return;
          }
          if (result?.error) {
            setError(result.error);
            return;
          }
          const recoveryUrl =
            result?.data?.actionLink &&
            safeOnboardingRecoveryUrl(
              result.data.actionLink,
              window.location.origin,
            );
          if (!recoveryUrl) {
            setError("Unable to continue this invitation. Try the email link again.");
            return;
          }
          window.location.assign(recoveryUrl);
        });
      }}
    >
      <p className="text-sm text-text-secondary">
        Continue only if you were expecting this iTrader dealer invitation. The next step confirms the existing dealer account before you choose a password or accept any documents.
      </p>
      {error ? <ReportableError as="p" className="text-sm text-text-error">{error}</ReportableError> : null}
      <Button type="submit" disabled={isPending}>
        {isPending ? "Continuing…" : "Continue securely"}
      </Button>
    </form>
  );
}
