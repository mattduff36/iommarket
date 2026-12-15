import { billingCampaignAvailable, isBillingCampaign } from "@/lib/dealers/billing/campaign";
import { offerView } from "@/lib/dealers/billing/repository";
import type { Metadata } from "next";
import Link from "@/components/navigation/link";
import { db } from "@/lib/db";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatPence } from "@/lib/dealers/billing/checkout";
import { rollingPackage } from "@/lib/dealers/billing/ripple-package-register";
import { Button } from "@/components/ui/button";
import { readOnboardingClaimCookie } from "@/lib/dealers/onboarding/claim-cookie";
import { ONBOARDING_PRO_END_LABEL, ONBOARDING_PRO_ENDS_AT } from "@/lib/dealers/onboarding/grant-plan";
import { resolveOnboardingOfferTerms } from "@/lib/dealers/onboarding/offer-terms";
import { hashOnboardingToken, onboardingTokenMatches } from "@/lib/dealers/onboarding/tokens";
import { OnboardingAcceptForm } from "./onboarding-accept-form";

export const metadata: Metadata = { title: "Accept dealer terms" };

export default async function DealerOnboardingAcceptPage() {
  const token = await readOnboardingClaimCookie();
  if (!token) {
    return (
      <OnboardingMessage
        title="Use your invitation email"
        body="Open the dealer onboarding email and press Continue securely before accepting the documents."
      />
    );
  }

  const invite = await db.dealerOnboardingInvite.findUnique({
    where: { tokenHash: hashOnboardingToken(token) },
    include: { campaign:{select:{key:true}}, dealer: { select: { name: true } } },
  });
  if (!invite || !onboardingTokenMatches(token, invite.tokenHash)) {
    return (
      <OnboardingMessage
        title="This invitation is not valid"
        body="Ask iTrader to send a new onboarding email."
      />
    );
  }
  if (!billingCampaignAvailable(invite.campaign?.key, invite.dealerId)) return <OnboardingMessage title="This invitation is unavailable" body="Contact iTrader for help with your offer." />;
  const billing = isBillingCampaign(invite.campaign?.key) ? await db.dealerBillingOffer.findUnique({where:{claimId:invite.id}}) : null;
  if (isBillingCampaign(invite.campaign?.key) && !billing) return <OnboardingMessage title="This invitation is unavailable" body="Contact iTrader for help with your offer." />;
  const offer = billing ? offerView(billing) : null;
  const rolling = offer && rollingPackage(offer.terms.id);
  const membershipPrice = billing?.fixedEnd && billing.fixedEnd <= new Date() ? "The free period has ended. Current plans will be shown before payment." : offer && (rolling
    ? `You pay ${formatPence(rolling.setupPence)} at signup. Monthly payments of ${formatPence(rolling.monthlyPence)} start ${rolling.monthsFromSignup} calendar ${rolling.monthsFromSignup === 1 ? "month" : "months"} after signup.`
    : offer.terms.introMonths
    ? `Your first ${offer.terms.introMonths} payments are ${formatPence(offer.terms.introPence)} each, then ${formatPence(offer.terms.monthlyPence)} monthly.`
    : `Membership costs ${formatPence(offer.terms.monthlyPence)} monthly.`);
  if (invite.status === "COMPLETED") {
    return (
      <div className="mx-auto max-w-xl space-y-4 px-4 py-12">
        <h1 className="text-2xl font-bold text-text-primary">Your dealer account is ready</h1>
        <p className="text-sm text-text-secondary">
          Sign in with the owner email and the password you chose.
        </p>
        <Button asChild>
          <Link href={offer ? "/sign-in?next=%2Fdealer%2Fbilling-offer" : "/sign-in"}>{offer ? "Sign in to review your offer" : "Sign in"}</Link>
        </Button>
      </div>
    );
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || user.id !== invite.targetAuthUserId) {
    return (
      <OnboardingMessage
        title="Continue from the invitation"
        body="The secure sign-in step has not finished. Open the email and press Continue securely again."
      />
    );
  }

  return (
    <div className="mx-auto max-w-xl px-4 py-12">
      <h1 className="text-2xl font-bold text-text-primary">Activate {invite.dealer.name}</h1>
      <p className="mt-3 text-sm text-text-secondary">
        {offer ? `After you activate your account, sign in to review your offer and set up billing. ${membershipPrice}` : new Date()>=ONBOARDING_PRO_ENDS_AT ? "You can activate your account and review current monthly plans. The original promotion has ended." : resolveOnboardingOfferTerms(invite.originalEmail) === "calendar-month"
          ? "Complimentary Dealer Pro starts when you accept and lasts for one calendar month. After that month, Dealer Pro requires paid checkout."
          : `Complimentary Dealer Pro starts when you accept and ends at ${ONBOARDING_PRO_END_LABEL}.`} Your existing dealer profile and listings stay on this account.
      </p>
      <div className="mt-6">
        <OnboardingAcceptForm billing={Boolean(offer)} />
      </div>
    </div>
  );
}

function OnboardingMessage({ title, body }: { title: string; body: string }) {
  return (
    <div className="mx-auto max-w-xl px-4 py-12">
      <h1 className="text-2xl font-bold text-text-primary">{title}</h1>
      <p className="mt-3 text-sm text-text-secondary">{body}</p>
    </div>
  );
}
