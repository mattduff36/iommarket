// @vitest-environment jsdom
import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ListingContactControls } from "@/components/listings/listing-contact-controls";
import { contactPhone } from "@/lib/listings/contact-phone";
import { phoneRevealRate } from "@/lib/analytics/contact-report";

const actions = vi.hoisted(() => ({ revealListingPhone: vi.fn(), recordContactInteraction: vi.fn() }));
vi.mock("@/actions/listing-contact", () => actions);
beforeEach(() => {
  vi.clearAllMocks();
  actions.recordContactInteraction.mockResolvedValue(undefined);
});
const props = { listingId: "listing", visitId: "visit", phoneOffered: true };

it("keeps the contact draft usable while Call is pending and replaces the button after one request", async () => {
  let finish!: (value: ReturnType<typeof contactPhone>) => void;
  actions.revealListingPhone.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  render(<ListingContactControls {...props}><input aria-label="Draft" /></ListingContactControls>);
  const call = screen.getByRole("button", { name: "Call" });
  fireEvent.click(call);
  fireEvent.click(call);
  expect(actions.revealListingPhone).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Getting the number…" })).toBeDisabled();
  expect(screen.queryByRole("link")).toBeNull();
  const contact = screen.getByRole("button", { name: "Contact seller" });
  fireEvent.click(contact);
  fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "My draft" } });
  fireEvent.click(contact);
  fireEvent.click(contact);
  expect(screen.getByLabelText("Draft")).toHaveValue("My draft");
  await act(async () => finish(contactPhone("07700900123")));
  expect(screen.getByRole("link", { name: "07700 900123" })).toHaveAttribute("href", "tel:07700900123");
});

it("supports retry, phone only, form only and neither", async () => {
  actions.revealListingPhone.mockRejectedValueOnce(new Error()).mockResolvedValueOnce(contactPhone("07700900123"));
  const fixture = render(<ListingContactControls {...props} />);
  expect(screen.queryByRole("button", { name: "Contact seller" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Call" }));
  fireEvent.click(await screen.findByRole("button", { name: "Try Call again" }));
  await screen.findByRole("link");
  fixture.rerender(<ListingContactControls {...props} phoneOffered={false}>Message</ListingContactControls>);
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.getByRole("button", { name: "Contact seller" })).toBeVisible();
  fixture.rerender(<ListingContactControls {...props} phoneOffered={false} />);
  expect(screen.queryByRole("button")).toBeNull();
});

it("reports comparable counts and distinguishes an empty cohort", () => {
  expect(phoneRevealRate(6, 2)).toBe("33.3%");
  expect(phoneRevealRate(0, 0)).toBe("—");
  expect(phoneRevealRate(6, 0)).toBe("0%");
  expect(contactPhone("+44 (0) 7700 900123")).toEqual({ label: "+44 7700 900123", href: "tel:+447700900123" });
  expect(contactPhone(null)).toBeNull();
  expect(contactPhone("Unavailable")).toBeNull();
});
