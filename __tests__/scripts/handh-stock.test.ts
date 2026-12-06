import { expect, it } from "vitest";
import { getDealer } from "@/scripts/dealer-stock-sync/registry";
import { handhCards, handhConnector } from "@/scripts/dealer-stock-sync/connectors/handh";

it("collects separately identified new and used stock and retains a complete new-bike card on a missing detail page", async () => {
  const dealer = getDealer("handh-motorcycles");
  expect(dealer.sources.map(source => source.key)).toEqual(["used-motorcycles", "new-motorcycles"]);
  for (const source of dealer.sources) {
    const context = { dealer, source, fetchImpl: async () => new Response(null, { status: 404 }) };
    const card = '<a href="/' + source.key + '/sr16" class="card-body"><div data-bg="/uploads/sr.webp"><span>2026</span></div><div class="sectionTitle">SR16</div><span class="price ">&pound;0</span></a>';
    const vehicles = handhCards(card, [{ title: "SR16", "brand:label": "Voge" }], context);
    const isNew = source.key === "new-motorcycles";
    expect(vehicles[0]).toMatchObject({ condition: isNew ? "NEW" : "USED", sourceVehicleId: isNew ? "new-motorcycles/sr16" : "sr16", isPoa: true, pricePence: null });
    expect(await handhConnector.fetchDetails!(context, vehicles)).toMatchObject({ vehicles, detailMissing: isNew ? 0 : 1 });
  }
});
