"use client";

import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import { useDealerOnboardingHandoff } from "@/components/payments/use-dealer-onboarding-handoff";
import { Button } from "@/components/ui/button";

const checkoutUrl = "/dealer/billing-offer?checkout=1";

export function ContinueToPayment({ offerId, live = false, started = false, confirmation, pendingOnly = false }: { offerId: string; live?: boolean; started?: boolean; confirmation?: string; pendingOnly?: boolean }) {
  const [waiting, setWaiting] = useState(pendingOnly || started);
  const [offline, setOffline] = useState(false);
  useDealerOnboardingHandoff(offerId, waiting);

  useEffect(() => {
    setWaiting(pendingOnly || started || new URL(window.location.href).searchParams.get("resume") === offerId);
  }, [offerId, pendingOnly, started]);

  useEffect(() => {
    let active = true;
    let checking = false;
    async function reconcile() {
      if (checking || document.visibilityState === "hidden") return;
      checking = true;
      try {
        const { readDealerCheckoutStatus } = await import("@/actions/dealer-billing");
        const state = await readDealerCheckoutStatus(offerId);
        if (!active) return;
        setOffline(false);
        if (state === "sign-in") window.location.replace("/sign-in?next=%2Fdealer%2Fbilling-offer");
        if (state === "complete") window.location.replace("/dealer/dashboard");
        if (state === "changed") window.location.replace("/dealer/billing-offer");
      } catch {
        if (active) setOffline(true);
      } finally {
        checking = false;
      }
    }
    // As with hosted checkout, only the dealer's saved server state confirms payment.
    // Focus and pageshow also cover closed tabs, restored tabs and the browser back cache.
    window.addEventListener("focus", reconcile);
    window.addEventListener("online", reconcile);
    window.addEventListener("pageshow", reconcile);
    document.addEventListener("visibilitychange", reconcile);
    const timer = waiting ? window.setInterval(reconcile, 5000) : undefined;
    const stopPolling = waiting ? window.setTimeout(() => window.clearInterval(timer), 30 * 60_000) : undefined;
    if (waiting) void reconcile();
    return () => {
      active = false;
      window.clearInterval(timer);
      window.clearTimeout(stopPolling);
      window.removeEventListener("focus", reconcile);
      window.removeEventListener("online", reconcile);
      window.removeEventListener("pageshow", reconcile);
      document.removeEventListener("visibilitychange", reconcile);
    };
  }, [waiting, offerId]);

  function rememberCheckout() {
    const url = new URL(window.location.href);
    url.searchParams.set("resume", offerId);
    window.history.replaceState(window.history.state, "", url);
    setWaiting(true);
  }

  if (pendingOnly) return <p role="status">{offline ? "Reconnect and refresh to check your billing status." : "Checking for confirmation…"}</p>;

  return (
    <>
      {live ? <form method="post" action="/dealer/billing-offer/checkout" target="_blank" rel="noopener" onSubmit={rememberCheckout}>
        <input type="hidden" name="offerId" value={offerId} />
        <input type="hidden" name="confirmation" value={confirmation} />
        <Button variant="trust" className="w-full" type="submit">{waiting ? "Reopen payment window" : "Continue to payment"} <ExternalLink className="size-4" aria-label="Opens in a new tab" /></Button>
      </form> : <Button asChild variant="trust" className="w-full">
        <a href={checkoutUrl} target="_blank" rel="noopener noreferrer" onClick={rememberCheckout}
          aria-description="Opens in a new tab" title="Opens in a new tab">
          Continue to payment <ExternalLink aria-hidden="true" className="size-4" />
        </a>
      </Button>}
      {waiting && <div className="space-y-2 text-sm text-text-secondary">
        <p role="status">Complete payment setup in the checkout tab. {live ? "If you closed it before completing the card check, reopen it above. If Ripple confirmed your card check, wait here for your dashboard." : "If you closed it, you can reopen it using Continue to payment."}</p>
        {!live && <a href={checkoutUrl} className="underline">Open payment in this tab</a>}
      </div>}
      {offline && <p role="status" className="text-sm text-text-secondary">We couldn’t check your billing status. Reconnect and refresh this page before trying again.</p>}
    </>
  );
}
