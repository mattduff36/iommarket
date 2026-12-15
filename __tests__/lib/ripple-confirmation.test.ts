import { beforeEach, expect, it, vi } from "vitest";
import { hostedJobReference } from "@/lib/payments/hosted-job-reference";
import { checkRippleConfirmations, recoverObservedReceipt } from "@/lib/payments/ripple-confirmation";
import { createRippleReference } from "@/lib/payments/ripple-reference";
import { installRippleTestEnv } from "./ripple-test-env";

const m = vi.hoisted(() => ({
  prod: vi.fn(), observe: vi.fn(), rows: vi.fn(), count: vi.fn(), capture: vi.fn(),
  dated: vi.fn(), featured: vi.fn(),
}));
vi.mock("@/lib/db", () => ({db: {
  paymentCheckoutObservation:{findMany:m.observe}, paymentWebhookInbox:{count:m.count}, $queryRaw:m.rows,
}}));
vi.mock("@/lib/dealers/billing/ripple-links", () => ({ isProductionDealerBillingTarget:m.prod }));
vi.mock("@/lib/monitoring", () => ({ captureBusinessEvent:m.capture }));
vi.mock("@/lib/payments/reconcile-dated-setup", () => ({ reconcileDatedSetup:m.dated }));
vi.mock("@/lib/payments/reconcile-hosted-return", () => ({ recoverObservedFeatured:m.featured }));
const job = "000123456789012345678";
const now = new Date("2026-12-15T12:00:00Z");
const row = (minutes:number) => ({id:"r",paymentReference:job,createdAt:new Date(+now-minutes*60000),alert:minutes>=5,observed:false});
beforeEach(() => {
  vi.resetAllMocks();
  installRippleTestEnv();
  m.prod.mockReturnValue(true);
  m.count.mockResolvedValue(1);
});
it("keeps both supported job formats as exact strings and rejects ambiguous returns", () => {
  expect(hostedJobReference({payment_reference:job})).toBe(job);
  expect(hostedJobReference({paymentjobref:job})).toBe(job);
  for (const params of [{paymentjobref:[job,job]}, {payment_reference:job,paymentjobref:job+"1"},
    {payment_reference:job,status:"failed"}, {paymentjobref:job,status:["paid","success"]},
    {paymentjobref:job+" "}, {payment_reference:"1.23e10"}]) expect(hostedJobReference(params)).toBeUndefined();
});
it("does no work against a preview or mixed target", async () => {
  m.prod.mockReturnValue(false);
  await checkRippleConfirmations(now);
  expect(await recoverObservedReceipt(job)).toBe("review");
  expect(m.rows).not.toHaveBeenCalled();
  expect(m.observe).not.toHaveBeenCalled();
});
it.each([0,2])("requires one authenticated observation, found %i", async n => {
  m.observe.mockResolvedValue(Array(n).fill({}));
  expect(await recoverObservedReceipt(job)).toBe("review");
  expect(m.dated).not.toHaveBeenCalled();
});
it("recovers a signed March attempt before alerting even if the browser closed", async () => {
  const productCode="F29B7525A9874FD9";
  const merchantReference=createRippleReference({purpose:"dealer_onboarding",linkCode:productCode,targetId:"offer"});
  m.observe.mockResolvedValue([{attempt:{id:"a",environment:"production",kind:"DEALER_SUBSCRIPTION",
    user:{email:"payer@example.com"},userId:"u",dealerId:"d",merchantReference,productCode}}]);
  m.rows.mockResolvedValue([{...row(5),observed:true}]);
  m.dated.mockResolvedValue("confirmed");
  expect(await checkRippleConfirmations(now)).toMatchObject({confirmed:1});
  expect(m.dated).toHaveBeenCalledWith(expect.objectContaining({offerId:"offer",attemptId:"a",paymentJobRef:job}));
  expect(m.capture).not.toHaveBeenCalled();
});
it("routes delayed Featured evidence to the verified receipt path", async () => {
  m.observe.mockResolvedValue([{attempt:{id:"a",environment:"production",kind:"FEATURED_UPGRADE"}}]);
  m.rows.mockResolvedValue([{...row(2),observed:true}]);
  m.featured.mockResolvedValue("confirmed");
  await checkRippleConfirmations(now);
  expect(m.featured).toHaveBeenCalledWith("a",job);
});
it("separates cases, escalates once per threshold and skips resolved races", async () => {
  m.rows.mockResolvedValue([row(4),row(5),{...row(30),id:"other"},row(60)]);
  m.count.mockResolvedValueOnce(1).mockResolvedValueOnce(1).mockResolvedValueOnce(0);
  await checkRippleConfirmations(now);
  expect(m.capture).toHaveBeenCalledTimes(2);
  expect(m.capture).toHaveBeenCalledWith(expect.objectContaining({severity:"HIGH",dedupeKey:"ripple-confirm:r:5"}));
  expect(m.capture).toHaveBeenCalledWith(expect.objectContaining({severity:"CRITICAL",component:"RippleReceipt-other",dedupeKey:"ripple-confirm:other:30"}));
  expect(JSON.stringify(m.capture.mock.calls)).not.toContain(job);
});
