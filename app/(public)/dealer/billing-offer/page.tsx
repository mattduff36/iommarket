import Link from "@/components/navigation/link";
import { notFound, redirect } from "next/navigation";
import { ContinueToPayment } from "./continue-to-payment";
import { ActiveOfferNavigation } from "./active-offer-navigation";
import { OfferShowroom } from "./offer-showroom";
import { requireAcceptedUser } from "@/lib/policy/gate";
import { dealerBillingAvailable, isLiveDealerOnboardingEnabled, resolveOnboardingRippleLink } from "@/lib/dealers/billing/ripple-links";
import { processBillingSchedule } from "@/lib/dealers/billing/run-due";
import { currentOffer, offerView } from "@/lib/dealers/billing/repository";
import {
  billingDate, firstChargeDate,
  localBillingDay,
  priceAt,
} from "@/lib/dealers/billing/schedule";
import {
  dealerCheckoutQuote,
  formatPence,
} from "@/lib/dealers/billing/checkout";
import { formatIsleOfManDateTime as date } from "@/lib/dealers/onboarding/campaign-window";
import { continuationGrant } from "@/lib/dealers/billing/self-service";
import { BillingButtons } from "./billing-buttons";
import { rollingPackage } from "@/lib/dealers/billing/ripple-package-register";
import { starterGrantSwitchNotice } from "@/lib/dealers/billing/grant-dates";
import { DealerCardCheckout } from "./dealer-card-checkout";
export const dynamic = "force-dynamic";
const labels: Record<string, string> = {
  INVITED: "Review your offer",
  ARRANGED: "Billing arranged",
  ACTIVE: "Payments active",
  CANCELLED: "Future billing cancelled",
  WITHDRAWN: "Invitation withdrawn",
  FAILED: "Payment needs attention",
};

export default async function BillingOfferPage({
  searchParams,
}: {
  searchParams: Promise<{ checkout?: string; resume?: string; issue?: string }>;
}) {
  const user = await requireAcceptedUser("/dealer/billing-offer");
  if (user.role !== "DEALER" || !user.dealerProfile) notFound();
  const dealer = user.dealerProfile;
  if (!dealerBillingAvailable(dealer.id)) notFound();
  const live = isLiveDealerOnboardingEnabled(process.env, dealer.id);
  if (!live) await processBillingSchedule(dealer.id);
  const o = await currentOffer(dealer.id);
  const panel =
    "mx-auto my-8 w-full max-w-xl space-y-4 rounded-lg border border-border bg-surface p-6";
  if (!o && (await continuationGrant(dealer.id)))
    return (
      <main className={panel}>
        <h1 className="text-2xl font-bold">Continue your dealer membership</h1>
        <p>
          See when your free access ends and what your membership will cost.
        </p>
        <BillingButtons />
      </main>
    );
  if (!o || Boolean(o.rippleLinkCode) !== live || ["DRAFT", "ON_HOLD"].includes(o.status))
    return (
      <main className={panel}>
        <h1 className="text-2xl font-bold">No billing invitation yet</h1>
        <p>Contact iTrader to request your offer.</p>
      </main>
    );
  const view = offerView(o),
    terms = view.terms,
    now = new Date();
  const invited = o.status === "INVITED";
  if (invited && view.mode !== "signup" && (!o.fixedEnd || o.fixedEnd <= now)) {
    return <main className={panel}><h1>Your invitation remains open</h1>
      {o.rippleCheckoutStartedAt || o.rippleSignupId || o.rippleMerchantReference
        ? <p>We are checking your existing checkout. Please do not pay again.</p>
        : <><p>The original free period has ended. Review current monthly prices and confirm your chosen plan before payment. There are no backdated charges.</p>
          <a className="underline" href="/dealer/subscribe">Review current plans</a></>}
    </main>;
  }

  const quote =
    invited
      ? dealerCheckoutQuote(terms, view.mode, o.fixedEnd, now)
      : null;
  const params = await searchParams;
  const checkout = !live && params.checkout === "1";
  if (live && quote && resolveOnboardingRippleLink({dealerSlug:dealer.slug, terms, mode:view.mode, firstDue:firstChargeDate(terms, view.mode, o.fixedEnd, now)})?.code !== o.rippleLinkCode)
    return <main className={panel}>Please contact iTrader for an updated payment invitation.</main>;
  if (
    (checkout || params.resume === o.id) &&
    (o.status === "ARRANGED" || o.status === "ACTIVE")
  )
    redirect("/dealer/dashboard");
  if (live && invited && o.rippleCheckoutStartedAt) {
    return <ActiveOfferNavigation><main className={panel}>
      <h1 className="text-2xl font-bold">Confirming your billing setup</h1>
      <p>We are checking the result with Ripple. Do not pay again. You can close this page. If you stopped before paying or confirmation is delayed, contact iTrader to check your setup.</p>
      <ContinueToPayment offerId={o.id} pendingOnly />
    </main></ActiveOfferNavigation>;
  }
  const proGrant = quote && dealer.tier === "PRO" && terms.tier === "STARTER" ? await continuationGrant(dealer.id) : null;
  const switchNotice = proGrant?.grantEndsAt ? starterGrantSwitchNotice(proGrant.grantEndsAt) : undefined;
  if (quote && checkout) {
    return (
      <ActiveOfferNavigation>
        <DealerCardCheckout
          id={o.id}
          dealer={dealer.name}
          terms={terms}
          quote={quote}
          switchNotice={switchNotice}
        />
      </ActiveOfferNavigation>
    );
  }
  if (quote) {
    return (
      <ActiveOfferNavigation>
        {params.issue === "checkout" && <p className={panel} role="alert">Checkout could not be opened. Review your offer and try again. If the problem continues, contact iTrader.</p>}
        <OfferShowroom live={live} started={Boolean(o.rippleCheckoutStartedAt)}
          offerId={o.id}
          dealer={dealer}
          ownerId={user.id}
          avatar={user.avatarUrl}
          terms={terms}
          quote={quote}
          fixedEnd={o.fixedEnd}
          switchNotice={switchNotice}
          expires={o.expiresAt}
        />
      </ActiveOfferNavigation>
    );
  }
  const firstDay = o.firstDue ? localBillingDay(o.firstDue) : null;
  const regularDay =
    o.firstDue && terms.introMonths
      ? localBillingDay(billingDate(o.firstDue, terms.introMonths))
      : null;
  const activeSchedule =
    ["INVITED", "ARRANGED", "ACTIVE", "FAILED"].includes(o.status);
  const nextDay = o.nextDue ? localBillingDay(o.nextDue) : null;
  const laterPayment = nextDay && nextDay !== firstDay;
  const paymentTile =
    "min-w-0 rounded-md border border-border bg-surface-subtle p-4";
  const paymentLabel = "text-sm font-medium text-text-secondary";
  const amountStyle =
    "mt-1 text-2xl font-semibold tabular-nums text-text-primary";
  const detailStyle = "mt-1 text-sm text-text-secondary";
  return (
    <main className={panel}>
      <header className="space-y-2 border-b border-border pb-5">
        <p className="text-sm font-medium text-text-secondary">
          {dealer.name} · Dealer {terms.tier === "PRO" ? "Pro" : "Starter"}
        </p>
        <h1 className="text-3xl font-bold tracking-tight">
          {labels[o.status]}
        </h1>
      </header>
      {activeSchedule && (
        <>
          {o.fixedEnd ? (
            <p>Free access ends {date(o.fixedEnd)}.</p>
          ) : rollingPackage(terms.id) ? (
            <p>£1.00 at signup. Monthly payments start {terms.freeMonths} calendar {terms.freeMonths === 1 ? "month" : "months"} after signup.</p>
          ) : (
            terms.freeMonths > 0 && (
              <p>
                {terms.freeMonths} calendar{" "}
                {terms.freeMonths === 1 ? "month" : "months"} free from
                completed signup.
              </p>
            )
          )}
          <dl className="grid gap-3 sm:grid-cols-2">
            {firstDay && (
              <div className={paymentTile}>
                <dt className={paymentLabel}>First monthly payment</dt>
                <dd className={amountStyle}>
                  {formatPence(priceAt(terms, 0))}
                </dd>
                <dd className={detailStyle}>{firstDay}</dd>
              </div>
            )}
            {laterPayment && (
              <div className={paymentTile}>
                <dt className={paymentLabel}>Next monthly payment</dt>
                <dd className={amountStyle}>
                  {formatPence(priceAt(terms, o.paidCount))}
                </dd>
                <dd className={detailStyle}>{nextDay}</dd>
              </div>
            )}
          </dl>
          <div className="space-y-1 border-l-2 border-border pl-3">
            <h2 className="font-semibold">Monthly membership</h2>
            <p className="text-sm text-text-secondary">
              {terms.introMonths
                ? `Your first ${terms.introMonths} payments are ${formatPence(terms.introPence)} each, then ${formatPence(terms.monthlyPence)} monthly${regularDay ? " from " + regularDay : ""}.`
                : `Your membership renews at ${formatPence(terms.monthlyPence)} a month.`}
            </p>
          </div>
        </>
      )}
      {(
        !invited && (live ? (["ACTIVE","ARRANGED","FAILED"].includes(o.status) &&
          <a href="mailto:hello@itrader.im?subject=Dealer%20subscription%20cancellation%20request" className="underline">Request cancellation</a>) : <BillingButtons offer={view} />)
      )}
      {o.status === "CANCELLED" && (
        <p>Your future membership payments have been cancelled.</p>
      )}
      <Link className="block text-sm underline" href="/dealer/dashboard">
        Back to dealer dashboard
      </Link>
    </main>
  );
}
