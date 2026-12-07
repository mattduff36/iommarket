import { AnalyticsPanel } from "./analytics-panel";
import { phoneRevealRate } from "@/lib/analytics/contact-report";
import { londonDate } from "@/lib/analytics/london-date";
import type { loadDealerMonth } from "@/lib/analytics/dealer-month";

export function DealerMonthReport({ report, range }: { report: Awaited<ReturnType<typeof loadDealerMonth>>; range: string }) {
  const { month, first, until, since, rows } = report;
  return <AnalyticsPanel id="dealer-contact" title="Monthly dealer contact" className="mb-6">
    <form action="#dealer-contact" className="mb-4 flex items-end gap-3">
      <input type="hidden" name="range" value={range} />
      <label>Calendar month <input className="rounded border border-border bg-surface p-1" name="month" type="month" defaultValue={month} max={report.current} required /></label>
      <label>Dealer <select name="dealer" defaultValue={report.selected ?? ""} className="rounded border border-border bg-surface p-1">
        <option value="">All dealers</option>{report.dealers.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
      </select></label>
      <button type="submit" className="underline">Show month</button>
    </form>
    <p className="mb-3 text-sm">{first ? `First recorded dealer visit on ${londonDate(first)}. ` : "Awaiting the first measured dealer visit. "}
      {first && first >= until ? "This month predates coverage." : first && first > since ? "This month has partial coverage." : ""}
      {month === report.current ? " The current month includes today so far." : ""} Visits are grouped by dealer and the Europe/London date of the first view.</p>
    {rows.length ? <div className="overflow-x-auto"><table className="w-full text-left text-sm">
      <thead><tr>{["Dealer", "Visits", "Offered Call", "Reveals", "Reveal rate", "Dialler taps", "Contact opens", "Messages"].map(h => <th className="p-2" scope="col" key={h}>{h}</th>)}</tr></thead>
      <tbody>{rows.map(r => <tr className="border-t border-border" key={r.dealerId}><th className="p-2" scope="row">{r.label}</th>
        {[r.visits,r.eligible,r.revealed,phoneRevealRate(r.eligible,r.revealed),r.tapped,r.opened,r.submitted].map((v,i) => <td className="p-2" key={i}>{v}</td>)}</tr>)}</tbody>
    </table></div> : <p>{report.selected && !report.dealers.some(d => d.id === report.selected) ? "Dealer unavailable." : first && first < until ? "0 measured dealer visits in the covered part of this month." : "No dealer measurements available for this month."}</p>}
    <p className="mt-2 text-sm text-text-secondary">Includes visits with analytics permission. Each contact action counts once per visit. A dialler tap records opening the phone link.</p>
  </AnalyticsPanel>;
}
