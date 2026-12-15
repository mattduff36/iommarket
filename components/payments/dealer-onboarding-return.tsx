"use client";

import { useEffect, useState } from "react";
import Link from "@/components/navigation/link";
import { Button } from "@/components/ui/button";
import { readHostedCheckoutLink } from "@/actions/hosted-payment-return";
import { createPaymentReturnEvent, type HostedCheckoutLink, type PaymentReturnEvent } from "@/lib/payments/checkout-handoff";
import { useCheckoutWindowHandoff } from "./checkout-window-handoff";

export function DealerOnboardingReturn({ offerId, outcome, paymentJobRef }: {
  offerId: string;
  paymentJobRef?: string;
  outcome: "success" | "failed" | "cancelled";
}) {
  const [attempt, retry] = useState(0);
  const [status, setStatus] = useState<HostedCheckoutLink["status"]>("waiting");
  const [event, setEvent] = useState<PaymentReturnEvent | null>(null);
  const manualReturn = useCheckoutWindowHandoff(event);
  useEffect(() => {
    let active = true;
    let checks = 0;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      const link = await readHostedCheckoutLink(paymentJobRef).catch(() => ({ status: "waiting" } as HostedCheckoutLink));
      if (!active) return;
      if (link.status === "confirmed") {
        if (link.context !== "subscription" || link.offerId !== offerId) {
          setStatus("review");
          return;
        }
        setStatus("confirmed");
        setEvent(createPaymentReturnEvent({ status: "success", context: "subscription", offerId }));
        return;
      }
      setStatus(link.status);
      if (link.status === "waiting" && ++checks < 12) timer = setTimeout(check, 3000);
    }
    void check();
    return () => { active = false; clearTimeout(timer); };
  }, [attempt, offerId, paymentJobRef]);

  const confirmed = status === "confirmed";
  return <section className="mx-auto max-w-xl space-y-5 px-4 py-16">
    <h1 className="text-2xl font-semibold">{confirmed ? "Your dealer billing is set up" : "Dealer billing confirmation"}</h1>
    <p role="status">{confirmed
      ? manualReturn ? "Your signup is confirmed. You can open your dashboard below." : "Your signup is confirmed. You can return to your dealer dashboard."
      : status === "sign-in" ? "Sign in to your dealer account to check your billing setup."
      : status === "review" ? "Please check your offer in your dealer account or contact us for help."
      : outcome === "success" ? "We’re waiting for Ripple to confirm your signup. Do not pay again. Contact iTrader if confirmation is delayed."
      : "You’ve returned from checkout. We’re checking whether Ripple completed your signup."}</p>
    <div className="flex flex-wrap gap-3">
      {confirmed ? <Button asChild><Link href="/dealer/dashboard">Open dealer dashboard</Link></Button>
        : status === "sign-in" ? <Button asChild><Link href="/sign-in?next=%2Fdealer%2Fbilling-offer">Sign in</Link></Button>
        : <><Button variant="ghost" onClick={() => retry(value => value + 1)}>Check status again</Button>
          <Button asChild><Link href="/dealer/billing-offer">Return to your offer</Link></Button></>}
    </div>
  </section>;
}
