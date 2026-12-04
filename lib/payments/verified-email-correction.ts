import type { Prisma } from "@prisma/client";
import { normalizeRippleEmail } from "./ripple-reference";
import { PaymentReconciliationError } from "./reconciliation-error";

type EmailCorrection = { originalEmail: string; correctedEmail: string };

function mismatch(): never {
  throw new PaymentReconciliationError("Verified email correction does not match the Ripple receipt and checkout");
}

export function readVerifiedEmailCorrection(value: unknown): EmailCorrection {
  if (!value || typeof value !== "object" ||
      !("originalEmail" in value) || typeof value.originalEmail !== "string" ||
      !("correctedEmail" in value) || typeof value.correctedEmail !== "string") mismatch();
  const originalEmail = normalizeRippleEmail(value.originalEmail);
  const correctedEmail = normalizeRippleEmail(value.correctedEmail);
  if (!originalEmail || !correctedEmail || originalEmail === correctedEmail) mismatch();
  return { originalEmail, correctedEmail };
}

/** Bind the portal attestation to one historical receipt and exactly one observed checkout. */
export async function bindVerifiedEmailCorrection(
  tx: Prisma.TransactionClient,
  attempt: { id: string; userId: string; kind: string; status: string },
  providerPaymentId: string,
  portalTime: Date,
  correction: EmailCorrection,
  retry: boolean,
) {
  if (attempt.kind !== "FEATURED_UPGRADE" || attempt.status !== (retry ? "CONFIRMED" : "REVIEW")) mismatch();
  const [observations, receipts, payer, otherAccount] = await Promise.all([
    tx.paymentCheckoutObservation.findMany({
      where: { providerPaymentId }, select: { attemptId: true }, take: 2,
    }),
    tx.paymentWebhookInbox.findMany({
      // Count every event for this job, including refunds, reversals and conflicting receipts.
      where: { paymentReference: providerPaymentId }, take: 2,
      select: {
        id: true, status: true, eventType: true, eventTimestamp: true, merchantReference: true,
        customerEmailNorm: true, lastErrorCode: true, processedAt: true,
      },
    }),
    tx.user.findUnique({ where: { id: attempt.userId }, select: { email: true } }),
    tx.user.findFirst({
      where: { email: { equals: correction.originalEmail, mode: "insensitive" } }, select: { id: true },
    }),
  ]);
  if (observations.length !== 1 || observations[0].attemptId !== attempt.id ||
      receipts.length !== 1 || !payer || normalizeRippleEmail(payer.email) !== correction.correctedEmail ||
      otherAccount) mismatch();
  const receipt = receipts[0];
  const missingReference = receipt.status === "FAILED" && receipt.lastErrorCode === "MISSING_REFERENCE";
  const alreadyHandled = retry && receipt.status === "QUARANTINED" && receipt.lastErrorCode === "RECONCILED_PAYMENT";
  if ((!missingReference && !alreadyHandled) || receipt.eventType !== "payment.received" ||
      receipt.processedAt || receipt.merchantReference !== null ||
      normalizeRippleEmail(receipt.customerEmailNorm ?? "") !== correction.originalEmail ||
      Math.floor(receipt.eventTimestamp.getTime() / 60_000) !== Math.floor(portalTime.getTime() / 60_000)) mismatch();
  return { receiptId: receipt.id, eventAt: receipt.eventTimestamp };
}
