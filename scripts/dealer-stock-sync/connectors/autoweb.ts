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
  const advertised = html.replace(/<[^>]*>/g, " ").match(/\b(\d{1,5})\s+(?:vehicles|cars|results)\s+found\b/i);
  const vehicleId = ids.find(id => !parsedIds.has(id));
  const code = !/<\/html>\s*$/i.test(html) ? "truncated"
    : !markers.length || !Number.isFinite(total) || total > MAX_PAGES || total < page ||
      markers.some(m => Number(m[1]) !== page || Number(m[2]) !== total) ? "marker"
    : ids.length !== new Set(ids).size ? "duplicate"
    : !ids.length || cards.length !== ids.length || vehicleId ? "card" : "link";
  const issue = { code, page, ...(vehicleId && { vehicleId }) };
  return { cards, ids, total, verified, issue, advertised: advertised ? Number(advertised[1]) : null, nextUrl: verified && page < total ? origin + expectedNext : null };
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
    let advertised: number | null = null;
    let issue: SourceListResult["paginationIssue"];
    let reading = 1;
    let url: string | null = startUrl;
    try {
      while (url && pages.length < MAX_PAGES) {
        reading = pages.length + 1;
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
        advertised ??= page.advertised;
        if (!page.verified || page.total !== total || overlaps ||
          (page.advertised != null && page.advertised !== advertised)) {
          issue = !page.verified ? page.issue : { code: overlaps ? "overlap" : "total", page: reading };
          break;
        }
        url = page.nextUrl;
        if (url === null) complete = true;
      }
      // Check that offset pagination did not move vehicles between the pages during traversal.
      if (complete && pages.length > 1) {
        for (const [index, previous] of pages.entries()) {
          reading = index + 1;
          const page = readStockPage(await fetchPageHtml(previous.url, context.fetchImpl), origin, index + 1);
          if (!page.verified || page.total !== total || (page.advertised != null && page.advertised !== advertised) ||
            previous.ids.length !== page.ids.length || !page.ids.every(id => previous.ids.includes(id))) {
            issue = !page.verified ? page.issue : { code: "changed", page: reading };
            complete = false;
            break;
          }
        }
      }
    } catch {
      issue = { code: "fetch", page: reading };
      complete = false;
    }
    if (!raw.length) {
      const fallback = await base.fetchList(context);
      return { ...fallback, paginationUncertain: true, paginationIssue: issue };
    }
    const vehicles = raw.map(item => normalizeWebsiteVehicle(item, context))
      .filter((item): item is CanonicalVehicle => item != null);
    if (!issue && advertised != null && advertised !== vehicles.length) issue = { code: "total", page: reading };
    if (!issue && vehicles.length !== raw.length) issue = { code: "normalize", page: reading };
    return {
      dealerKey: context.dealer.key, sourceKey: context.source.key,
      platform: "autoweb", status: "ok", error: null, startUrl,
      pagesFetched: pages.length, advertisedCount: advertised != null && advertised >= vehicles.length ? advertised : null,
      rawCount: vehicles.length, paginationIssue: issue,
      paginationUncertain: !complete || Boolean(issue),
      vehicles, rawRecords: raw,
    };
  },
};
