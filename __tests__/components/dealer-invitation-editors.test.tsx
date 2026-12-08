// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BillingEmailEditor, FreeGrantEditor } from "@/components/admin/dealer-invitation-editors";
import type { BillingDealer } from "@/lib/dealers/billing/types";

afterEach(cleanup);
const dealer: BillingDealer = {
  id: "dealer", name: "Sample dealer", email: "owner@dealer.preview", tier: "PRO", paid: false,
  paused: false, preview: false, grantEnd: "2027-03-01T00:00:00.000Z", offer: null,
};

it("lets an admin add a missing email and submits only the billing contact action", () => {
  const submit = vi.fn();
  render(<BillingEmailEditor dealer={dealer} busy={false} submit={submit} />);
  expect(screen.getByText("Required to review invitation")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Edit billing email" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Billing email" }), { target: { value: "billing@example.com" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(Object.fromEntries(submit.mock.calls[0][0])).toEqual({
    op: "contact", dealerId: "dealer", expectedEmail: "", email: "billing@example.com",
  });
});

it("shows the last included day, supports cancellation, and clears the editor after a verified refresh", () => {
  const submit = vi.fn();
  const { rerender } = render(<FreeGrantEditor dealer={dealer} busy={false} submit={submit} />);
  expect(screen.getByText("Through 28 February 2027")).toBeVisible();
  const edit = () => fireEvent.click(screen.getByRole("button", { name: "Edit current free grant" }));
  edit();
  expect(screen.getByLabelText("Last day of free access")).toHaveValue("2027-02-28");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(submit).not.toHaveBeenCalled();
  edit();
  fireEvent.change(screen.getByLabelText("Last day of free access"), { target: { value: "2027-03-01" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(Object.fromEntries(submit.mock.calls[0][0])).toEqual({
    op: "edit-grant", dealerId: dealer.id, expectedEnd: dealer.grantEnd, lastDay: "2027-03-01",
  });
  rerender(<FreeGrantEditor dealer={{ ...dealer, grantEnd: "2027-03-02T00:00:00.000Z" }} busy={false} submit={submit} />);
  expect(screen.getByText("Through 1 March 2027")).toBeVisible();
  expect(screen.queryByLabelText("Last day of free access")).toBeNull();
});
