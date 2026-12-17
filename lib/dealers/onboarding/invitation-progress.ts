import type { DealerOnboardingInviteStatus, Prisma } from "@prisma/client";
import { history } from "@/lib/dealers/billing/repository";
import { displayOnboardingStatus } from "./statuses";

export interface ProgressClaim {
  status: DealerOnboardingInviteStatus;
  createdAt: Date;
  expiresAt: Date;
  sentAt: Date | null;
  claimedAt: Date | null;
  finalizingAt: Date | null;
  completedAt: Date | null;
  revokedAt: Date | null;
  lastError: string | null;
  events: { createdAt: Date; toStatus: DealerOnboardingInviteStatus }[];
}

interface ProgressOffer {
  status: string;
  history: Prisma.JsonValue;
  createdAt: Date;
  expiresAt: Date;
  rippleCheckoutStartedAt: Date | null;
  acceptedAt: Date | null;
  nextDue: Date | null;
}

const claimLabels = {
  SENT: "Awaiting account claim",
  CLAIMING: "Account claim started",
  FINALIZING_AUTH: "Finalising account",
  COMPLETED: "Account setup complete",
  SEND_FAILED: "Email send failed",
  EXPIRED: "Awaiting dealer email verification",
  REVOKED: "Invitation revoked",
};

const offerLabels: Record<string, string> = {
  ARRANGED: "Billing arranged", ACTIVE: "Payments active", FAILED: "Payment needs attention",
  WITHDRAWN: "Offer withdrawn", CANCELLED: "Billing cancelled", ON_HOLD: "Outreach on hold", DRAFT: "Draft offer",
};

export function invitationProgress(claim: ProgressClaim | undefined, offer: ProgressOffer | undefined, now: Date) {
  const events: { at: Date; label: string }[] = [];
  function add(at: Date | null, label: string) {
    if (at && Number.isFinite(at.getTime())) events.push({ at, label });
  }
  if (claim) {
    add(claim.createdAt, "Account invitation created");
    const sends = claim.events.filter(event => event.toStatus === "SENT");
    for (const event of sends) add(event.createdAt, "Invitation sent");
    if (!offer && !sends.length) add(claim.sentAt, "Invitation sent");
    for (const event of claim.events) {
      if (event.toStatus === "SEND_FAILED") add(event.createdAt, "Email send failed");
    }
    add(claim.claimedAt, "Account claim started");
    add(claim.finalizingAt, "Account setup being finalised");
    add(claim.completedAt, "Account setup complete");
    add(claim.revokedAt, "Account invitation revoked");
  }
  if (offer) {
    add(offer.createdAt, "Billing offer created");
    for (const entry of history(offer.history)) add(new Date(entry.at), entry.message);
    add(offer.rippleCheckoutStartedAt, "Ripple checkout started");
    add(offer.acceptedAt, "Billing arrangement accepted");
  }
  const claimStatus = claim && displayOnboardingStatus(claim.status, claim.expiresAt, now);
  let status = claimStatus ? claimLabels[claimStatus] : "Awaiting billing setup";
  if (offer) {
    if (offer.status !== "INVITED") status = offerLabels[offer.status] ?? offer.status;
    else if (offer.rippleCheckoutStartedAt) status = "Awaiting Ripple confirmation";
    else if (claimStatus === "EXPIRED") status = claimLabels.EXPIRED;
    else if (claimStatus === "COMPLETED") status = "Account ready · awaiting billing setup";
  }
  return { status, events: events.sort((a, b) => b.at.getTime() - a.at.getTime()) };
}
