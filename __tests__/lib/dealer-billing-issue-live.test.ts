import { beforeEach, describe, expect, it, vi } from "vitest";
import { onboardingOwnerEmail, onboardingRecipient } from "@/lib/dealers/billing/contact";
import { defaults } from "@/lib/dealers/billing/types";
import { issueOffer } from "@/lib/dealers/billing/commands";
const { live, available, tx, profile } = vi.hoisted(() => ({
  live: vi.fn(),
  available: vi.fn(),
  profile: vi.fn(),
  tx: {
    $queryRaw: vi.fn(),
    dealerProfile: { findUnique: vi.fn() },
    dealerBillingContact: { findUnique: vi.fn() },
    dealerCorrespondenceSettings: { findUnique: vi.fn() },
    user: { count: vi.fn() },
    dealerOnboardingInvite: { count: vi.fn(), create: vi.fn() },
    dealerPromotionCampaign: { upsert: vi.fn() },
    subscription: { findFirst: vi.fn(), count: vi.fn() },
    dealerBillingOffer: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
  },
}));
vi.mock("@/lib/db", () => ({
  db: {
    dealerProfile: { findUnique: profile },
    $transaction: async (cb: (t: typeof tx) => unknown) => cb(tx),
  },
}));
vi.mock("@/lib/dealers/onboarding/auth-admin", () => ({ findAuthUserByEmail: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/dealers/billing/ripple-links", async (original) => ({
  ...(await original<typeof import("@/lib/dealers/billing/ripple-links")>()),
  isLiveDealerOnboardingEnabled: live,
  dealerBillingAvailable: available,
}));
const dealer = {
  slug: "van-mossel-motor-mall",
  name: "Dealer",
  user: {
    email: "dealer@example.org",
    authUserId: "e8549b64-d944-4103-8127-dd568b0f14ef",
    role: "DEALER",
  },
};
const end = new Date("2027-01-01T18:00:00Z");
function form(terms = defaults.templates[0], mode = "grant") {
  const f = new FormData();
  f.set("dealerId", "dealer");
  f.set("contact", dealer.user.email);
  f.set("ownerEmail", dealer.user.email);
  f.set("mode", mode);
  f.set("terms", JSON.stringify(terms));
  return f;
}
describe("issuing dated dealer invitations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
    live.mockReturnValue(true);
    available.mockReturnValue(true);
    profile.mockResolvedValue(dealer);
    tx.dealerProfile.findUnique.mockResolvedValue(dealer);
    tx.dealerBillingContact.findUnique.mockResolvedValue({ email: "billing@example.org" });
    tx.dealerCorrespondenceSettings.findUnique.mockResolvedValue(null);
    tx.subscription.count.mockResolvedValue(0);
    tx.subscription.findFirst.mockResolvedValue({ grantEndsAt: end });
    tx.dealerBillingOffer.findFirst.mockResolvedValue(null);
  });
  it("creates and edits a registered dealer draft without issuing a claim, and rejects stale saves",async()=>{
    const data=form();
    data.set("op","save-draft");
    data.set("packageCode","C0B42DA1FA3D4125");
    data.set("expectedGrantEnd",end.toISOString());
    await expect(issueOffer(data,"admin")).resolves.toEqual({draft:true});
    const saved=tx.dealerBillingOffer.create.mock.calls[0][0].data;
    expect(saved).toMatchObject({status:"DRAFT",mode:"grant",contact:dealer.user.email});
    const updatedAt=new Date();
    tx.dealerBillingOffer.findFirst.mockResolvedValue({...saved,id:"existing",updatedAt,rippleLinkCode:null});
    data.set("expectedOfferId","existing");
    await expect(issueOffer(data,"admin")).rejects.toThrow(/updated this draft/);
    data.set("expectedUpdatedAt",updatedAt.toISOString());
    data.set("packageCode","F29B7525A9874FD9");
    await expect(issueOffer(data,"admin")).resolves.toEqual({draft:true});
    expect(tx.dealerBillingOffer.update).toHaveBeenCalledWith({where:{id:"existing"},data:expect.objectContaining({
      rippleLinkCode:"F29B7525A9874FD9",mode:"fixed",fixedEnd:new Date("2027-03-03")})});
    expect(tx.dealerBillingOffer.create).toHaveBeenCalledTimes(1);
    expect(tx.dealerOnboardingInvite.create).not.toHaveBeenCalled();
  });
  it("allows a prepared dealer to wait for an owner address only in draft",async()=>{
    const prepared={...dealer,user:{...dealer.user,email:"unclaimed@itrader.im.preview"}};
    profile.mockResolvedValue(prepared);
    tx.dealerProfile.findUnique.mockResolvedValue(prepared);
    const data=form();
    data.set("op","save-draft");
    data.set("packageCode","C0B42DA1FA3D4125");
    data.set("expectedGrantEnd",end.toISOString());
    data.set("ownerEmail","");
    data.set("contact","");
    await expect(issueOffer(data,"admin")).resolves.toEqual({draft:true});
    data.set("op","issue");
    await expect(issueOffer(data,"admin")).rejects.toThrow();
    expect(tx.dealerOnboardingInvite.create).not.toHaveBeenCalled();
  });
  it("saves a different onboarding recipient without changing existing account access", async () => {
    const data = form();
    data.set("expectedAccountEmail", dealer.user.email);
    data.set("packageCode", "C0B42DA1FA3D4125");
    data.set("expectedGrantEnd", end.toISOString());
    data.set("op", "save-draft");
    const address = "alternate@example.org";
    data.set("contact", address);
    data.set("ownerEmail", address);
    tx.user.count.mockResolvedValueOnce(1);
    await expect(issueOffer(data, "admin")).rejects.toThrow(/unique account owner/);
    await issueOffer(data, "admin");
    const draft = tx.dealerBillingOffer.create.mock.calls[0][0].data;
    expect(onboardingOwnerEmail({accountEmail:dealer.user.email, userId:"id", claims:[], offer:draft})).toBe(address);
    data.set("op", "issue");
    await expect(issueOffer(data, "admin")).resolves.toMatchObject({recipient:address});
    const issued = tx.dealerBillingOffer.create.mock.calls[1][0].data;
    expect(onboardingRecipient(dealer.user.email, issued)).toBe(address);
    expect(onboardingRecipient("changed@example.org", issued)).toBe("changed@example.org");
    expect(onboardingRecipient(dealer.user.email, {...issued,status:"ACTIVE"})).toBe(dealer.user.email);
    expect(tx.dealerOnboardingInvite.create).not.toHaveBeenCalled();
  });
  function bccForm() {
    const formData = form(defaults.templates[0], "fixed");
    formData.set("fixedEnd", "2027-12-07T00:00:00.000Z");
    formData.set("contact", "sales@bcccars.im");
    formData.set("ownerEmail", "sales@bcccars.im");
    formData.set("op", "save-draft");
    vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));
    tx.dealerProfile.findUnique.mockResolvedValue({ ...dealer, slug: "bcc-cars",user:{...dealer.user,email:"sales@bcccars.im"} });
    tx.subscription.findFirst.mockResolvedValue(null);
    return formData;
  }
  it("saves an unsent draft once and updates the same draft on retry", async () => {
    const data = bccForm();
    const values = { contact: "sales@bcccars.im", rippleLinkCode: "F20257BD4EF04EF0",
      mode: "fixed", fixedEnd: new Date("2027-12-07T00:00:00Z"), expiresAt: new Date("2027-12-07T00:00:00Z") };
    await expect(issueOffer(data, "admin")).resolves.toEqual({ draft: true });
    expect(tx.dealerBillingOffer.create).toHaveBeenCalledWith({ data: expect.objectContaining({ ...values, status: "DRAFT" }) });
    tx.dealerBillingOffer.findFirst.mockResolvedValue({ id: "saved", status: "DRAFT", rippleLinkCode:values.rippleLinkCode });
    await issueOffer(data, "admin");
    expect(tx.dealerBillingOffer.create).toHaveBeenCalledTimes(1);
    expect(tx.dealerBillingOffer.update).toHaveBeenCalledWith({ where: { id: "saved" }, data: expect.objectContaining(values) });
  });
  it.each([true, false])("keeps the prepared owner claim and offer on the same cutoff, live=%s", async isLive => {
    const data = bccForm();
    live.mockReturnValue(isLive);
    data.set("ownerEmail", "edited@example.org");
    data.set("contact", "edited@example.org");
    const prepared = { ...dealer, slug: "bcc-cars", userId: "owner", user: { ...dealer.user, email: "bcc@itrader.im.preview" } };
    profile.mockResolvedValue(prepared);
    tx.dealerProfile.findUnique.mockResolvedValue(prepared);
    tx.dealerPromotionCampaign.upsert.mockResolvedValue({ id: "campaign" });
    tx.dealerOnboardingInvite.create.mockResolvedValue({ id: "claim" });
    await issueOffer(data, "admin");
    expect(tx.dealerOnboardingInvite.create).not.toHaveBeenCalled();
    expect(tx.dealerPromotionCampaign.upsert).not.toHaveBeenCalled();
    const draftDeadline = new Date("2027-12-07T00:00:00Z");
    const rippleLinkCode = isLive ? "F20257BD4EF04EF0" : null;
    expect(tx.dealerBillingOffer.create).toHaveBeenCalledWith({ data: expect.objectContaining({ status: "DRAFT", expiresAt: draftDeadline, rippleLinkCode }) });
    data.set("op", "issue");
    vi.setSystemTime(new Date("2027-06-15T12:00:00Z"));
    const expiresAt = new Date("2027-06-22T23:00:00Z");
    await issueOffer(data, "admin");
    expect(tx.dealerOnboardingInvite.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      userId: "owner", targetAuthUserId: prepared.user.authUserId, recipientEmailNorm: "edited@example.org", expiresAt,
    }) });
    expect(tx.dealerBillingOffer.create).toHaveBeenCalledWith({ data: expect.objectContaining({ claimId: "claim", status: "INVITED", expiresAt, rippleLinkCode }) });
  });
  it.each(["INVITED", "ARRANGED", "ACTIVE", "next day", "before", "different dealer", "amount", "date", "owner", "contact"])(
    "does not save a draft for %s", async scenario => {
      const data = bccForm();
      if (["INVITED", "ARRANGED", "ACTIVE"].includes(scenario)) tx.dealerBillingOffer.findFirst.mockResolvedValue({ status: scenario });
      if (scenario === "next day") vi.setSystemTime(new Date("2027-12-07T00:00:00Z"));
      if (scenario === "before") vi.setSystemTime(new Date("2026-12-06T23:59:59Z"));
      if (scenario === "different dealer") tx.dealerProfile.findUnique.mockResolvedValue(dealer);
      if (scenario === "amount") data.set("terms", JSON.stringify({ ...defaults.templates[0], monthlyPence: 4900 }));
      if (scenario === "date") data.set("fixedEnd", "2027-03-03T00:00:00Z");
      if (scenario === "owner") data.set("ownerEmail", "other@example.org");
      if (scenario === "contact") data.set("contact", "other@example.org");
      await expect(issueOffer(data, "admin")).rejects.toThrow();
      expect(tx.dealerBillingOffer.create).not.toHaveBeenCalled();
      expect(tx.dealerBillingOffer.update).not.toHaveBeenCalled();
    });
  it("preserves other published grant dates for a claimed BCC account", async () => {
    tx.dealerProfile.findUnique.mockResolvedValue({ ...dealer, slug: "bcc-cars" });
    await issueOffer(form(), "admin");
    expect(tx.dealerBillingOffer.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      rippleLinkCode: "97D6EF3CCC5A4BD6", fixedEnd: end, mode: "grant",
    }) });
  });
  it("blocks a general-purpose link for a still-prepared BCC account", async () => {
    const data = bccForm();
    data.set("op", "issue");
    data.set("fixedEnd", "2027-03-03T00:00:00Z");
    tx.dealerProfile.findUnique.mockResolvedValue({
      ...dealer, slug: "bcc-cars", user: { ...dealer.user, email: "bcc@itrader.im.preview" },
    });
    await expect(issueOffer(data, "admin")).rejects.toThrow();
    expect(tx.dealerBillingOffer.create).not.toHaveBeenCalled();
  });
  it("assigns the correct reserved link using the actual grant end", async () => {
    await issueOffer(form(), "admin");
    expect(tx.dealerBillingOffer.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        rippleLinkCode: "C0B42DA1FA3D4125",
        fixedEnd: end,
        mode: "grant",
      }),
    });
  });
  it.each([true, false])("uses registered package terms, live=%s", async isLive => {
    live.mockReturnValue(isLive);
    const data = form(defaults.templates[3], "signup");
    data.set("packageCode", "C0B42DA1FA3D4125");
    data.set("expectedGrantEnd", end.toISOString());
    await issueOffer(data, "admin");
    expect(tx.dealerBillingOffer.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        rippleLinkCode: isLive ? "C0B42DA1FA3D4125" : null,
        fixedEnd: end, mode: "grant",
        terms: expect.objectContaining({ tier: "PRO", monthlyPence: 4999, introMonths: 0 }),
      }),
    });
  });
  it.each([true, false])("persists signup-relative Starter terms without choosing a fixed first date, live=%s", async isLive => {
    live.mockReturnValue(isLive);
    const code = "BB930FFCDBF14D05";
    const data = form(defaults.templates[3], "fixed");
    data.set("packageCode", code);
    data.set("expectedGrantEnd", end.toISOString());
    await issueOffer(data, "admin");
    expect(tx.dealerBillingOffer.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      rippleLinkCode: isLive ? code : null, mode: "signup", fixedEnd: null,
      terms: expect.objectContaining({ id: code, tier: "STARTER", monthlyPence: 2999, freeMonths: 1, introMonths: 0 }),
    }) });
  });
  it.each(["unknown", "8181FAC1359E413E", "840EE73EA403437F", "97D6EF3CCC5A4BD6"])(
    "rejects a package that cannot be issued to Motor Mall: %s", async code => {
      const data = form();
      data.set("packageCode", code);
      data.set("expectedGrantEnd", end.toISOString());
      await expect(issueOffer(data, "admin")).rejects.toThrow();
      expect(tx.dealerBillingOffer.create).not.toHaveBeenCalled();
    },
  );
  it("detects a grant change between reviewing and sending", async () => {
    const data = form();
    data.set("packageCode", "C0B42DA1FA3D4125");
    data.set("expectedGrantEnd", "");
    await expect(issueOffer(data, "admin")).rejects.toThrow(/free grant changed/);
    expect(tx.dealerBillingOffer.create).not.toHaveBeenCalled();
  });
  it("checks the recipient under the lock before replacing an offer or sending", async () => {
    const data = form();
    data.set("packageCode", "C0B42DA1FA3D4125");
    data.set("expectedGrantEnd", end.toISOString());
    tx.dealerProfile.findUnique.mockResolvedValue({...dealer,user:{...dealer.user,email:"changed@example.org"}});
    await expect(issueOffer(data, "admin")).rejects.toThrow(/account owner email/);
    expect(tx.dealerBillingOffer.update).not.toHaveBeenCalled();
    expect(tx.dealerBillingOffer.create).not.toHaveBeenCalled();
  });
  it.each(["discount", "date", "signup", "disabled", "cloned"])(
    "rejects %s before creating or sending the invitation",
    async (scenario) => {
      if (scenario === "disabled") available.mockReturnValue(false);
      if (scenario === "cloned") {
        live.mockReturnValue(false);
        tx.dealerBillingOffer.findFirst.mockResolvedValue({
          status: "INVITED",
          rippleLinkCode: "live",
        });
      }
      if (scenario === "date")
        tx.subscription.findFirst.mockResolvedValue({
          grantEndsAt: new Date("2027-01-09T18:00:00Z"),
        });
      await expect(
        issueOffer(
          form(
            scenario === "discount"
              ? defaults.templates[3]
              : defaults.templates[0],
            scenario === "signup" ? "signup" : "grant",
          ),
          "admin",
        ),
      ).rejects.toThrow();
      expect(tx.dealerBillingOffer.create).not.toHaveBeenCalled();
      expect(tx.dealerBillingOffer.update).not.toHaveBeenCalled();
    },
  );
});
