import { describe, expect, it, vi } from "vitest";
import { parseDesktopScrapeSubmission } from "../../../lib/dealer-stock-sync/desktop-inventory";
import { autowebConnector } from "../../../scripts/dealer-stock-sync/connectors/autoweb";
import { desktopScrapeSubmission } from "../../../scripts/dealer-stock-sync/desktop-job-runner";
import { pipelineResultFromSources, runDealerPipeline } from "../../../scripts/dealer-stock-sync/pipeline";
import { getDealer } from "../../../scripts/dealer-stock-sync/registry";

const dealer = getDealer("bcc-cars");
const source = dealer.sources[0];
const start = source.startUrl!;
const second = new URL("/used-cars/page/2", start).href;
function stockPage(page: number, total: number, ids: number[], price = "£7,695") {
  const next = page < total ? `<link href="/used-cars/page/${page + 1}" rel="next">` : "";
  const cards = ids.map(id => `<div class="us-result-grid" data-vehicle-id="${id}">
    <a href="/used/fiat/500/edition/kirk-michael/isle-of-man/${id}" data-title="2019 (19) Fiat 500"></a>
    <div class="Price"><strong>${price}</strong></div></div>`).join("");
  return `<html><head>${next}</head><body><div class="page-count">Page <strong>${page}</strong> of
    <strong>${total}</strong></div>${cards}</body></html>`;
}
const one = stockPage(1, 2, [201, 202]);
const two = stockPage(2, 2, [203]);

async function submit(pages: (string | null)[]) {
  const fetchImpl = vi.fn<typeof fetch>(async () => {
    const body = pages.shift();
    return body ? new Response(body) : new Response("", { status: 404 });
  });
  const startedAt = new Date().toISOString();
  const listed = await autowebConnector.fetchList({ dealer, source, fetchImpl });
  const now = new Date().toISOString();
  const result = pipelineResultFromSources({
    dealer, sourceResults: [{ ...listed, detailMissing: 0 }], scrapeStartedAt: startedAt, scrapeFinishedAt: now,
  });
  const submitted = JSON.parse(JSON.stringify(desktopScrapeSubmission(result)));
  return { result: parseDesktopScrapeSubmission(dealer.key, submitted), fetchImpl };
}

describe("Autoweb pagination through the desktop submission decision", () => {
  it("accepts a stable inventory only after reading and confirming every published page", async () => {
    const { result, fetchImpl } = await submit([one, two, one, two]);
    expect(fetchImpl.mock.calls.map(call => call[0])).toEqual([start, second, start, second]);
    expect(result.reconciled).toHaveLength(3);
    expect(result.canArchive).toBe(true);
  });
  it("counts an explicitly sold card for coverage without treating its struck-out price as live", async () => {
    const sold = stockPage(2, 2, [203], "<del>£7,695</del> sorry now sold");
    const { result, fetchImpl } = await submit([one, sold, one, sold]);
    expect(fetchImpl.mock.calls.map(call => call[0])).toEqual([start, second, start, second]);
    expect(result.canArchive).toBe(true);
    expect(result.reconciled.map(row => row.vehicle).find(row => row.sourceVehicleId === "203")).toMatchObject({
      availability: "sold", pricePence: null,
    });
  });
  it("accepts a reordered page with the same vehicle identities", async () => {
    expect((await submit([one, two, stockPage(1, 2, [202, 201]), two])).result.canArchive).toBe(true);
  });
  it("identifies a skipped card in the submitted diagnostics", async () => {
    const broken = one.replace('class="Price"', 'class="unknown"');
    const { result } = await submit([broken]);
    expect(result.sourceResults[0].paginationIssue).toMatchObject({ code: "card", page: 1, vehicleId: "201" });
  });
  it("rejects a website total larger than the verified set", async () => {
    const html = stockPage(1, 1, [201]).replace("<body>", "<body><p>2 vehicles found</p>");
    const { result } = await submit([html]);
    expect(result.canArchive).toBe(false);
    expect(result.sourceResults[0].paginationIssue?.code).toBe("total");
  });
  it("retries a fresh scan and discards the incomplete snapshot", async () => {
    const sold = "<del>£7,695</del> sorry now sold";
    const pages = [stockPage(1, 2, [201], sold).replace('rel="next"', 'rel="other"'), stockPage(1, 1, [202], sold)];
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(pages.shift()));
    const result = await runDealerPipeline(dealer, { fetchImpl, delayMs: 0 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(result.sourceResults[0].vehicles.map(v => v.sourceVehicleId)).toEqual(["202"]);
    expect(result.sourceResults[0].paginationUncertain).toBe(false);
  });
  it("stops after three retries without granting archive permission", async () => {
    const broken = stockPage(1, 2, [201], "sold").replace('rel="next"', 'rel="other"');
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(broken));
    const result = await runDealerPipeline(dealer, { fetchImpl, delayMs: 0 });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(result.sourceResults[0].paginationIssue).toMatchObject({ code: "link", attempts: 4 });
    expect(result.canArchive).toBe(false);
  }, 10000);
  it("accepts a complete single page", async () => {
    expect((await submit([stockPage(1, 1, [201])])).result.canArchive).toBe(true);
  });
  it.each([
    ["missing next link", [one.replace('rel="next"', 'rel="other"')]],
    ["missing second page", [one, null]],
    ["truncated final page", [one, two.replace("</html>", "")]],
    ["no page-count marker", [one.replace("page-count", "unknown")]],
    ["page cap exceeded", [stockPage(1, 21, [201])]],
    ["repeated page", [one, one]],
    ["overlapping identities", [one, stockPage(2, 2, [202, 203])]],
    ["a struck-out price without a confirmed sold label", [one, stockPage(2, 2, [203], "<del>£7,695</del> not sold")]],
    ["a card the parser skipped", [one, two.replace('class="Price"', 'class="unknown"')]],
    ["changed page count", [one, stockPage(2, 3, [203])]],
    ["changed stock on second read", [one, two, stockPage(1, 2, [204, 202])]],
    ["unexpected final next link", [one, two.replace("</head>", '<link rel="next" href="/used-cars/page/3"></head>')]],
  ] as const)("blocks %s", async (_label, sequence) => {
    const { result } = await submit([...sequence]);
    expect(result.sourceResults[0].paginationUncertain).toBe(true);
    expect(result.canArchive).toBe(false);
  });
});
