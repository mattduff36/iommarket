import { z } from "zod";

interface BillingContactSources {
  billingEmail?: string | null;
  offerContact?: string | null;
  correspondenceEmail?: string | null;
  accountEmail: string;
  agreedContact?: string | null;
}

export function effectiveBillingContact(sources: BillingContactSources): string {
  const contact = [sources.agreedContact, sources.billingEmail, sources.offerContact, sources.correspondenceEmail, sources.accountEmail]
    .find(value => value?.trim())?.trim().toLowerCase() ?? "";
  return contact.endsWith(".preview") ? "" : contact;
}

type OwnerOffer = { status: string; contact: string; claimId: string | null; history?: unknown };

// Legacy billing contacts are not owner edits. Only honour an explicit selection
// for this account and this offer while onboarding is still in progress.
export function onboardingRecipient(account: string, offer?: OwnerOffer | null, claimEmail?: string) {
  if (account.endsWith(".preview")) return claimEmail;
  if (!offer || offer.claimId || !["INVITED", "DRAFT"].includes(offer.status)) return account;
  const selection = Array.isArray(offer.history)
    ? [...offer.history].reverse().find(entry => entry?.onboardingOwner)?.onboardingOwner
    : undefined;
  return selection?.account === account && selection.contact === offer.contact && offer.contact
    ? offer.contact : account;
}

// Prefill the admin form only. This never changes the login or an issued invitation.
export function onboardingOwnerEmail(input: {
  accountEmail: string;
  agreedContact?: string;
  billingEmail?: string | null;
  offer?: OwnerOffer;
  claims: { id: string; recipientEmailNorm: string; userId: string }[];
  userId: string;
}) {
  const owner = effectiveBillingContact({ accountEmail: input.accountEmail });
  if (owner) return onboardingRecipient(input.accountEmail, input.offer) ?? owner;
  const { offer } = input;
  const current = offer?.status === "INVITED" || offer?.status === "DRAFT";
  const claim = offer?.status === "INVITED" && offer.claimId
    ? input.claims.find(c => c.id === offer.claimId && c.userId === input.userId)
    : undefined;
  for (const source of [claim?.recipientEmailNorm, current ? offer.contact : null, input.agreedContact, input.billingEmail]) {
    const address = source?.trim().toLowerCase();
    if (address && !address.endsWith(".preview") && z.email().safeParse(address).success) return address;
  }
  return "";
}
