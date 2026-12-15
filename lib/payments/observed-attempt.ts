import type { Prisma } from "@prisma/client";

// The authenticated return records a hint, never a claim. Re-read both directions
// inside the same serializable transaction that will apply the verified receipt.
export async function uniqueObservedAttempt(tx: Prisma.TransactionClient, job: string) {
  const matches = await tx.paymentCheckoutObservation.findMany({
    where: { providerPaymentId: job }, take: 2,
    include: { attempt: { include: {
      user: { select: { email: true, disabledAt: true, deletedAt: true } }, observations: { take: 2 },
    } } },
  });
  if (matches.length !== 1) return null;
  const { attempt, observedAt } = matches[0];
  if (attempt.user.deletedAt || attempt.user.disabledAt || attempt.observations.length !== 1 || !["RETURNED", "REVIEW"].includes(attempt.status) ||
      attempt.environment !== "production" || attempt.currency !== "gbp" ||
      observedAt < attempt.createdAt || observedAt > attempt.expiresAt || +observedAt > Date.now() ||
      +observedAt < +attempt.expiresAt - 30 * 60_000) return null;
  if (await tx.paymentCheckoutAttempt.count({where: {
    id: { not:attempt.id }, userId:attempt.userId, productCode:attempt.productCode,
    environment:attempt.environment, status:{in:["OPEN","RETURNED","REVIEW"]},
    createdAt:{lte:observedAt}, expiresAt:{gte:observedAt},
  }})) return null;
  return attempt;
}
