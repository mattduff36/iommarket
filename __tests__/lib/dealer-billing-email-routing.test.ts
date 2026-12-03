import { beforeEach, describe, expect, it, vi } from "vitest";
import { sendStagingEmail } from "@/lib/email/staging-delivery";
const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@/lib/deployment/environment", () => ({ isStagingDeployment: () => true }));
vi.mock("@/lib/deployment/staging-access-policy", () => ({
  isApprovedStagingTestEmail: (email: string) => email === "tester@example.org",
}));
vi.mock("@/lib/auth", () => ({ requireRole: async () => ({ email: "admin@example.org" }) }));
vi.mock("@/lib/email/client", () => ({
  getFromEmail: () => "iTrader",
  getResendClient: () => ({ emails: { send } }),
}));

describe("staging billing mail routing", () => {
  beforeEach(() => { send.mockReset().mockResolvedValue({ data: { id: "mock" } }); });
  it.each([
    ["dealer@example.org", "admin@example.org"],
    ["tester@example.org", "tester@example.org"],
  ])("routes the customer-format message for %s to %s", async (to, expected) => {
    await sendStagingEmail({ to, customerTemplate: "dealer-billing", subject: "Your dealer invitation", text: "Hello" });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: expected, subject: "Your dealer invitation" }), undefined);
  });
  it("preserves the existing preview subject for other mail", async () => {
    await sendStagingEmail({ to: "dealer@example.org", subject: "Previous template", text: "Hello" });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ subject: "[iTrader staging] Previous template" }), undefined);
  });
});
