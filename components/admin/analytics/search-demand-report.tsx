import { AnalyticsPanel } from "./analytics-panel";
import type { DemandRow } from "@/lib/analytics/search-demand-report";

function criteriaLabel(criteria: Record<string,string>) {
  return Object.entries(criteria).map(([key,value]) => {
    if (key === "term") return value;
    const label = key.replace(/([A-Z])/g, " $1").toLowerCase();
    return label[0].toUpperCase() + label.slice(1) + " " + value;
  }).join(" · ") || "All vehicles";
}
function DemandTable({ heading, rows }: { heading: string; rows: DemandRow[] }) {
  return <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-sm">
    <caption className="py-2 text-left font-semibold">{heading}</caption>
    <thead><tr>{["Search", "Submissions", "Without results", "Average results"].map(label => <th className="p-2" scope="col" key={label}>{label}</th>)}</tr></thead>
    <tbody>{rows.map(row => <tr key={JSON.stringify(row.criteria)} className="border-t border-border">
      <th className="p-2" scope="row">{criteriaLabel(row.criteria)}</th><td className="p-2">{row.searches}</td>
      <td className="p-2">{row.empty}</td><td className="p-2">{Number((row.matches / row.searches).toFixed(1))}</td>
    </tr>)}</tbody>
  </table></div>;
}
export function SearchDemandReport({ rows }: { rows: DemandRow[] }) {
  const total = rows.find(r => r.bucket === "total");
  const by = (bucket: DemandRow["bucket"]) => rows.filter(r => r.bucket === bucket)
    .sort((a,b) => (bucket === "unmatched" ? b.empty - a.empty : 0) || b.searches - a.searches || criteriaLabel(a.criteria).localeCompare(criteriaLabel(b.criteria)));
  return <AnalyticsPanel id="search-demand" title="Search demand" className="mb-6">
    {total?.searches ? <>
      <p>{total.searches} deliberate searches · {total.empty} without results</p>
      {by("term").length > 0 && <DemandTable heading="Popular typed terms" rows={by("term")} />}
      <DemandTable heading="Popular searches and filters" rows={by("popular")} />
      {total.empty > 0 && <DemandTable heading="Searches that returned no listings" rows={by("unmatched")} />}
    </> : <p>No measured search submissions in this period.</p>}
    <p className="mt-2 text-sm text-text-secondary">Counts searches and committed filter changes with analytics permission. Results are counted when listings are shown. Unrecognised text is grouped as Other search text. Refreshes and additional result pages are excluded.</p>
  </AnalyticsPanel>;
}
