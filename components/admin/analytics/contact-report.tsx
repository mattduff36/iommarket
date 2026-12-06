import { AnalyticsPanel } from "./analytics-panel";
import { loadContactReport, phoneRevealRate, type ContactCounts } from "@/lib/analytics/contact-report";
import { londonDate } from "@/lib/analytics/london-date";

function Counts({ rows, heading }: { rows: ContactCounts[]; heading: string }) {
  return <div className="overflow-x-auto"><table className="w-full text-left text-sm">
    <caption className="py-2 text-left font-semibold">{heading}</caption>
    <thead><tr>{["Cohort", "Eligible visits", "Reveals", "Reveal rate", "Dialler taps", "Contact opens", "Submissions"].map(label =>
      <th className="px-2 py-1" key={label} scope="col">{label}</th>)}</tr></thead>
    <tbody>{rows.map((row, index) => <tr className="border-t border-border" key={index}>
      <th scope="row" className="p-2">{row.label}</th>
      {[row.eligible, row.revealed, phoneRevealRate(row.eligible, row.revealed), row.tapped, row.opened, row.submitted].map((value, i) =>
        <td className="p-2 tabular-nums" key={i}>{value}</td>)}
    </tr>)}</tbody></table></div>;
}

export function ContactReport({ report, until }: { report: Awaited<ReturnType<typeof loadContactReport>>; until: Date }) {
  const { first, rows } = report;
  const covered = first && first < until;
  const total = rows.find(row => row.bucket === "all");
  return <AnalyticsPanel id="contact-heading" title="Seller contact" className="mb-6">
    <div className="space-y-3">
      {covered && total ? <>
        <p><strong>Phone reveal rate {phoneRevealRate(total.eligible, total.revealed)}</strong> · {total.revealed} of {total.eligible} eligible visits</p>
        <Counts rows={[total, ...rows.filter(r => r.bucket === "seller")]} heading="Contact by seller type" />
        <details><summary className="cursor-pointer">Daily trend and top listings</summary>
          <Counts rows={rows.filter(r => r.bucket === "day").sort((a,b) => a.label.localeCompare(b.label))} heading="By visit date" />
          <Counts rows={rows.filter(r => r.bucket === "listing").sort((a,b) => b.eligible - a.eligible || b.revealed - a.revealed)} heading="Top listings by eligible visits" />
        </details>
      </> : <p>Phone reveal rate — · No measured visits for this period.</p>}
      <p className="text-sm text-text-secondary">{first ? `Coverage begins with the first measured visit on ${londonDate(first)}.` : "Coverage begins with the first measured visit."} Each listing visit spans 24 hours from its first view. Only visits with analytics permission at that first view are included. Anonymous visits use a listing-specific address hash, so people sharing an address can count as one visit.</p>
      <p className="text-sm text-text-secondary">Eligible visits offered Call. Reveals count visits where the number was supplied. Dialler taps count visits where someone activated the phone link. Contact opens include opening the sign-in prompt. Submissions count visits with an accepted message. Each action counts once per visit, on the visit’s start date.</p>
    </div>
  </AnalyticsPanel>;
}
