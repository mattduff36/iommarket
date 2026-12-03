"use client";

import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";

const checkoutUrl = "/dealer/billing-offer?checkout=1";

export function ContinueToPayment({ offerId }: { offerId: string }) {
  const [waiting, setWaiting] = useState(false);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    setWaiting(new URL(window.location.href).searchParams.get("resume") === offerId);
  }, [offerId]);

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

  return (
    <>
      <Button asChild variant="trust" className="w-full">
        <a href={checkoutUrl} target="_blank" rel="noopener noreferrer" onClick={rememberCheckout}
          aria-description="Opens in a new tab" title="Opens in a new tab">
          Continue to payment <ExternalLink aria-hidden="true" className="size-4" />
        </a>
      </Button>
      {waiting && <div className="space-y-2 text-sm text-text-secondary">
        <p role="status">Complete payment setup in the checkout tab. If you closed it, you can reopen it using Continue to payment.</p>
        <a href={checkoutUrl} className="underline">Open payment in this tab</a>
      </div>}
      {offline && <p role="status" className="text-sm text-text-secondary">We couldn’t check your billing status. Reconnect and refresh this page before trying again.</p>}
    </>
  );
}
