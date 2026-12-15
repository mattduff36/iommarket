import { partialReview, type PartialReview } from "@/lib/dealer-stock-sync/partial-review";

const reasons: Record<PartialReview["code"], string> = {
  marker: "Page count could not be verified", link: "Unexpected next page link",
  truncated: "Page was cut short", duplicate: "Repeated vehicle on the page",
  card: "Vehicle details could not be read", overlap: "Vehicle appeared on multiple pages",
  total: "Stock totals did not agree", changed: "Stock changed during verification",
  fetch: "Could not load the page", normalize: "Vehicle information was incomplete",
  legacy: "Update the stock worker to verify all pages", unknown: "The worker could not confirm every page",
};
const pounds = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });

export function PartialStockReview({ plan }: { plan: unknown }) {
  const result = partialReview.safeParse(plan && typeof plan === "object" && "partialReview" in plan ? plan.partialReview : null);
  if (!result.success) return null;
  const { code, page, attempts, vehicleId, rows } = result.data;
  return <section className="max-h-64 shrink-0 overflow-auto rounded-lg border border-border p-4 text-sm">
    <h3 className="font-semibold">Incomplete stock check</h3>
    <p>{reasons[code]}{!["unknown", "legacy"].includes(code) && ` on page ${page}`}{vehicleId && ` (vehicle ${vehicleId})`}.{attempts && ` Attempts made ${attempts}.`}</p>
    <p>No listings changed. Run a complete check before applying any changes.</p>
    {rows.length > 0 && <ul className="mt-2 divide-y divide-border">{rows.map((row, i) =>
      <li key={i} className="py-2">{row.title} · {row.previous == null ? "New vehicle" : `Price change from ${pounds.format(row.previous / 100)} to`} {pounds.format(row.current / 100)}</li>)}</ul>}
  </section>;
}
