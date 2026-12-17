// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  OnboardingClaimForm,
  safeOnboardingRecoveryUrl,
} from "@/app/(public)/dealer/onboarding/claim/onboarding-claim-form";
import { OnboardingAcceptForm } from "@/app/(public)/dealer/onboarding/accept/onboarding-accept-form";

const beginMock = vi.fn();
const completeMock = vi.fn();

vi.mock("@/actions/dealer-onboarding", () => ({
  beginDealerOnboardingClaim: (...args: unknown[]) => beginMock(...args),
  completeDealerOnboardingClaim: (...args: unknown[]) => completeMock(...args),
}));

describe("dealer onboarding pages", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    beginMock.mockResolvedValue({ verificationSent: true });
    completeMock.mockResolvedValue({ data: { completed: true } });
  });

  it("does not start authentication until the dealer continues", () => {
    render(<OnboardingClaimForm token={"a".repeat(43)} />);
    expect(beginMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /continue securely/i }));
    expect(beginMock).toHaveBeenCalledTimes(1);
  });

  it("shows inbox instructions after verification is requested", async () => {
    render(<OnboardingClaimForm token={"a".repeat(43)} />);
    fireEvent.click(screen.getByRole("button", { name: /continue securely/i }));
    expect(await screen.findByText(/check the account owner inbox/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /continue securely/i })).toBeNull();
  });

  it("allows only the same-origin recovery callback for full-page navigation", () => {
    const valid =
      "https://itrader.im/auth/callback?token_hash=hashed-token&type=recovery&next=%2Fdealer%2Fonboarding%2Faccept";
    expect(safeOnboardingRecoveryUrl(valid, "https://itrader.im")).toBe(valid);
    expect(
      safeOnboardingRecoveryUrl(
        valid.replace("https://itrader.im", "https://attacker.example"),
        "https://itrader.im",
      ),
    ).toBeNull();
    expect(
      safeOnboardingRecoveryUrl(
        "https://itrader.im/auth/callback?token_hash=x&type=recovery&next=%2Faccount",
        "https://itrader.im",
      ),
    ).toBeNull();
  });

  it("uses one age check and one combined policy check", async () => {
    render(<OnboardingAcceptForm />);
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);

    fireEvent.change(screen.getByLabelText(/^New password/), { target: { value: "new-password" } });
    fireEvent.change(screen.getByLabelText(/Confirm new password/), {
      target: { value: "new-password" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: /18 or over/i }));
    fireEvent.click(screen.getByRole("checkbox", { name: /I acknowledge and accept/i }));
    fireEvent.click(screen.getByRole("button", { name: /accept and activate/i }));
    expect(await screen.findByText(/dealer account is ready/i)).toBeTruthy();
    expect(completeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        ageAttested: true,
        accountPoliciesAccepted: true,
        dealerPoliciesAccepted: true,
      }),
    );
  });

  it("opens every onboarding policy document in a new tab", () => {
    render(<OnboardingAcceptForm />);

    for (const name of [
      "Terms",
      "Dealer Terms",
      "Acceptable Use Policy",
      "Privacy Policy",
      "Refund Policy",
    ]) {
      const link = screen.getByRole("link", { name });
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    }
  });
});
