import { db } from "@/lib/db";
import { excludePreviewPackDealersWhere } from "@/lib/preview-packs/frontend-visibility";
import { history } from "@/lib/dealers/billing/repository";
import { liveBillingCampaign, stagingBillingCampaign } from "@/lib/dealers/billing/campaign";
import { formatIsleOfManDateTime as dateLabel } from "@/lib/dealers/onboarding/campaign-window";
import { invitationProgress } from "@/lib/dealers/onboarding/invitation-progress";

export async function InvitationProgressPanel({ billing, live, now }: { billing: boolean; live: boolean; now: Date }) {
  const dealer = excludePreviewPackDealersWhere();
  const identity = { select: { name: true } } as const;
  const excludedCampaigns = billing ? [live ? stagingBillingCampaign : liveBillingCampaign] : [liveBillingCampaign, stagingBillingCampaign];
  const [claims, offers] = await Promise.all([
    db.dealerOnboardingInvite.findMany({
      where: { dealer, campaign: { key: { notIn: excludedCampaigns } } },
      select: { id: true, dealer: identity, recipientEmailNorm: true, status: true, expiresAt: true,
        sentAt: true, createdAt: true, claimedAt: true, finalizingAt: true, completedAt: true, revokedAt: true, lastError: true,
        events: { select: { createdAt: true, toStatus: true } } },
    }),
    billing ? db.dealerBillingOffer.findMany({
      where: { dealer, rippleLinkCode: live ? { not: null } : null },
      select: { id: true, dealer: identity, claimId: true, contact: true, status: true, history: true,
        createdAt: true, expiresAt: true, rippleCheckoutStartedAt: true, acceptedAt: true, nextDue: true },
    }) : [],
  ]);
  const claimsById = new Map(claims.map(claim => [claim.id, claim]));
  function row(claim: typeof claims[number] | undefined, offer: typeof offers[number] | undefined) {
    const item = (offer ?? claim)!;
    return {
      id: item.id, name: item.dealer.name, recipient: claim?.recipientEmailNorm ?? offer?.contact,
      expiresAt: item.expiresAt, nextDue: offer?.nextDue, error: claim?.lastError,
      ...invitationProgress(claim, offer, now),
    };
  }
  const rows = offers.flatMap(offer => {
    const claim = offer.claimId ? claimsById.get(offer.claimId) : undefined;
    const issued = claim || history(offer.history).some(entry => entry.message.startsWith("Invitation prepared for "));
    if (!issued) return [];
    if (claim) claimsById.delete(claim.id);
    return [row(claim, offer)];
  });
  rows.push(...Array.from(claimsById.values(), claim => row(claim, undefined)));
  rows.sort((a, b) => b.events[0].at.getTime() - a.events[0].at.getTime());
  return (
    <section aria-labelledby="invite-progress" className="my-6 rounded-lg border border-border p-4">
      <h2 id="invite-progress" className="text-lg font-semibold">Invitation progress</h2>
      {rows.length ? <p className="mb-3 text-sm text-text-secondary">Latest activity first. Expand an invitation for its history. Email opens are not tracked.</p>
        : <p className="text-sm text-text-secondary">No dealer invitations recorded.</p>}
      {rows.map(item => (
        <details key={item.id} className="border-t border-border py-3">
          <summary className="cursor-pointer text-sm">
            <strong>{item.name}</strong> · {item.status}
            <span className="ml-2 text-text-secondary">{dateLabel(item.events[0].at)}</span>
          </summary>
          <div className="mt-2 space-y-1 pl-4 text-sm">
            <p>Invitation recipient · {item.recipient}</p>
            <p>Invitation expiry · {dateLabel(item.expiresAt)}</p>
            {item.nextDue && <p>Next payment due · {dateLabel(item.nextDue)}</p>}
            {item.error && <p className="text-text-error">{item.error}</p>}
            <ol className="mt-3 space-y-1">
              {item.events.map((event, index) => <li key={index}><time dateTime={event.at.toISOString()}>{dateLabel(event.at)}</time> · {event.label}</li>)}
            </ol>
          </div>
        </details>
      ))}
    </section>
  );
}
