/** A navigation hint only. Authentication and a verified inbox receipt are still required. */
export function hostedJobReference(params: Record<string, string | string[] | undefined>) {
  const { paymentjobref, payment_reference, status } = params;
  if (status !== undefined && (typeof status !== "string" || !/^(success|paid|completed)$/i.test(status))) return;
  if (paymentjobref !== undefined && payment_reference !== undefined && paymentjobref !== payment_reference) return;
  const job = paymentjobref ?? payment_reference;
  return typeof job === "string" && /^\d{10,30}$/.test(job) ? job : undefined;
}
