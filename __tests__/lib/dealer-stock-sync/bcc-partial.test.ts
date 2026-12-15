import { describe, expect, it, vi } from "vitest";
import { partialRows, partialReview } from "@/lib/dealer-stock-sync/partial-review";
import { persistFailedScrape } from "@/lib/dealer-stock-sync/persist-report";
import type { InventoryVehicle, PlanAction } from "@/lib/dealer-stock-sync/types";

const car = { sourceIdentityKey: "id", title: "Fiat 500", importable: true, availability: "available",
  isPoa: false, pricePence: 123400 } as InventoryVehicle;
const action = (kind: string) => ({ kind, sourceIdentityKey: "id",
  changes: [{ field: "price", before: 125000, after: 123400 }] }) as PlanAction;

describe("BCC incomplete stock reports", () => {
  it("projects only new vehicles and price observations", () => {
    expect(partialRows(["create", "update", "conflict", "blocked", "missing_once", "unpublish"].map(action), [car]))
      .toEqual([{ title: car.title, previous: null, current: 123400 }, { title: car.title, previous: 125000, current: 123400 }]);
  });
  it.each([{ isPoa: true }, { availability: "sold" }, { availability: "reserved" }, { importable: false },
    { pricePence: null }, { pricePence: 0 }])("omits unsuitable listings %j", change => {
    expect(partialRows([action("create"), action("update")], [{ ...car, ...change } as InventoryVehicle])).toEqual([]);
  });
  it("rejects hidden actions or arbitrary diagnostic content", () => {
    expect(partialReview.safeParse({ code: "link", page: 1, rows: [], actions: [action("create")] }).success).toBe(false);
    expect(partialReview.safeParse({ code: "link", page: 1, rows: [], vehicleId: "url" }).success).toBe(false);
  });
  it("saves observations on a failed report with no actions, patches or identity upserts", async () => {
    const create = vi.fn().mockResolvedValue({ id: "r", fingerprint: "run" });
    const upsert = vi.fn();
    const review = { code: "card" as const, page: 1, rows: partialRows([action("update")], [car]) };
    await persistFailedScrape({ dealerStockSyncReport: { create, updateMany: vi.fn() },
      dealerStockSourceIdentity: { upsert }, dealerStockSyncAudit: { create: vi.fn() } },
      { jobId: "run", scrapeRunId: "run", dealerId: "d", bindingId: "b", failureReason: "pagination-uncertain", partialReview: review });
    expect(create.mock.calls[0][0].data).toMatchObject({ status: "FAILED", inventoryCount: 0,
      plan: { actions: [], patches: [], partialReview: review } });
    expect(upsert).not.toHaveBeenCalled();
  });
});
