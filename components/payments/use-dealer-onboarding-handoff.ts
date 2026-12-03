"use client";

import { useEffect } from "react";
import { readHostedCheckoutLink } from "@/actions/hosted-payment-return";
import { acknowledgeCheckoutHandoff, parsePaymentReturnEvent, PAYMENT_RETURN_STORAGE_KEY, shouldAcknowledgeCheckoutHandoff } from "@/lib/payments/checkout-handoff";

export function useDealerOnboardingHandoff(offerId: string, waiting: boolean) {
  useEffect(() => {
    if (!waiting) return;
    let active = true;
    async function onStorage(change: StorageEvent) {
      if (change.key !== PAYMENT_RETURN_STORAGE_KEY) return;
      const event = parsePaymentReturnEvent(change.newValue);
      if (!event || event.status !== "success" || event.context !== "subscription" || event.offerId !== offerId) return;
      const link = await readHostedCheckoutLink().catch(() => null);
      if (!active || !shouldAcknowledgeCheckoutHandoff({ event, link, expectedOfferId: offerId })) return;
      acknowledgeCheckoutHandoff(event.id);
      window.location.replace("/dealer/dashboard");
    }
    window.addEventListener("storage", onStorage);
    return () => { active = false; window.removeEventListener("storage", onStorage); };
  }, [offerId, waiting]);
}
