// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IssueOffer } from "@/components/admin/dealer-invitation-offers";
import type { BillingDealer } from "@/lib/dealers/billing/types";
import { rippleInvitationOffers } from "@/lib/dealers/billing/ripple-offer-catalog";

const dealer: BillingDealer = {
  id: "dealer", slug: "sample-motors", name: "Sample Motors", email: "billing@example.org",
  tier: "PRO", paid: false, preview: false, paused: false, grantEnd: "2027-03-01T00:00:00.000Z", offer: null,
};

describe("dealer invitation offers", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-08T14:00:00Z")); });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it("lists all registered Ripple subscriptions and sends the reviewed selection to the action", () => {
    const submit = vi.fn();
    render(<IssueOffer dealer={dealer} submit={submit} busy={false} />);
    const offers = screen.getByRole("combobox", { name: "Offers" });
    expect(offers).toHaveValue("F29B7525A9874FD9");
    expect(screen.getAllByRole("option")).toHaveLength(rippleInvitationOffers.length);
    fireEvent.change(screen.getByLabelText(/Account owner email/), { target: { value: "owner@example.org" } });
    fireEvent.click(screen.getByRole("button", { name: "Review invitation" }));
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Send invitation" }));
    const data: FormData = submit.mock.calls[0][0];
    expect(data.get("packageCode")).toBe("F29B7525A9874FD9");
    expect(data.get("expectedGrantEnd")).toBe(dealer.grantEnd);
    expect(data.get("contact")).toBe(dealer.email);
    expect(data.get("ownerEmail")).toBe("owner@example.org");
  });

  it("shows the upfront amount and delay before confirming a rolling package", () => {
    render(<IssueOffer dealer={{ ...dealer, grantEnd: null }} submit={vi.fn()} busy={false} />);
    fireEvent.change(screen.getByRole("combobox", { name: "Offers" }), { target: { value: "BB930FFCDBF14D05" } });
    expect(screen.getByText("£1.00 at signup. Monthly payments of £29.99 start 1 calendar month after signup.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Review invitation" }));
    expect(screen.getByRole("button", { name: "Send invitation" })).toBeEnabled();
  });
  it("explains the immediate Pro grant tier change before sending a Starter offer", () => {
    render(<IssueOffer dealer={dealer} submit={vi.fn()} busy={false} />);
    const notice = /access switches from Dealer Pro to Dealer Starter immediately/i;
    expect(screen.queryByText(notice)).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Offers" }), { target: { value: "74BD864894044D03" } });
    expect(screen.getByText(notice)).toHaveTextContent(/1 March 2027/i);
    fireEvent.click(screen.getByRole("button", { name: "Review invitation" }));
    expect(screen.getByRole("region", {name: "Invitation preview"})).toHaveTextContent(notice);
  });

  it("clears a reviewed invitation when switching to a subscription-checkout package", () => {
    render(<IssueOffer dealer={dealer} submit={vi.fn()} busy={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Review invitation" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Offers" }), { target: { value: "8181FAC1359E413E" } });
    expect(screen.getByText(/Available through the dealer subscription checkout/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Review invitation" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Send invitation" })).toBeNull();
  });
});
