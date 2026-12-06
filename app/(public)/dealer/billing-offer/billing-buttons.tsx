"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { dealerBilling } from "@/actions/dealer-billing";
import type { BillingOffer } from "@/lib/dealers/billing/types";
export function BillingButtons({ offer }: { offer?: BillingOffer }) {
  const [busy, start] = useTransition(),
    [error, setError] = useState("");
  const [needsStatusCheck, setNeedsStatusCheck] = useState(false);
  const router = useRouter();
  if (offer && !["ARRANGED", "ACTIVE", "FAILED"].includes(offer.status))
    return null;
  return (
    <form
      action={(data) =>
        start(async () => {
          if (needsStatusCheck) return;
          try {
            const result = await dealerBilling(data);
            setError(result.error ?? "");
            if (!result.error) router.refresh();
          } catch (cause) {
            // A lost response leaves the billing outcome unknown.
            if (!(cause instanceof TypeError) || !/failed to fetch|load failed|network ?error|network request failed/i.test(cause.message)) {
              throw cause;
            }
            setNeedsStatusCheck(true);
            setError("We could not confirm the result. Check your billing status before trying again.");
          }
        })
      }
    >
      <input name="offerId" value={offer?.id ?? ""} type="hidden" />
      <input name="op" value={offer ? "cancel" : "review"} type="hidden" />
      <Button type="submit" disabled={busy || needsStatusCheck}>
        {!offer ? "Review my continuation offer" : "Cancel future billing"}
      </Button>
      {error && <p role="alert">{error} {needsStatusCheck &&
        <a href="/dealer/billing-offer" className="underline">Check billing status</a>}
      </p>}
    </form>
  );
}
