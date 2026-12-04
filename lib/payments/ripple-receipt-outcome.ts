import { db } from "@/lib/db";

type MonitoringReceiptEvent = { id: string; source: string; action: string | null; tags: unknown };

/** Join only receipts named by the server's verified-webhook processor. */
export async function currentRippleReceiptOutcomes(events: MonitoringReceiptEvent[]) {
  const receiptForEvent = new Map<string, string>();
  for (const event of events) {
    if (event.source !== "WEBHOOK" || event.action !== "processRippleInboxRecord") continue;
    const tags = event.tags;
    if (!tags || typeof tags !== "object" || !("inboxId" in tags)) continue;
    if (typeof tags.inboxId === "string" && /^c[a-z0-9]{20,40}$/.test(tags.inboxId)) {
      receiptForEvent.set(event.id, tags.inboxId);
    }
  }

  const outcomes = new Map<string, string>();
  if (!receiptForEvent.size) return outcomes;
  const rows = await db.paymentWebhookInbox.findMany({
    where: { id: { in: [...new Set(receiptForEvent.values())] } },
    select: { id: true, status: true, attemptCount: true, lastErrorCode: true },
  });
  const labels = new Map(rows.map(row => {
    const attempts = `${row.attemptCount} ${row.attemptCount === 1 ? "attempt" : "attempts"}`;
    const reason = row.lastErrorCode ? ` · ${row.lastErrorCode}` : "";
    return [row.id, `${row.status} · ${attempts}${reason}`];
  }));
  for (const [eventId, receiptId] of receiptForEvent) {
    outcomes.set(eventId, labels.get(receiptId) ?? "Receipt unavailable");
  }
  return outcomes;
}
