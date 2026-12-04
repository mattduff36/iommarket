// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observeFailures } from "@/lib/monitoring/failure-observation";
import { safeRequestDiagnostic } from "@/lib/monitoring/request-diagnostics";
import { safeResourceDiagnostic } from "@/lib/monitoring/resource-diagnostics";

describe("bounded recovery observations", () => {
  let observer: ReturnType<typeof observeFailures>;
  beforeEach(() => { vi.useFakeTimers(); observer = observeFailures(); });
  afterEach(() => {
    observer.stop();
    document.body.replaceChildren();
    history.replaceState(null, "", "/");
    vi.useRealTimers();
  });

  it("matches a decoded visible retry in the same slot and keeps raw photo URLs private", () => {
    document.body.innerHTML = "<div><picture><img></picture></div><div><picture><img></picture></div>";
    const [image, other] = Array.from(document.images);
    for (const img of [image, other]) {
      img.src = "/api/media/listing-photo?imageId=private";
      Object.defineProperty(img, "naturalWidth", { value: 640 });
      img.getClientRects = vi.fn().mockReturnValue([{}]);
    }
    const send = vi.fn();
    observer.photo(image, send);
    observer.load(other);
    image.setAttribute("aria-hidden", "true");
    observer.load(image);
    expect(send).not.toHaveBeenCalled();
    image.removeAttribute("aria-hidden");
    image.src += "&retry=1";
    vi.advanceTimersByTime(16_000);
    expect(send.mock.calls).toEqual([["visible-retry-loaded"]]);
    expect(safeResourceDiagnostic({ elementKind: "img", target: "/api/media/listing-photo",
      photoObservation: send.mock.calls[0][0] })?.photoObservation).toBe("visible-retry-loaded");
  });

  it("records clicks only for the matching destination and distinguishes a URL change", () => {
    const arrived = vi.fn(), unclicked = vi.fn(), clicked = vi.fn();
    observer.prefetch("/listings/first?_rsc=a", arrived);
    observer.prefetch("/listings/other", unclicked);
    observer.prefetch("/dealers", clicked);
    const link = document.createElement("a");
    document.body.appendChild(link);
    link.addEventListener("click", event => event.preventDefault());
    for (const href of ["/dealers", "/listings/first"]) { link.href = href; link.click(); }
    history.pushState(null, "", "/listings/first");
    vi.advanceTimersByTime(15_000);
    expect(arrived.mock.calls).toEqual([["destination-url-observed"]]);
    expect(unclicked.mock.calls).toEqual([["no-click-observed"]]);
    expect(clicked.mock.calls).toEqual([["clicked"]]);
    const request = { at: 1, method: "GET", target: "/:segment", status: 500, durationMs: 1, outcome: "http-error",
      requestKind: "prefetch", navigationObservation: arrived.mock.calls[0][0] };
    expect(safeRequestDiagnostic(request)?.navigationObservation).toBe("destination-url-observed");
    expect(safeRequestDiagnostic({ ...request, navigationObservation: "private" })?.navigationObservation).toBeUndefined();
  });

  it("flushes on departure and discards repeated timer callbacks", () => {
    const send = vi.fn();
    observer.prefetch("/search", send);
    window.dispatchEvent(new Event("pagehide"));
    vi.runAllTimers();
    expect(send.mock.calls).toEqual([["no-click-observed"]]);
  });
});
