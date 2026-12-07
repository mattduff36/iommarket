import { extractAutowebListings } from "./html-extract";
import type { ConnectorContext } from "./contract";
import { createWebsiteConnector, normalizeWebsiteVehicle } from "./website-source";
import type { CanonicalVehicle, SourceListResult } from "../types";

const base = createWebsiteConnector({
  key: "autoweb",
  detect({ url, html, requestUrls }) {
    const haystack = [url, html, ...(requestUrls ?? [])].join("\n").toLowerCase();
    return haystack.includes("autoweb");
  },
  requestMatch: (requestUrl) => /autoweb|stock|vehicle/i.test(requestUrl),
  extractHtml: extractAutowebListings,
});

const MAX_PAGES = 20;

function readStockPage(html: string, origin: string, page: number) {
  const cards = extractAutowebListings(html, origin);
  const markers = [...html.matchAll(/class="page-count">\s*Page\s*<strong>(\d+)<\/strong>\s*of\s*<strong>(\d+)<\/strong>/gi)];
  const total = Number(markers[0]?.[2]);
  const nextLinks = [...html.matchAll(/<link\b[^>]*\brel="next"[^>]*>/gi)];
  const next = nextLinks[0]?.[0].match(/\bhref="([^"]+)"/i)?.[1];
  const ids = [...html.matchAll(/\bdata-vehicle-id="(\d+)"/gi)].map(match => match[1]);
  const parsedIds = new Set(cards.map(card => card.sourceVehicleId));
  const expectedNext = `/used-cars/page/${page + 1}`;
  const verified = /<\/html>\s*$/i.test(html) && total >= page && total <= MAX_PAGES
    && markers.every(marker => Number(marker[1]) === page && Number(marker[2]) === total)
    && (page === total ? nextLinks.length === 0 : nextLinks.length === 1 && next === expectedNext)
    && ids.length > 0 && ids.length === new Set(ids).size && cards.length === ids.length
    && ids.every(id => parsedIds.has(id));
  return { cards, ids, total, verified, nextUrl: verified && page < total ? origin + expectedNext : null };
}

export const autowebConnector = {
  ...base,
  async fetchList(context: ConnectorContext): Promise<SourceListResult> {
    const startUrl = context.source.startUrl;
    if (!startUrl) return base.fetchList(context);
    const { fetchPageHtml } = await import("../browse");
    const origin = new URL(startUrl).origin;
    const pages: { url: string; ids: string[] }[] = [];
    const ids = new Set<string>();
    const raw: Record<string, unknown>[] = [];
    let total: number | undefined;
    let complete = false;
    let url: string | null = startUrl;
    try {
      while (url && pages.length < MAX_PAGES) {
        const page = readStockPage(await fetchPageHtml(url, context.fetchImpl), origin, pages.length + 1);
        total ??= page.total;
        pages.push({ url, ids: page.ids });
        const overlaps = page.ids.some(id => ids.has(id));
        for (const card of page.cards) {
          const id = String(card.sourceVehicleId ?? "");
          if (id && ids.has(id)) continue;
          if (id) ids.add(id);
          raw.push(card);
        }
        if (!page.verified || page.total !== total || overlaps) break;
        url = page.nextUrl;
        if (url === null) complete = true;
      }
      // Check that offset pagination did not move vehicles between the pages during traversal.
      if (complete && pages.length > 1) {
        for (const [index, previous] of pages.entries()) {
          const page = readStockPage(await fetchPageHtml(previous.url, context.fetchImpl), origin, index + 1);
          if (!page.verified || page.total !== total || previous.ids.join(",") !== page.ids.join(",")) {
            complete = false;
            break;
          }
        }
      }
    } catch {
      complete = false;
    }
    if (!raw.length) {
      const fallback = await base.fetchList(context);
      return { ...fallback, paginationUncertain: true };
    }
    const vehicles = raw.map(item => normalizeWebsiteVehicle(item, context))
      .filter((item): item is CanonicalVehicle => item != null);
    return {
      dealerKey: context.dealer.key, sourceKey: context.source.key,
      platform: "autoweb", status: "ok", error: null, startUrl,
      pagesFetched: pages.length, advertisedCount: null, rawCount: raw.length,
      paginationUncertain: !complete || vehicles.length !== raw.length,
      vehicles, rawRecords: raw,
    };
  },
};
