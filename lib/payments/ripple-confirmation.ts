import { db } from "@/lib/db";
import { captureBusinessEvent } from "@/lib/monitoring";
import { isProductionDealerBillingTarget } from "@/lib/dealers/billing/ripple-links";
import { parseRippleReference } from "./ripple-reference";
import { reconcileDatedSetup } from "./reconcile-dated-setup";
import { recoverObservedFeatured } from "./reconcile-hosted-return";

export async function recoverObservedReceipt(job: string) {
  if (!isProductionDealerBillingTarget() || !/^\d{10,30}$/.test(job)) return "review";
  const observations = await db.paymentCheckoutObservation.findMany({
    where: { providerPaymentId: job }, take: 2, include: { attempt: {
      include: { user: { select: { email: true } } },
    } },
  });
  if (observations.length !== 1) return "review";
  const { attempt } = observations[0];
  if (attempt.environment !== "production") return "review";
  if (attempt.kind === "FEATURED_UPGRADE") return recoverObservedFeatured(attempt.id, job);
  if (attempt.kind !== "DEALER_SUBSCRIPTION" || !attempt.dealerId) return "review";
  const claims = parseRippleReference(attempt.merchantReference, attempt.productCode);
  if (claims?.purpose !== "dealer_onboarding") return "review";
  return reconcileDatedSetup({
    source: "scheduled recovery", offerId: claims.targetId, attemptId: attempt.id,
    dealerId: attempt.dealerId, userId: attempt.userId, email: attempt.user.email,
    paymentJobRef: job, merchantReference: attempt.merchantReference, productCode: attempt.productCode,
  });
}

export async function checkRippleConfirmations(now = new Date()) {
  const counts = { confirmed: 0, exceptions: 0, errors: 0 };
  if (!isProductionDealerBillingTarget()) return counts;
  // Select only receipts with new evidence or a due alert. Old unresolved cases
  // stay visible to administrators without occupying every subsequent batch.
  const rows = await db.$queryRaw<{id:string; paymentReference:string|null; createdAt:Date; observed:boolean; alert:boolean}[]>`
    WITH pending AS (
      SELECT i.id, i."paymentReference", i."createdAt",
        (i."lastErrorCode" IN ('MISSING_REFERENCE','SETUP_REFERENCE_REQUIRED')
          AND i."createdAt" >= ${new Date(+now - 35*60_000)}
          AND i."createdAt" <= ${new Date(+now - 30_000)}
          AND EXISTS (SELECT 1 FROM "PaymentCheckoutObservation" o
            WHERE o."providerPaymentId" = i."paymentReference")) AS observed
      FROM "PaymentWebhookInbox" i WHERE i.status = 'FAILED'
        OR (i.status = 'QUARANTINED' AND i."lastErrorCode" = 'CHARGE_COLLISION')
    ), due AS (
    SELECT p.*, (
      p."createdAt" <= ${new Date(+now - 5*60_000)} AND NOT EXISTS (
        SELECT 1 FROM "MonitoringEvent" m WHERE m."dedupeKey" =
          'ripple-confirm:' || p.id || CASE WHEN p."createdAt" <= ${new Date(+now - 30*60_000)}
          THEN ':30' ELSE ':5' END)) AS alert FROM pending p)
    SELECT * FROM due WHERE alert OR observed ORDER BY alert DESC, "createdAt" ASC LIMIT 50`;
  for (const row of rows) {
    if (row.observed && row.paymentReference) {
      try {
        if (await recoverObservedReceipt(row.paymentReference) === "confirmed") {
          counts.confirmed++;
          continue;
        }
      } catch { counts.errors++; }
    }
    const age = +now - +row.createdAt;
    if (!row.alert || age < 5*60_000) continue;
    const urgent = age >= 30*60_000;
    if (!await db.paymentWebhookInbox.count({ where: { id: row.id, OR: [{status:"FAILED"}, {status:"QUARANTINED", lastErrorCode:"CHARGE_COLLISION"}] } })) continue;
    counts.exceptions++;
    await captureBusinessEvent({
      source: "WEBHOOK", severity: urgent ? "CRITICAL" : "HIGH",
      action: "checkRippleConfirmations", component: "RippleReceipt-" + row.id, route: "/admin/payments", requestPath: "/admin/payments",
      title: urgent ? "Ripple payment unresolved after 30 minutes" : "Ripple confirmation pending after five minutes",
      message: "Review the verified receipt under Payments and subscriptions. Do not request another checkout.",
      dedupeKey: "ripple-confirm:" + row.id + (urgent ? ":30" : ":5"), tags: { inboxId: row.id },
    });
  }
  return counts;
}
