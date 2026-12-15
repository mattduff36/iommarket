import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { db } from "@/lib/db";
import { getOnboardingRippleLink } from "@/lib/dealers/billing/ripple-links";
import { reconcileDatedSetup } from "@/lib/payments/reconcile-dated-setup";
import { checkRateLimit, makeRateLimitKey } from "@/lib/rate-limit";
import type { RippleMinimizedPayload } from "@/lib/payments/ripple-contract";

async function reviewSetup(data: FormData) {
  "use server";
  const admin = await requireRole("ADMIN");
  const limit = await checkRateLimit(makeRateLimitKey("dealer-setup-review", admin.id), {
    windowMs: 300_000, maxRequests: 10,
  });
  let confirmed = false;
  if (limit.allowed && !limit.unavailable && data.get("verified") === "on") {
    try {
      const result = await reconcileDatedSetup({
        source: "operator replay", adminId: admin.id, receiptId: String(data.get("receipt")),
        offerId: String(data.get("offer")), email: String(data.get("email")),
        paymentJobRef: String(data.get("job")),
      });
      confirmed = result === "confirmed";
    } catch { /* Leave the case open for investigation. */ }
  }
  redirect("/admin/payments?tab=reconciliation&setup=" + (confirmed ? "confirmed" : "review"));
}

export async function ReceiptExceptions({ outcome }: { outcome?: string }) {
  await requireRole("ADMIN");
  const receipts = await db.paymentWebhookInbox.findMany({
    where: { OR: [
      { status: "FAILED" },
      { status: "QUARANTINED", lastErrorCode: "CHARGE_COLLISION" },
      { status: "QUARANTINED", lastErrorCode: "UNKNOWN_PRODUCT", OR: [
        { packageName: null }, { packageName: { notIn: ["Skip Test", "Webhook Delivery Test"] } },
      ] },
    ] },
    orderBy: { createdAt: "desc" }, take: 50,
  });
  const cases = await Promise.all(receipts.map(async row => {
    const link = getOnboardingRippleLink(row.linkCode);
    const candidates = link && row.eventType === "payment.received" && row.status === "FAILED" &&
      !row.merchantReference && row.customerEmailNorm ? await db.dealerBillingOffer.findMany({
        where: { status: "INVITED", rippleLinkCode: link.code, rippleSignupId: null,
          contact: { equals: row.customerEmailNorm, mode: "insensitive" },
          rippleCheckoutStartedAt: { lt: new Date(Math.floor(+row.eventTimestamp / 1000)*1000+1000) },
          expiresAt: { gt: row.eventTimestamp } },
        take: 2, select: { id: true, dealer: { select: { name: true } } },
      }) : [];
    const candidate = candidates.length === 1 ? candidates[0] : null;
    const payload = row.minimizedPayload as unknown as RippleMinimizedPayload;
    return <li key={row.id} className="space-y-2 border-t py-3">
      <p>{row.eventType} / {row.status === "QUARANTINED" ? "Quarantined" :
        row.eventType === "payment.received" ? "Payment received, confirmation pending" : "Event requires review"}</p>
      <strong>{candidate ? "Possible match · " + candidate.dealer.name : row.packageName || row.eventType}</strong>
      <p>{row.eventTimestamp.toISOString()} · {row.currency?.toUpperCase()} {row.amountPence == null ? "—" : (row.amountPence/100).toFixed(2)}
        {" · "}Reference ending {row.paymentReference?.slice(-4) ?? "unknown"} · {row.lastErrorCode} · {row.attemptCount} attempts</p>
      {candidate && link ? <form action={reviewSetup} className="flex flex-wrap items-center gap-3">
        <input type="hidden" name="receipt" value={row.id} />
        <input type="hidden" name="offer" value={candidate.id} />
        <label>Ripple payment number <input required name="job" pattern="[0-9]{10,30}" className="border p-1" /></label>
        <label>Ripple payer email <input required name="email" type="email" className="border p-1" /></label>
        <label><input type="checkbox" required name="verified" /> I verified this dealer, paid setup, no refund,
          one active {link.tier} signup at £{(link.monthlyPence/100).toFixed(2)} monthly from {payload?.subscription?.next_billing_date} in Ripple.</label>
        <button type="submit" className="underline">Link verified setup</button>
      </form> : <p>{candidates.length > 1 ? "Multiple possible dealers. " : ""}Check Ripple and the checkout history before taking action. Do not request another payment.</p>}
    </li>;
  }));
  return <section className="my-4 space-y-2 text-sm">
    <h2 className="font-semibold">Ripple receipts requiring review</h2>
    {outcome === "review" && <p role="alert">Unable to confirm the setup. Check the evidence before retrying.</p>}
    {outcome === "confirmed" && <p role="status">Dealer setup confirmed.</p>}
    {cases.length ? <ul>{cases}</ul> : <p>No unresolved receipts.</p>}
    {cases.length === 50 && <p>Showing the latest 50 receipts.</p>}
  </section>;
}
