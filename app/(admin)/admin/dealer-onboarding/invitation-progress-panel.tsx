import { db } from "@/lib/db";
import { excludePreviewPackDealersWhere } from "@/lib/preview-packs/frontend-visibility";
import { history } from "@/lib/dealers/billing/repository";
import { liveBillingCampaign, stagingBillingCampaign } from "@/lib/dealers/billing/campaign";
import { formatIsleOfManDateTime as dateLabel } from "@/lib/dealers/onboarding/campaign-window";
import { invitationProgress } from "@/lib/dealers/onboarding/invitation-progress";

interface ProgressQuery {
  billing: boolean;
  live: boolean;
  now: Date;
  dealerIds?: string[];
}

async function loadProgress({ billing, live, now, dealerIds }: ProgressQuery) {
  const dealer = excludePreviewPackDealersWhere();
  if (dealerIds?.length === 0) return [];
  const scope = dealerIds ? { dealerId: { in: dealerIds } } : {};
  const identity = { select: { name: true } } as const;
  const excludedCampaigns = billing ? [live ? stagingBillingCampaign : liveBillingCampaign] : [liveBillingCampaign, stagingBillingCampaign];
  const [claims, offers] = await Promise.all([
    db.dealerOnboardingInvite.findMany({
      where: { ...scope, dealer, campaign: { key: { notIn: excludedCampaigns } } },
      select: { id: true, dealerId: true, dealer: identity, recipientEmailNorm: true, status: true, expiresAt: true,
        sentAt: true, createdAt: true, claimedAt: true, finalizingAt: true, completedAt: true, revokedAt: true, lastError: true,
        events: { select: { createdAt: true, toStatus: true } } },
    }),
    billing ? db.dealerBillingOffer.findMany({
      where: { ...scope, dealer, rippleLinkCode: live ? { not: null } : null },
      select: { id: true, dealerId: true, dealer: identity, claimId: true, contact: true, status: true, history: true,
        createdAt: true, expiresAt: true, rippleCheckoutStartedAt: true, acceptedAt: true, nextDue: true },
    }) : [],
  ]);
  const claimsById = new Map(claims.map(claim => [claim.id, claim]));
  function row(claim: typeof claims[number] | undefined, offer: typeof offers[number] | undefined) {
    const item = (offer ?? claim)!;
    const progress = invitationProgress(claim, offer, now);
    const accountOnlyCompleted = billing && !offer && claim?.status === "COMPLETED";
    return {
      id: item.id, dealerId: item.dealerId, name: item.dealer.name, recipient: claim?.recipientEmailNorm ?? offer?.contact,
      accountOnlyCompleted,
      expiresAt: item.expiresAt, nextDue: offer?.nextDue, error: claim?.lastError,
      events: progress.events,
      status: accountOnlyCompleted ? "Account ready · billing invitation needed" : progress.status,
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
  return rows.sort((a, b) => b.events[0].at.getTime() - a.events[0].at.getTime());
}

type ProgressRow = Awaited<ReturnType<typeof loadProgress>>[number];

function InvitationTimeline({ item }: { item: ProgressRow }) {
  return (
    <div className="mt-2 space-y-1 text-sm">
      <p>Invitation recipient · {item.recipient}</p>
      {item.status === "Awaiting dealer email verification" && (
        <p>The dealer can use their original invitation to verify their email.</p>
      )}
      {item.nextDue && <p>Next payment due · {dateLabel(item.nextDue)}</p>}
      {item.error && <p className="text-text-error">{item.error}</p>}
      <ol className="mt-3 space-y-1 border-l border-border pl-3">
        {item.events.map((event, index) => (
          <li key={index}><time dateTime={event.at.toISOString()}>{dateLabel(event.at)}</time> · {event.label}</li>
        ))}
      </ol>
    </div>
  );
}

export async function loadDealerProgress(dealerIds: string[], live: boolean, now: Date) {
  const grouped = new Map<string, ProgressRow[]>();
  for (const row of await loadProgress({ billing: true, live, now, dealerIds })) {
    const items = grouped.get(row.dealerId);
    if (items) items.push(row);
    else grouped.set(row.dealerId, [row]);
  }
  return Object.fromEntries(Array.from(grouped, ([id, items]) => [
    id,
    {
      status: items[0].status,
      accountOnlyCompleted: items[0].accountOnlyCompleted,
      timeline: (
        <div className="space-y-4">
          {items.map(item => (
            <article key={item.id} className="border-l-2 border-border pl-4">
              <h4 className="font-semibold">{item.status}</h4>
              <InvitationTimeline item={item} />
            </article>
          ))}
        </div>
      ),
    },
  ] as const));
}

export async function InvitationProgressPanel(query: ProgressQuery) {
  const rows = await loadProgress(query);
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
          <InvitationTimeline item={item} />
        </details>
      ))}
    </section>
  );
}
