import { describe, expect, it } from "vitest";
import { onboardingOwnerEmail } from "@/lib/dealers/billing/contact";

const dealer = {
  userId: "dealer", accountEmail: "unclaimed@itrader.im.preview",
  billingEmail: " Billing@Example.org ", claims: [],
};
const offer = { status: "INVITED", contact: "offer@example.org", claimId: "current" };
const claim = { id: "current", userId: "dealer", recipientEmailNorm: "owner@example.org" };

describe("onboarding owner prefill", () => {
  it("copies the legacy billing email when no owner has been entered", () => {
    expect(onboardingOwnerEmail(dealer)).toBe("billing@example.org");
    expect(onboardingOwnerEmail({ ...dealer, offer: { ...offer, status: "DRAFT", contact: "" } })).toBe("billing@example.org");
  });
  it("preserves account, agreed and draft owners", () => {
    expect(onboardingOwnerEmail({ ...dealer, accountEmail: "account@example.org", offer, claims:[claim] })).toBe("account@example.org");
    expect(onboardingOwnerEmail({ ...dealer, agreedContact: "fixed@example.org" })).toBe("fixed@example.org");
    expect(onboardingOwnerEmail({ ...dealer, offer: { ...offer, status: "DRAFT" } })).toBe(offer.contact);
  });
  it("uses the current invitation recipient even after the verification deadline", () => {
    expect(onboardingOwnerEmail({ ...dealer, billingEmail:null, offer, claims:[claim] })).toBe(claim.recipientEmailNorm);
    expect(onboardingOwnerEmail({ ...dealer, billingEmail:null, offer })).toBe(offer.contact);
    expect(onboardingOwnerEmail({ ...dealer, offer, claims:[{...claim,userId:"other"}] })).toBe(offer.contact);
  });
  it.each(["", "invalid", "placeholder@itrader.im.preview", null])("keeps missing addresses blank and ignores withdrawn offers (%s)", billingEmail => {
    expect(onboardingOwnerEmail({ ...dealer, billingEmail, offer:{ ...offer, status:"WITHDRAWN" }, claims:[claim] })).toBe("");
  });
});
