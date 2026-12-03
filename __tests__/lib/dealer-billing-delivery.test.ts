import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  billingEmailUrl,
  deliverBillingEmail,
} from "@/lib/dealers/billing/delivery";
const { live, staging, realSend, stagingSend, origin } = vi.hoisted(() => ({
  live: vi.fn(),
  staging: vi.fn(),
  realSend: vi.fn(),
  stagingSend: vi.fn(),
  origin: vi.fn(),
}));
vi.mock("@/lib/dealers/billing/ripple-links", () => ({
  isLiveDealerOnboardingEnabled: live,
}));
vi.mock("@/lib/deployment/environment", () => ({
  isStagingDeployment: staging,
}));
vi.mock("@/lib/email/staging-delivery", () => ({
  sendStagingEmail: stagingSend,
}));
vi.mock("@/lib/email/send-strict", () => ({ sendStrictResendEmail: realSend }));
vi.mock("@/lib/dealers/onboarding/deployment-origin", () => ({
  resolveOnboardingOrigin: origin,
}));
describe("billing correspondence", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    origin.mockReturnValue(new URL("https://itrader.im"));
  });
  it("uses only an internal path on the canonical invitation origin", () => {
    expect(billingEmailUrl("/dealer/onboarding/claim?token=mock")).toBe(
      "https://itrader.im/dealer/onboarding/claim?token=mock",
    );
    for (const path of [
      "https://other.example",
      "//other.example",
      "/\\other.example",
    ])
      expect(() => billingEmailUrl(path)).toThrow();
  });
  const mail = { subject: "Offer", text: "Review" };
  it("routes a permitted live invitation to the intended recipient and protects its claim token", async () => {
    live.mockReturnValue(true);
    await deliverBillingEmail("dealer@example.org", mail, "key");
    expect(realSend).toHaveBeenCalledWith({
      ...mail,
      to: "dealer@example.org",
      accountSecurity: true,
      idempotencyKey: "key",
    });
    expect(stagingSend).not.toHaveBeenCalled();
  });
  it("delivers only for the enabled pilot while the general rollout is paused", async () => {
    live.mockImplementation((_env, id) => id === "pilot");
    await deliverBillingEmail("dealer@example.org", mail, undefined, "pilot");
    await expect(deliverBillingEmail("other@example.org", mail, undefined, "other")).rejects.toThrow();
    expect(realSend).toHaveBeenCalledTimes(1);
  });
  it("uses the staging transport exclusively on staging", async () => {
    staging.mockReturnValue(true);
    await deliverBillingEmail("dealer@example.org", mail);
    expect(stagingSend).toHaveBeenCalledTimes(1);
    expect(realSend).not.toHaveBeenCalled();
  });
});
