export class PaymentReconciliationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PaymentReconciliationError";
  }
}
