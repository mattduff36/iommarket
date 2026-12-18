"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { noticeLabels, type NoticeRow } from "@/lib/dealers/billing/notice-types";
import { formatIsleOfManDateTime } from "@/lib/dealers/onboarding/campaign-window";

export function DealerNoticePreview({ rows }: { rows: NoticeRow[] }) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const visible = rows.filter(
    (row) => (!kind || row.kind === kind) && row.dealer.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <section aria-label="Notice preview" className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h3 className="font-heading text-lg font-semibold">Notification preview</h3>
          <p className="mt-1 text-sm text-text-secondary">
            Read only. No email is sent from this page. Past reminders are excluded.
          </p>
        </div>
        <span className="rounded-full border border-border px-3 py-1 text-sm">
          {visible.length} notices
        </span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          label="Find dealer"
          placeholder="Search dealer names"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label className="grid gap-1 text-sm">
          Notice type
          <select
            className="rounded-md border border-border bg-surface-elevated px-3 py-2"
            value={kind}
            onChange={(e) => setKind(e.target.value)}
          >
            <option value="">All notices</option>
            {Object.entries(noticeLabels).map(([key, title]) => (
              <option key={key} value={key}>
                {title}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!visible.length && (
        <p className="text-sm text-text-secondary">No eligible notices match this selection.</p>
      )}
      <div className="divide-y divide-border rounded-lg border border-border">
        {visible.map((row) => (
          <details key={row.key} className="group p-4 text-sm">
            <summary className="cursor-pointer">
              <span className="ml-2 font-semibold">{row.dealer}</span>
              <span className="ml-3 text-text-secondary">{noticeLabels[row.kind]}</span>
              <span className="ml-3 inline-block text-text-secondary">
                {formatIsleOfManDateTime(new Date(row.at))}
              </span>
              <span className="ml-3 inline-block rounded-full border border-border px-2 text-xs text-brand-blue">
                {row.status}
              </span>
            </summary>
            <div className="mt-3 grid gap-3 rounded-md bg-surface-elevated p-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="min-w-0 break-all">
                  <p className="text-xs text-text-secondary">Recipient</p>
                  {row.recipient}
                </div>
                <div>
                  <p className="text-xs text-text-secondary">First payment</p>
                  {row.first}
                </div>
                <div>
                  <p className="text-xs text-text-secondary">Next step</p>
                  {row.link}
                </div>
              </div>
              <p className="border-t border-border pt-3">{row.text}</p>
            </div>
          </details>
        ))}
      </div>
    </section>
  );
}
