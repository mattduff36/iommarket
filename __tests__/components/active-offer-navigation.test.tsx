// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { ActiveOfferNavigation } from "@/app/(public)/dealer/billing-offer/active-offer-navigation";

afterEach(cleanup);

function setup() {
  const openedMenu = vi.fn();
  const galleryStep = vi.fn();
  const fixture = render(
    <>
      <header>
        <a href="/search">Search</a>
        <button
          aria-haspopup="menu"
          onPointerDown={openedMenu}
          onKeyDown={openedMenu}
        >
          Account menu
        </button>
      </header>
      <aside>
        <a href="/account">Account</a>
      </aside>
      <ActiveOfferNavigation>
        <a href="/listings/one" target="_blank">
          Car
        </a>
        <a href="/dealer/billing-offer?checkout=1" target="_blank">
          Pay
        </a>
        <a href="/dealer/billing-offer?checkout=1">Pay in this tab</a>
        <a href="/dealer/billing-offer">Return to offer</a>
        <button onClick={galleryStep}>Next vehicle</button>
      </ActiveOfferNavigation>
      <footer>
        <a href="/about">About</a>
      </footer>
    </>,
  );
  return { fixture, openedMenu, galleryStep };
}

describe("active membership setup navigation", () => {
  it("marks dynamically mounted utilities unavailable, exempts consent controls, and restores original state", async () => {
    const clicked = vi.fn();
    const { fixture } = setup();
    const utility = render(
      <>
        <button aria-disabled="false" onClick={clicked}>
          Send feedback
        </button>
        <button data-billing-system-control="" onClick={clicked}>
          Cookie preferences
        </button>
      </>,
    );
    const feedback = screen.getByRole("button", { name: "Send feedback" });
    const consent = screen.getByRole("button", { name: "Cookie preferences" });
    await waitFor(() =>
      expect(feedback.getAttribute("aria-disabled")).toBe("true"),
    );
    expect(feedback.hasAttribute("data-offer-navigation-locked")).toBe(true);
    expect(fireEvent.click(feedback)).toBe(false);
    expect(clicked).not.toHaveBeenCalled();
    expect(consent.hasAttribute("aria-disabled")).toBe(false);
    expect(fireEvent.click(consent)).toBe(true);
    expect(clicked).toHaveBeenCalledOnce();
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss notification" }),
    );
    fixture.unmount();
    expect(feedback.getAttribute("aria-disabled")).toBe("false");
    expect(feedback.hasAttribute("data-offer-navigation-locked")).toBe(false);
    fireEvent.click(feedback);
    expect(clicked).toHaveBeenCalledTimes(2);
    utility.unmount();
  });

  it("blocks navigation in the header, sidebar, gallery and footer with an accessible notice", () => {
    setup();
    for (const name of ["Search", "Account", "Car", "About"]) {
      expect(fireEvent.click(screen.getByText(name))).toBe(false);
    }
    expect(
      screen.getAllByText("Finish setting up your membership").length,
    ).toBeGreaterThan(0);
  });
  it("intercepts keyboard, opening elsewhere and native context-menu activation before navigation", () => {
    const { openedMenu } = setup();
    const car = screen.getByText("Car"),
      menu = screen.getByText("Account menu");
    expect(fireEvent.click(car, { ctrlKey: true })).toBe(false);
    expect(fireEvent.click(car, { metaKey: true })).toBe(false);
    expect(
      fireEvent(
        car,
        new MouseEvent("auxclick", {
          button: 1,
          bubbles: true,
          cancelable: true,
        }),
      ),
    ).toBe(false);
    expect(fireEvent.contextMenu(car)).toBe(false);
    expect(fireEvent.keyDown(car, { key: "Enter" })).toBe(false);
    expect(fireEvent.pointerDown(menu)).toBe(false);
    expect(fireEvent.keyDown(menu, { key: "ArrowDown" })).toBe(false);
    expect(openedMenu).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(car, { key: "Tab" })).toBe(true);
  });
  it("preserves both payment links, the checkout's return path, gallery controls and post-checkout navigation", () => {
    const { fixture, galleryStep } = setup();
    for (const name of ["Pay", "Pay in this tab", "Return to offer"]) {
      expect(fireEvent.keyDown(screen.getByText(name), { key: "Enter" })).toBe(
        true,
      );
    }
    fireEvent.click(screen.getByText("Next vehicle"));
    expect(galleryStep).toHaveBeenCalledOnce();
    fixture.unmount();
    render(
      <header>
        <a href="/search">Search</a>
      </header>,
    );
    expect(
      fireEvent.keyDown(screen.getByText("Search"), { key: "Enter" }),
    ).toBe(true);
  });
});
