import { notFound } from "next/navigation";
import { requireAcceptedUser } from "@/lib/policy/gate";
import { isStagingOnlyFeatureEnabled } from "@/lib/deployment/environment";
import { processBillingSchedule } from "@/lib/dealers/billing/run-due";
import { currentOffer, offerView } from "@/lib/dealers/billing/repository";
import {
  firstChargeDate,
  priceAt,
  billingDate,
} from "@/lib/dealers/billing/schedule";
import { formatIsleOfManDateTime as date } from "@/lib/dealers/onboarding/campaign-window";
import { continuationGrant } from "@/lib/dealers/billing/self-service";
import { BillingButtons } from "./billing-buttons";
export const dynamic = "force-dynamic";
const money = (p: number) => "£" + (p / 100).toFixed(2);
const labels: Record<string, string> = {
  INVITED: "Review your offer",
  ARRANGED: "Billing arranged",
  ACTIVE: "Payments active",
  CANCELLED: "Future billing cancelled",
  WITHDRAWN: "Invitation withdrawn",
  FAILED: "Payment needs attention",
};
export default async function BillingOfferPage() {
  if (!isStagingOnlyFeatureEnabled()) notFound();
  const user = await requireAcceptedUser("/dealer/billing-offer");
  if (user.role !== "DEALER" || !user.dealerProfile) notFound();
  await processBillingSchedule(user.dealerProfile.id);
  const o = await currentOffer(user.dealerProfile.id);
  if (!o && (await continuationGrant(user.dealerProfile.id)))
    return (
      <main className="mx-auto max-w-xl space-y-4 p-6">
        <h1>Continue your dealer membership</h1>
        <p>Review your personal schedule before arranging simulated billing.</p>
        <BillingButtons />
      </main>
    );
  if (!o || ["DRAFT","ON_HOLD"].includes(o.status))
    return (
      <main className="mx-auto max-w-xl p-6">
        <h1>No billing invitation yet</h1>
        <p>Contact iTrader to request your offer.</p>
      </main>
    );
  const view = offerView(o),
    t = view.terms,
    now = new Date();
  const expired = o.status === "INVITED" && o.expiresAt <= now;
  const first =
    o.firstDue ??
    (!expired && o.status === "INVITED"
      ? firstChargeDate(t, view.mode, o.fixedEnd, now)
      : null);
  return (
    <main className="mx-auto max-w-xl space-y-4 p-6">
      <h1 className="text-2xl font-bold">
        {user.dealerProfile.name} · Dealer{" "}
        {t.tier === "PRO" ? "Pro" : "Starter"}
      </h1>
      <h2 className="text-xl">
        {expired ? "Invitation expired" : labels[o.status]}
      </h2>
      <p>Staging simulation. No card details or real payments are taken.</p>
      {o.fixedEnd ? (
        <p>Free access ends {date(o.fixedEnd)}.</p>
      ) : t.freeMonths > 0 ? (
        <p>
          {t.freeMonths} calendar {t.freeMonths === 1 ? "month" : "months"} free
          from completed billing setup.
        </p>
      ) : null}
      <p>
        {t.introMonths > 0
          ? `Your first ${t.introMonths} monthly payments are ${money(t.introPence)} each, then ${money(t.monthlyPence)} monthly.`
          : `${money(t.monthlyPence)} monthly.`}
      </p>
      {first && (
        <p>
          First simulated collection: {date(first)} · {money(priceAt(t, 0))}.
        </p>
      )}
      {first && t.introMonths > 0 && (
        <p>
          Full monthly price starts {date(billingDate(first, t.introMonths))}.
        </p>
      )}
      {o.nextDue && (
        <p>
          Next collection: {date(o.nextDue)} · {money(priceAt(t, o.paidCount))}.
        </p>
      )}
      {o.status === "INVITED" && !expired && (
        <p>
          Accept by {date(o.expiresAt)}. You can cancel future collections from
          this page.
        </p>
      )}
      {expired ? (
        <p>Ask iTrader to send an updated invitation.</p>
      ) : (
        <BillingButtons offer={view} />
      )}
    </main>
  );
}
