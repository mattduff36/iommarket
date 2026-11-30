"use client";

import { isOnboardingSessionStale } from "@/lib/dealers/onboarding/session-cutoff";
import { useState } from "react";
import Link from "@/components/navigation/link";
import { useSearchParams } from "next/navigation";
import { useNavigationRouter as useRouter } from "@/components/navigation/navigation-pending";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormErrorSummary } from "@/components/ui/form-error-summary";
import {
  firstFieldError,
  firstZodMessage,
  publicAuthErrorMessage,
  uniqueErrorMessages,
  type FieldErrors,
} from "@/lib/forms/action-error";
import { emailField } from "@/lib/validations/email";
import { getSafeNextPath } from "@/lib/auth/return-path";
import { signInDiagnostics, type ClientDiagnostics } from "@/lib/monitoring/client-diagnostics";

function getDealerTierIntent(value: unknown): "STARTER" | "PRO" | null {
  if (value === "STARTER" || value === "PRO") return value;
  return null;
}

export function SignInForm({ adminOnly = false }: { adminOnly?: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const next = getSafeNextPath(searchParams.get("next"));
  const signUpHref = next
    ? `/sign-up?next=${encodeURIComponent(next)}`
    : "/sign-up";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<ClientDiagnostics>();
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setDiagnostics(undefined);
    const nextErrors: FieldErrors = {};
    const parsedEmail = emailField.safeParse(email);
    if (!parsedEmail.success) {
      const message = firstZodMessage(parsedEmail.error);
      if (message) nextErrors.email = [message];
    }
    if (!password) {
      nextErrors.password = ["Enter your password."];
    }
    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      return;
    }

    setFieldErrors({});
    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data, error: err } = await supabase.auth.signInWithPassword({
        email: parsedEmail.success ? parsedEmail.data : email,
        password,
      });
      if (err) {
        setDiagnostics(signInDiagnostics(err));
        setError(
          publicAuthErrorMessage(
            err.message,
            "We could not sign you in. Check your email and password and try again.",
            { discloseExistingAccount: false },
          ),
        );
        return;
      }

      if (next === "/dealer/billing-offer" && !adminOnly) {
        // The recovery session was invalidated during activation. When a fresh
        // password login shares its JWT issue second, wait for a newer token.
        let session: typeof data.session | null = data.session;
        for(let attempt=0;session && isOnboardingSessionStale(data.user?.app_metadata,session.access_token) && attempt<3;attempt++){
          await new Promise(resolve=>setTimeout(resolve,1100));
          session=(await supabase.auth.refreshSession()).data.session;
        }
        if(!session || isOnboardingSessionStale(data.user?.app_metadata,session.access_token)){
          setError("Your account was just activated. Please sign in again.");
          return;
        }
        window.location.assign(next);
        return;
      }
      if (next && !adminOnly) {
        router.push(next);
        router.refresh();
        return;
      }

      try {
        const res = await fetch("/api/me", { credentials: "same-origin" });
        if (res.ok) {
          const me = await res.json();
          if (me.role === "ADMIN") {
            router.push(next ?? "/admin");
            router.refresh();
            return;
          }
          if (adminOnly && me.stagingAccessAllowed === true) {
            router.push("/account");
            router.refresh();
            return;
          }
        }
      } catch {
        // fall through to default destination
      }

      if (adminOnly) {
        await supabase.auth.signOut();
        setError("This staging site is restricted to active development administrators and approved test accounts.");
        return;
      }

      const dealerTierIntent = getDealerTierIntent(
        data.user?.user_metadata?.dealer_tier_intent,
      );
      if (dealerTierIntent) {
        router.push(`/dealer/subscribe?tier=${dealerTierIntent}`);
        router.refresh();
        return;
      }

      router.push("/account");
      router.refresh();
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="mx-auto w-full max-w-sm space-y-4">
      <FormErrorSummary messages={uniqueErrorMessages(fieldErrors, error)} diagnostics={diagnostics} />
      <Input
        label="Email"
        type="email"
        autoComplete="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        required
        error={firstFieldError(fieldErrors, "email")}
      />
      <Input
        label="Password"
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        required
        error={firstFieldError(fieldErrors, "password")}
      />
      <div className="flex flex-col gap-3">
        <Button type="submit" className="w-full" disabled={loading}>
          {loading ? "Signing in…" : "Sign in"}
        </Button>
        <Link
          href={`/forgot-password${next ? `?next=${encodeURIComponent(next)}` : ""}`}
          className="text-sm text-text-secondary hover:text-text-brand text-center"
        >
          Forgot password?
        </Link>
        {!adminOnly && <p className="text-center text-sm text-text-secondary">
          Need an account to save favourites, searches, or review dealers?{" "}
          <Link href={signUpHref} className="text-text-brand hover:underline">
            Create one
          </Link>
        </p>}
      </div>
    </form>
  );
}
