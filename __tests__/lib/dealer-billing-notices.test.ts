import { describe, it, expect } from "vitest";
import type { DealerBillingOffer } from "@prisma/client";
import { dealerNoticePlan } from "@/lib/dealers/billing/notice-report";
import { noticeSchedule, dueNotice } from "@/lib/dealers/billing/notice-schedule";
import { day } from "@/lib/dealers/billing/grace";
import { defaults } from "@/lib/dealers/billing/types";
import { grantEndAfterDay } from "@/lib/dealers/billing/grant-dates";

const now = new Date("2026-12-18T14:00:00Z");
const grant = new Date("2027-01-01T18:26:00Z");
const first = new Date("2027-01-02");
const created = new Date("2026-12-01");
const base = {
  dealerId: "d",
  created,
  version: "1",
  now,
  first,
  grant,
  originalLink: true,
  invited: true,
  grace: null,
  signupDays: 7,
};
const offer = {
  id: "i",
  status: "INVITED",
  dealerId: "d",
  terms: defaults.templates[0],
  mode: "grant",
  fixedEnd: grant,
  claimId: "c",
  expiresAt: new Date("2026-12-07"),
  createdAt: created,
  history: [],
} as unknown as DealerBillingOffer;
const input = {
  offer,
  dealerId: "d",
  slug: "sample",
  name: "Sample",
  account: "old@itrader.im.preview",
  claim: {
    id: "c",
    status: "EXPIRED" as const,
    recipientEmailNorm: "owner@example.invalid",
    dealerId: "d",
    revokedAt: null,
  },
  now,
  grant,
  grace: null,
  settings: defaults,
  live: false,
};
describe("onboarding preview and schedule", () => {
  it("uses the payment date after a partial grant day and the invitation owner after initial verification", () => {
    const rows = dealerNoticePlan(input);
    expect(rows.find((n) => n.kind === "signup")).toMatchObject({
      first: "2 January 2027",
      at: "2026-12-26T00:00:00.000Z",
      recipient: input.claim.recipientEmailNorm,
      status: "Preview only",
      link: "Use original invitation",
    });
    expect(rows.every((n) => n.status === "Preview only")).toBe(true);
  });
  it("shows a grant extension with the correct first charge, keeps it off by default and excludes backlog", () => {
    const rows = dealerNoticePlan({
      ...input,
      offer: {
        ...offer,
        history: [
          { at: now.toISOString(), message: "Grant extended. First payment " + grant.toISOString() },
        ],
      },
    });
    expect(rows.find((r) => r.kind === "extension")?.text).toContain("2 January 2027");
    expect(dueNotice(rows, now, {})).toBeUndefined();
    const enabled = { DEALER_NOTICE_EXTENSION_FROM: new Date(+now - 3000).toISOString() };
    expect(dueNotice(rows, now, enabled)?.kind).toBe("extension");
    expect(dueNotice(rows, new Date(+now + day), enabled)).toBeUndefined();
    expect(
      dueNotice(rows, now, { DEALER_NOTICE_EXTENSION_FROM: new Date(+now + 1).toISOString() }),
    ).toBeUndefined();
  });
  it("honours zero grace, dealer-specific overrides, end boundaries and DST", () => {
    expect(
      noticeSchedule({ ...base, grace: { days: 0, overrides: {} } }).filter((n) => n.kind === "grace"),
    ).toHaveLength(1);
    const rows = noticeSchedule({ ...base, grace: { days: 14, overrides: { d: 5 } } });
    expect(rows.at(-1)?.at).toBe(new Date(+grant + 5 * day).toISOString());
    expect(grantEndAfterDay("2027-03-28").toISOString()).toBe("2027-03-28T23:00:00.000Z");
  });
  it.each([
    { status: "ON_HOLD" },
    { status: "WITHDRAWN" },
    { status: "ACTIVE" },
    { rippleCheckoutStartedAt: now },
    { rippleMerchantReference: "pending" },
    { rippleSignupId: "pending" },
  ])("omits %j", (change) => {
    expect(dealerNoticePlan({ ...input, offer: { ...offer, ...change } })).toEqual([]);
  });
  it("ignores a stale claim, a revoked claim and grant changes without a matching payment date", () => {
    expect(dealerNoticePlan({ ...input, claim: null })).toEqual([]);
    expect(dealerNoticePlan({ ...input, claim: { ...input.claim, revokedAt: now } })).toEqual([]);
    expect(dealerNoticePlan({ ...input, grant: new Date(+first + day) })).toEqual([]);
  });
  it("keeps the payment notice separate and the same revision stable on retries", () => {
    const payment = { ...base, invited: false, paymentDays: 7 };
    const rows = noticeSchedule(payment);
    expect(rows.map((n) => n.kind)).toEqual(["payment"]);
    expect(noticeSchedule(payment)).toEqual(rows);
    expect(noticeSchedule({ ...payment, version: "2" })[0].key).not.toBe(rows[0].key);
  });
});
