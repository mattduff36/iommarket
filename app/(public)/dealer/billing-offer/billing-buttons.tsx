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
  const accept = offer?.status === "INVITED";
  if (
    offer &&
    !accept &&
    !["ARRANGED", "ACTIVE", "FAILED"].includes(offer.status)
  )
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
      <input
        name="op"
        value={!offer ? "review" : accept ? "accept" : "cancel"}
        type="hidden"
      />
      <Button type="submit" disabled={busy}>
        {!offer
          ? "Review my continuation offer"
          : accept
            ? "Arrange simulated billing"
            : "Cancel future billing"}
      </Button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
