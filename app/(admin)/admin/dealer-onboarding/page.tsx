export const dynamic = "force-dynamic";

import { Badge } from "@/components/ui/badge";
import {
  isProductionDealerBillingTarget,
  isLiveDealerOnboardingEnabled,
} from "@/lib/dealers/billing/ripple-links";
import {
  liveBillingCampaign,
  stagingBillingCampaign,
} from "@/lib/dealers/billing/campaign";
import { DealerMemberships } from "@/components/admin/dealer-memberships";
import { loadNoticeReport } from "@/lib/dealers/billing/notice-report";
import { DealerBillingManager } from "@/components/admin/dealer-billing-manager";
import { processBillingSchedule } from "@/lib/dealers/billing/run-due";
import { loadDealers, loadSettings } from "@/lib/dealers/billing/repository";
import { isStagingOnlyFeatureEnabled } from "@/lib/deployment/environment";
import type { Metadata } from "next";
import { requireRole } from "@/lib/auth";
import { excludePreviewPackDealersWhere } from "@/lib/preview-packs/frontend-visibility";
import { db } from "@/lib/db";
import {
  formatIsleOfManDateTime,
  LAUNCH_PROMOTION_KEY,
} from "@/lib/dealers/onboarding/campaign-window";
import { onboardingEligibleDealerWhere } from "@/lib/dealers/onboarding/eligible-dealers";
import { resolveOnboardingOfferTerms } from "@/lib/dealers/onboarding/offer-terms";
import {
  ONBOARDING_PRO_END_LABEL,
  planPromotionGrant,
} from "@/lib/dealers/onboarding/grant-plan";
import {
  canResendOnboardingInvite,
  canRevokeOnboardingInvite,
  displayOnboardingStatus,
} from "@/lib/dealers/onboarding/statuses";
import { AdminPageHeader } from "@/components/admin/admin-page-header";
import { InvitationProgressPanel, loadDealerProgress } from "./invitation-progress-panel";
import { OnboardingManager } from "./onboarding-manager";

export const metadata: Metadata = { title: "Dealer onboarding | Admin" };

const STATUS_LABELS = {
  SEND_FAILED: "Send failed",
  SENT: "Sent",
  CLAIMING: "Claiming",
  FINALIZING_AUTH: "Finalising",
  COMPLETED: "Completed",
  REVOKED: "Revoked",
  EXPIRED: "Awaiting dealer email verification",
} as const;

interface Props {
  searchParams: Promise<{ dealer?: string }>;
}

export default async function AdminDealerOnboardingPage({
  searchParams,
}: Props) {
  await requireRole("ADMIN");
  const stagingBilling = isStagingOnlyFeatureEnabled();
  if (stagingBilling) await processBillingSchedule();
  const liveBilling = isLiveDealerOnboardingEnabled();
  const productionBilling = isProductionDealerBillingTarget();
  const billing = stagingBilling || productionBilling
    ? await Promise.all([loadDealers(), loadSettings(productionBilling)])
    : null;
  const params = await searchParams;
  const now = new Date();
  const [enabledPacks, invites, campaign] = await Promise.all([
    db.dealerPreviewPack.findMany({
      where: { enabled: true },
      select: { dealerKey: true },
    }),
    db.dealerOnboardingInvite.findMany({
      where: {
        dealer: excludePreviewPackDealersWhere(),
        campaign: {
          key: { notIn: [liveBillingCampaign, stagingBillingCampaign] },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: { dealer: { select: { name: true } } },
    }),
    db.dealerPromotionCampaign.findUnique({
      where: { key: LAUNCH_PROMOTION_KEY },
      select: { id: true },
    }),
  ]);
  const dealers = await db.dealerProfile.findMany({
    where: onboardingEligibleDealerWhere(
      enabledPacks.map((pack) => pack.dealerKey),
      now,
      process.env.VERCEL_ENV,
    ),
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      tier: true,
      user: { select: { email: true } },
      subscriptions: {
        select: {
          id: true,
          source: true,
          status: true,
          grantStartsAt: true,
          grantEndsAt: true,
          revokedAt: true,
          currentPeriodEnd: true,
          promotionCampaignId: true,
        },
      },
    },
  });
  const dealerOptions = dealers.map((dealer) => {
    const grant = planPromotionGrant({
      subscriptions: dealer.subscriptions,
      now,
      campaignId: campaign?.id ?? null,
      preparedEmail: dealer.user.email,
    });
    const activeGrant = dealer.subscriptions.find(
      (subscription) =>
        subscription.source === "ADMIN_GRANT" &&
        subscription.status === "ACTIVE" &&
        !subscription.revokedAt &&
        subscription.grantEndsAt &&
        subscription.grantEndsAt > now,
    );
    return {
      id: dealer.id,
      name: dealer.name,
      currentEmail: dealer.user.email,
      tier: dealer.tier,
      accessLabel: activeGrant?.grantEndsAt
        ? `Free grant until ${formatIsleOfManDateTime(activeGrant.grantEndsAt)}`
        : "No active complimentary grant",
      resultingEndLabel:
        "blocked" in grant
          ? grant.blocked === "paid-subscription"
            ? "Blocked by a paid subscription"
            : grant.blocked === "promotion-ended"
              ? "Complimentary Pro has ended"
              : "Blocked by conflicting complimentary access"
          : grant.kind === "preserve"
            ? formatIsleOfManDateTime(grant.endsAt)
            : resolveOnboardingOfferTerms(dealer.user.email) ===
                "calendar-month"
              ? "One calendar month from acceptance, then paid Dealer Pro checkout"
              : ONBOARDING_PRO_END_LABEL,
    };
  });

  const accountInvitations = (
    <OnboardingManager
      selectedDealerId={
        params.dealer &&
        dealerOptions.some((dealer) => dealer.id === params.dealer)
          ? params.dealer
          : null
      }
      dealers={dealerOptions}
      invites={invites.map((invite) => {
        const status = displayOnboardingStatus(
          invite.status,
          invite.expiresAt,
          now,
        );
        return {
          id: invite.id,
          dealerId: invite.dealerId,
          dealerName: invite.dealer.name,
          recipientEmail: invite.recipientEmailNorm,
          statusLabel: STATUS_LABELS[status],
          canResend: canResendOnboardingInvite(
            invite.status,
            invite.expiresAt,
            now,
          ),
          canRevoke: canRevokeOnboardingInvite(invite.status),
          expiresLabel: formatIsleOfManDateTime(invite.expiresAt),
          error: invite.lastError,
        };
      })}
    />
  );
  const eligibleDealers = billing?.[0].filter(dealer => !dealer.paid && !dealer.paused) ?? [];
  const progressByDealer = billing
    ? await loadDealerProgress(eligibleDealers.map(dealer => dealer.id), productionBilling, now)
    : {};
  return (
    <>
      <AdminPageHeader
        title="Dealer onboarding"
        actions={
          stagingBilling ? (
            <Badge variant="warning">Staging preview</Badge>
          ) : undefined
        }
        description={
          billing
            ? undefined
            : "Send one email that lets a dealer claim an existing account, set a password, and accept the account and dealer documents. The profile and listings stay on the same account."
        }
      />
      {(stagingBilling || liveBilling) && <DealerMemberships/>}
      {billing ? (
        <DealerBillingManager
          liveBilling={productionBilling}
          readOnly={productionBilling && !liveBilling}
          pilotDealerId={isLiveDealerOnboardingEnabled(process.env, process.env.RIPPLE_DEALER_ONBOARDING_PILOT_ID) ? process.env.RIPPLE_DEALER_ONBOARDING_PILOT_ID : undefined}
          progressByDealer={progressByDealer}
          dealers={eligibleDealers}
          settings={billing[1]}
          noticeRows={await loadNoticeReport(billing[1], now, productionBilling && liveBilling)}
          initialDealerId={params.dealer}
        >
          {accountInvitations}
        </DealerBillingManager>
      ) : (
        <>
          <InvitationProgressPanel billing={false} live={false} now={now} />
          {accountInvitations}
        </>
      )}
    </>
  );
}
