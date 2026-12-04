// Raw comparison keys stay in memory for this document. Only closed outcomes leave it.
export type PhotoObservation = "visible-retry-loaded" | "no-visible-retry-observed";
export type PrefetchObservation = "no-click-observed" | "clicked" | "destination-url-observed";

function navigationKey(raw: string) {
  try {
    const url = new URL(raw, location.href);
    if (url.origin !== location.origin) return;
    url.searchParams.delete("_rsc");
    return url.pathname + url.search;
  } catch { return; }
}

function photoKey(image: HTMLImageElement) {
  try {
    const url = new URL(image.currentSrc || image.src, location.href);
    if (url.origin !== location.origin || url.pathname !== "/api/media/listing-photo"
      || !url.searchParams.has("imageId")) return;
    url.searchParams.delete("retry");
    return url.href;
  } catch { return; }
}

export function observeFailures() {
  const pending = new Set<() => void>();
  const photos = new Map<() => void, { key: string; parent: Element; loaded: boolean }>();
  const navigation = new Map<() => void, { key: string; clicked: boolean }>();
  function observe(send: () => void) {
    const finish = () => {
      clearTimeout(timer);
      pending.delete(finish);
      photos.delete(finish);
      navigation.delete(finish);
      send();
    };
    // Includes both photo backoff intervals (3s and 6s).
    const timer = setTimeout(finish, 15_000);
    pending.add(finish);
    return finish;
  }
  function click(event: MouseEvent) {
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    if (!link || link.hasAttribute("download") || (link.target && link.target !== "_self")) return;
    const key = navigationKey(link.href);
    for (const entry of navigation.values()) if (entry.key === key) entry.clicked = true;
  }
  // React may reveal the decoded retry only after the capture-phase load event.
  function visibleLoad(image: HTMLImageElement, key: string, parent: Element) {
    if (!image.isConnected || image.getAttribute("aria-hidden") === "true" || !image.getClientRects().length
      || photoKey(image) !== key || image.closest("picture")?.parentElement !== parent) return;
    for (const [done, entry] of photos) {
      if (entry.key !== key || entry.parent !== parent) continue;
      entry.loaded = true;
      done();
    }
  }
  function flush() { for (const finish of pending) finish(); }
  function visibility() { if (document.visibilityState === "hidden") flush(); }
  document.addEventListener("click", click, true);
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("pagehide", flush);
  return {
    photo(image: HTMLImageElement, send: (outcome?: PhotoObservation) => void) {
      const key = photoKey(image);
      const parent = image.closest("picture")?.parentElement;
      if (!key || !parent || pending.size >= 20 || document.visibilityState === "hidden") return send();
      const entry = { key, parent, loaded: false };
      const finish = observe(() => send(entry.loaded ? "visible-retry-loaded" : "no-visible-retry-observed"));
      photos.set(finish, entry);
    },
    load(image: HTMLImageElement) {
      if (!photos.size || !image.naturalWidth) return;
      const key = photoKey(image);
      const parent = image.closest("picture")?.parentElement;
      if (!key || !parent) return;
      if (image.getAttribute("aria-hidden") === "true") {
        if ([...photos.values()].some(entry => entry.key === key && entry.parent === parent))
          requestAnimationFrame(() => visibleLoad(image, key, parent));
      } else visibleLoad(image, key, parent);
    },
    prefetch(raw: string, send: (outcome?: PrefetchObservation) => void) {
      const key = navigationKey(raw);
      if (!key || key === navigationKey(location.href) || pending.size >= 20 || document.visibilityState === "hidden") return send();
      const entry = { key, clicked: false };
      const finish = observe(() => send(!entry.clicked ? "no-click-observed"
        : navigationKey(location.href) === key ? "destination-url-observed" : "clicked"));
      navigation.set(finish, entry);
    },
    stop() {
      document.removeEventListener("click", click, true);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", flush);
      flush();
    },
  };
}
