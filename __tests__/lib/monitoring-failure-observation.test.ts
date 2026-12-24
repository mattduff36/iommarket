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
      img.src = "/api/media/listing-photo?imageId=private&w=1600";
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
    image.src = image.src.replace("1600", "640") + "&retry=2";
    vi.advanceTimersByTime(16_000);
    expect(send.mock.calls).toEqual([["visible-retry-loaded"]]);
    expect(safeResourceDiagnostic({ elementKind: "img", target: "/api/media/listing-photo",
      photoObservation: send.mock.calls[0][0] })?.photoObservation).toBe("visible-retry-loaded");
  });

  it.each([
    ["same photo", "visible-thumbnail-loaded"], ["different slot", "no-visible-retry-observed"],
    ["different photo", "no-visible-retry-observed"], ["different source", "no-visible-retry-observed"],
    ["hidden", "no-visible-retry-observed"], ["offscreen", "no-visible-retry-observed"],
    ["not loaded", "no-visible-retry-observed"], ["original recovered", "visible-retry-loaded"],
  ])("records only a visible decoded fallback for the same photo (%s)", (scenario, expected) => {
    document.body.innerHTML = '<div><picture><img></picture><picture><img data-photo-fallback="thumbnail"></picture></div><div></div>';
    const [original, thumbnail] = Array.from(document.images);
    original.src = "/api/media/listing-photo?imageId=private-id&source=listing&w=1280";
    thumbnail.src = "/api/media/listing-photo?imageId=private-id&w=320";
    if (scenario === "different photo") thumbnail.src = thumbnail.src.replace("private-id", "other-id");
    if (scenario === "different source") thumbnail.src += "&source=revision";
    if (scenario === "different slot") document.body.lastElementChild!.append(thumbnail.parentElement!);
    Object.defineProperty(thumbnail, "complete", { value: true });
    Object.defineProperty(thumbnail, "naturalWidth", { value: scenario === "not loaded" ? 0 : 320 });
    thumbnail.checkVisibility = () => scenario !== "hidden";
    thumbnail.getBoundingClientRect = () => new DOMRect(0, scenario === "offscreen" ? 10000 : 0, 320, 160);
    const send = vi.fn();
    observer.photo(original, send);
    observer.load(thumbnail);
    expect(send).not.toHaveBeenCalled();
    if (scenario === "original recovered") {
      Object.defineProperty(original, "naturalWidth", { value: 1280 });
      original.getClientRects = vi.fn().mockReturnValue([{}]);
      observer.load(original);
    }
    vi.advanceTimersByTime(15000);
    expect(send.mock.calls).toEqual([[expected]]);
    expect(safeResourceDiagnostic({ elementKind: "img", target: "/api/media/listing-photo",
      photoObservation: expected })?.photoObservation).toBe(expected);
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

  it.each(["pagehide", "document hidden", "listener stopped"])(
    "distinguishes a shortened photo observation from a timed-out one (%s)", interruption => {
      document.body.innerHTML = "<div><picture><img></picture></div>";
      const image = document.images[0];
      image.src = "/api/media/listing-photo?imageId=fixture";
      const send = vi.fn();
      observer.photo(image, send);
      vi.advanceTimersByTime(2_000);
      expect(send).not.toHaveBeenCalled();

      if (interruption === "pagehide") window.dispatchEvent(new Event("pagehide"));
      else if (interruption === "listener stopped") observer.stop();
      else {
        const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        try { document.dispatchEvent(new Event("visibilitychange")); }
        finally { visibility.mockRestore(); }
      }

      vi.advanceTimersByTime(15_000);
      expect(send.mock.calls).toEqual([["photo-observation-interrupted"]]);
      const evidence = { elementKind: "img", target: "/api/media/listing-photo", photoObservation: send.mock.calls[0][0] };
      expect(safeResourceDiagnostic(evidence)?.photoObservation).toBe("photo-observation-interrupted");
      expect(safeResourceDiagnostic({ ...evidence, elementKind: "video" })?.photoObservation).toBeUndefined();
    },
  );

  it("flushes on departure and discards repeated timer callbacks", () => {
    const send = vi.fn();
    observer.prefetch("/search", send);
    window.dispatchEvent(new Event("pagehide"));
    vi.runAllTimers();
    expect(send.mock.calls).toEqual([["no-click-observed"]]);
  });
});
