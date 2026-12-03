"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  Toast,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastTitle,
  ToastViewport,
} from "@/components/ui/toast";
import "./active-offer-navigation.css";

const billingPath = "/dealer/billing-offer";
const controls = [
  "a[href]",
  "button",
  "input:not([type=hidden])",
  "select",
  "textarea",
  "summary",
  "[role=button]",
  "[role=link]",
  "[role=menuitem]",
  "[role=menuitemcheckbox]",
  "[role=menuitemradio]",
  "[role=checkbox]",
  "[role=radio]",
  "[role=switch]",
  "[role=combobox]",
  "[role=option]",
  "[role=tab]",
  "[contenteditable=true]",
  "[aria-haspopup]",
  "[tabindex]:not([tabindex='-1'])",
].join(",");
const systemControls = "[data-billing-system-control]";

function allowedAnchor(anchor: HTMLAnchorElement, panel: HTMLElement) {
  const target = new URL(anchor.href, window.location.href);
  if (panel.contains(anchor) && target.protocol === "mailto:" && target.pathname === "hello@itrader.im") return true;
  // Same-page fragments (e.g. the accessibility skip link) don't leave setup.
  if (
    anchor.hash &&
    target.origin === location.origin &&
    target.pathname === location.pathname &&
    target.search === location.search
  )
    return true;
  return (
    panel.contains(anchor) &&
    target.origin === location.origin &&
    target.pathname === billingPath &&
    (target.search === "" || target.search === "?checkout=1")
  );
}

export function ActiveOfferNavigation({ children }: { children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const container = panel.current;
    if (!container) return;
    let lastNotice = -Infinity;
    const modified = new Map<HTMLElement, string | null>();

    function blocked(control: HTMLElement) {
      if (control instanceof HTMLAnchorElement)
        return !allowedAnchor(control, container!);
      return !container!.contains(control) && !control.closest(systemControls);
    }
    function restore(control: HTMLElement, previous: string | null) {
      control.removeAttribute("data-offer-navigation-locked");
      if (control.getAttribute("aria-disabled") !== "true") return;
      if (previous === null) control.removeAttribute("aria-disabled");
      else control.setAttribute("aria-disabled", previous);
    }
    function sync() {
      for (const [control, original] of modified) {
        if (
          !control.isConnected ||
          !blocked(control) ||
          !control.matches(controls)
        ) {
          restore(control, original);
          modified.delete(control);
        }
      }
      for (const control of document.querySelectorAll<HTMLElement>(controls)) {
        if (!blocked(control) || modified.has(control)) continue;
        modified.set(control, control.getAttribute("aria-disabled"));
        control.setAttribute("aria-disabled", "true");
        control.setAttribute("data-offer-navigation-locked", "");
      }
    }
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        "href",
        "role",
        "tabindex",
        "aria-haspopup",
        "contenteditable",
      ],
    });

    function intercept(event: Event) {
      if (!(event.target instanceof Element)) return;
      const target = event.target;
      const control = target.closest<HTMLElement>(
        event.type === "submit" ? "form" : controls,
      );
      if (!control || !blocked(control)) return;
      const anchor = control instanceof HTMLAnchorElement;
      if (event instanceof KeyboardEvent) {
        const menuButton = target.closest("[aria-haspopup]");
        const editing =
          control.matches("input,textarea,select,[contenteditable=true]") &&
          !["Tab", "Escape"].includes(event.key);
        if (
          !editing &&
          !["Enter", " "].includes(event.key) &&
          !(menuButton && ["ArrowDown", "ArrowUp"].includes(event.key))
        )
          return;
      }
      // Leave ordinary pointer movement on stock links available for carousel swiping.
      if (
        anchor &&
        (event.type === "pointerdown" || event.type === "mousedown") &&
        event instanceof MouseEvent &&
        event.button === 0 &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.shiftKey &&
        !event.altKey
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const now = performance.now();
      if (now - lastNotice > 350) {
        lastNotice = now;
        setAttempt((value) => value + 1);
        setOpen(true);
      }
    }
    // Radix opens menu triggers on pointerdown; links also support middle-click,
    // keyboard activation and the native context menu, independently of React.
    const events = [
      "click",
      "auxclick",
      "contextmenu",
      "dragstart",
      "pointerdown",
      "mousedown",
      "keydown",
      "submit",
      "beforeinput",
      "change",
    ];
    for (const type of events) window.addEventListener(type, intercept, true);
    return () => {
      observer.disconnect();
      for (const [control, original] of modified) restore(control, original);
      for (const type of events)
        window.removeEventListener(type, intercept, true);
    };
  }, []);

  return (
    <ToastProvider duration={5000} label="Membership setup">
      <div ref={panel}>{children}</div>
      <Toast
        data-billing-system-control=""
        key={attempt}
        open={open}
        onOpenChange={setOpen}
      >
        <div className="space-y-1 pr-5">
          <ToastTitle>Finish setting up your membership</ToastTitle>
          <ToastDescription>
            You can explore iTrader after you complete checkout.
          </ToastDescription>
        </div>
        <ToastClose aria-label="Dismiss notification" />
      </Toast>
      <ToastViewport data-billing-system-control="" />
    </ToastProvider>
  );
}
