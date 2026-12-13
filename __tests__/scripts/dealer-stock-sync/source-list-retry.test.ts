/* @vitest-environment node */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDealer } from "@/scripts/dealer-stock-sync/registry";
const mocks = vi.hoisted(() => ({ list: vi.fn(), details: vi.fn(), wait: vi.fn(async () => {}) }));
vi.mock("@/scripts/dealer-stock-sync/connectors/detect", () => ({ getConnector: () => ({ fetchList: mocks.list, fetchDetails: mocks.details }) }));
vi.mock("@/scripts/dealer-stock-sync/rate-limit", () => ({ sleep: mocks.wait }));
import { runDealerPipeline } from "@/scripts/dealer-stock-sync/pipeline";
describe("rendered list retries", () => {
  beforeEach(() => vi.clearAllMocks());
  it.each([false, true])("rechecks a Manx inventory once and preserves uncertainty on repeat failure (%s)", async (stillUncertain) => {
    const dealer = getDealer("manx-car-warehouse");
    const source = dealer.sources[0];
    const resultFor = (paginationUncertain: boolean) => ({
      dealerKey: dealer.key, sourceKey: source.key, platform: source.connectorKey,
      status: "ok", error: null, startUrl: source.startUrl, pagesFetched: 2,
      advertisedCount: 21, rawCount: 21, vehicles: [], detailMissing: 0, paginationUncertain,
    });
    mocks.list.mockReset().mockResolvedValueOnce(resultFor(true)).mockResolvedValueOnce(resultFor(stillUncertain));
    const result = await runDealerPipeline(dealer, { delayMs: 0 });
    expect(mocks.list).toHaveBeenCalledTimes(2);
    expect(mocks.wait).toHaveBeenCalledWith(1000);
    expect(result.sourceResults[0].paginationUncertain).toBe(stillUncertain);
  });
  it("retries empty rendered pages twice then continues to the next source", async () => {
    const dealer = getDealer("mikes-motors");
    mocks.list.mockImplementation(async ({ source }) => ({ dealerKey: dealer.key, sourceKey: source.key,
      platform: source.connectorKey, status: source.key === "used-cars" ? "failed" : "ok",
      error: source.key === "used-cars" ? "No structured public stock records found" : null,
      startUrl: source.startUrl, pagesFetched: 1, advertisedCount: null, rawCount: 0, vehicles: [],
      detailMissing: 0, paginationUncertain: false }));
    const result = await runDealerPipeline(dealer, { delayMs: 0 });
    expect(mocks.list.mock.calls.filter(([context]) => context.source.key === "used-cars")).toHaveLength(3);
    expect(result.sourceResults.map(s => s.status)).toEqual(["failed", "ok", "ok"]);
    expect(mocks.list).toHaveBeenCalledTimes(5);
  });
});
