// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DealerOnboardingReturn } from "@/components/payments/dealer-onboarding-return";
import { PAYMENT_RETURN_STORAGE_KEY, parsePaymentReturnEvent } from "@/lib/payments/checkout-handoff";

const { readLink } = vi.hoisted(() => ({ readLink: vi.fn() }));
vi.mock("@/actions/hosted-payment-return", () => ({ readHostedCheckoutLink: readLink }));

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  readLink.mockReset();
});

describe("dated dealer checkout return", () => {
  it.each(["success", "failed", "cancelled"] as const)("waits for signup evidence after the %s URL", async outcome => {
    vi.useFakeTimers();
    readLink.mockResolvedValueOnce({ status: "waiting" })
      .mockResolvedValueOnce({ status: "confirmed", context: "subscription", offerId: "offer-1" });
    await act(async () => { render(<DealerOnboardingReturn offerId="offer-1" outcome={outcome} />); });
    expect(localStorage.getItem(PAYMENT_RETURN_STORAGE_KEY)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(screen.getByRole("link", { name: "Open dealer dashboard" })).toHaveAttribute("href", "/dealer/dashboard");
    expect(parsePaymentReturnEvent(localStorage.getItem(PAYMENT_RETURN_STORAGE_KEY))).toMatchObject({
      context: "subscription", status: "success", offerId: "offer-1",
    });
  });

  it("rejects a different verified offer if the browser cookie has changed", async () => {
    readLink.mockResolvedValue({ status: "confirmed", context: "subscription", offerId: "offer-2" });
    await act(async () => { render(<DealerOnboardingReturn offerId="offer-1" outcome="success" />); });
    expect(screen.getByRole("status")).toHaveTextContent("check your offer");
    expect(localStorage.getItem(PAYMENT_RETURN_STORAGE_KEY)).toBeNull();
  });
});
