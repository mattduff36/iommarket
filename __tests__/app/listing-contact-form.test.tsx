// @vitest-environment jsdom
import * as React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ContactSellerForm } from "@/app/(public)/listings/[id]/contact-form";

const mocks = vi.hoisted(() => ({ send: vi.fn(), track: vi.fn() }));
vi.mock("@/actions/listings", () => ({ contactSeller: mocks.send }));
vi.mock("@/lib/analytics/track-client", () => ({ trackMarketplaceEvent: mocks.track }));

it("validates, sends once and preserves success when analytics storage is unavailable", async () => {
  const listingId = "cllisting123456789012345678";
  let accept!: () => void;
  mocks.send.mockImplementation(() => new Promise(resolve => { accept = () => resolve({ data: { sent: true } }); }));
  mocks.track.mockImplementation(() => { throw new Error("Storage denied"); });
  render(<ContactSellerForm listingId={listingId} visitId="visit-a" />);
  const form = screen.getByRole("button", { name: "Send Message" }).closest("form")!;
  fireEvent.submit(form);
  expect(mocks.send).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText(/Your name/), { target: { value: "Fixture Buyer" } });
  fireEvent.change(screen.getByLabelText(/Your email/), { target: { value: "buyer@example.invalid" } });
  fireEvent.change(screen.getByRole("textbox", { name: /Message/ }), { target: { value: "Is this vehicle still available?" } });
  fireEvent.submit(form);
  fireEvent.submit(form);
  expect(mocks.send).toHaveBeenCalledTimes(1);
  await act(async () => accept());
  expect(screen.getByText("Your message has been sent to the seller.")).toBeTruthy();
});
