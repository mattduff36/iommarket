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

// Prefill the admin form only. This never changes the login or an issued invitation.
export function onboardingOwnerEmail(input: {
  accountEmail: string;
  agreedContact?: string;
  billingEmail?: string | null;
  offer?: { status: string; contact: string; claimId: string | null };
  claims: { id: string; recipientEmailNorm: string; userId: string }[];
  userId: string;
}) {
  const owner = effectiveBillingContact({ accountEmail: input.accountEmail });
  if (owner) return owner;
  const { offer } = input;
  const current = offer?.status === "INVITED" || offer?.status === "DRAFT";
  const claim = offer?.status === "INVITED" && offer.claimId
    ? input.claims.find(c => c.id === offer.claimId && c.userId === input.userId)
    : undefined;
  for (const source of [input.agreedContact, claim?.recipientEmailNorm, current ? offer.contact : null, input.billingEmail]) {
    const address = source?.trim().toLowerCase();
    if (address && !address.endsWith(".preview") && z.email().safeParse(address).success) return address;
  }
  return "";
}
