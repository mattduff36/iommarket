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
