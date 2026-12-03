"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { dealerBilling } from "@/actions/dealer-billing";
import type { BillingOffer } from "@/lib/dealers/billing/types";
export function BillingButtons({ offer }: { offer?: BillingOffer }) {
  const [busy, start] = useTransition(),
    [error, setError] = useState("");
  const router = useRouter();
  if (offer && !["ARRANGED", "ACTIVE", "FAILED"].includes(offer.status))
    return null;
  return (
    <form
      action={(data) =>
        start(async () => {
          const result = await dealerBilling(data);
          setError(result.error ?? "");
          if (!result.error) router.refresh();
        })
      }
    >
      <input name="offerId" value={offer?.id ?? ""} type="hidden" />
      <input name="op" value={offer ? "cancel" : "review"} type="hidden" />
      <Button type="submit" disabled={busy}>
        {!offer ? "Review my continuation offer" : "Cancel future billing"}
      </Button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
