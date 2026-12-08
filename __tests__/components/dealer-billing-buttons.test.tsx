// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BillingButtons } from "@/app/(public)/dealer/billing-offer/billing-buttons";

const { action, refresh } = vi.hoisted(() => ({ action: vi.fn(), refresh: vi.fn() }));
vi.mock("@/actions/dealer-billing", () => ({ dealerBilling: action }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
beforeEach(() => { vi.resetAllMocks(); });
afterEach(cleanup);

it.each(["Load failed", "NetworkError", "network error"])("requires a fresh status check after %s", async (message) => {
  action.mockRejectedValueOnce(new TypeError(message));
  render(<BillingButtons />);
  const button = screen.getByRole("button", { name: "Review my continuation offer" });
  fireEvent.click(button);
  expect(await screen.findByRole("alert")).toHaveTextContent("We could not confirm the result");
  expect(screen.getByRole("link", { name: "Check billing status" })).toHaveAttribute("href", "/dealer/billing-offer");
  expect(button).toBeDisabled();
  await act(async () => { fireEvent.click(button); });
  expect(action).toHaveBeenCalledTimes(1);
  expect(refresh).not.toHaveBeenCalled();
});

it("retains normal handling of a known rejection and a subsequent success", async () => {
  action.mockResolvedValueOnce({ error: "A dealer account is required." }).mockResolvedValueOnce({});
  render(<BillingButtons />);
  const button = screen.getByRole("button", { name: "Review my continuation offer" });
  fireEvent.click(button);
  expect(await screen.findByRole("alert")).toHaveTextContent("A dealer account is required.");
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(action).toHaveBeenCalledTimes(2);
});
