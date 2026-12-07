// The merchant-approved window uses Isle of Man local midnight (GMT in December).
const firstDay = "2027-12-07";
export const bccFixedOffer = {
  dealerSlug: "bcc-cars",
  contact: "sales@bcccars.im",
  firstDay,
  signupStarts: "2026-12-07T00:00:00.000Z",
  signupEnds: firstDay + "T00:00:00.000Z",
} as const;

export function bccSignupOpen(now: Date) {
  return now.getTime() >= Date.parse(bccFixedOffer.signupStarts) &&
    now.getTime() < Date.parse(bccFixedOffer.signupEnds);
}

export function isBccFixedOffer(dealerSlug: string, end: Date | null | undefined) {
  return dealerSlug === bccFixedOffer.dealerSlug &&
    end?.toISOString() === bccFixedOffer.firstDay + "T00:00:00.000Z";
}
