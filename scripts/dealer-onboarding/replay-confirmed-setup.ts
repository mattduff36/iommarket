import { reconcileDatedSetup } from "@/lib/payments/reconcile-dated-setup";
const [offerId, receiptId, email, paymentJobRef, mode, ...extra] = process.argv.slice(2);
if (!offerId || !receiptId || !email || !paymentJobRef || extra.length || (mode && mode !== "--apply"))
  throw new Error("Expected offer ID, verified receipt ID, confirmed payer email and CashFlow return reference. Use --apply to commit.");
reconcileDatedSetup({ source: "operator replay", offerId, receiptId, email, paymentJobRef }, !mode)
  .then(status => { console.log(status); if (status !== "confirmed") process.exitCode = 1; })
  .catch(error => {
    if (!mode && error instanceof Error && error.message === "REPLAY_REHEARSED") console.log("Rehearsal passed and rolled back.");
    else { console.error(error instanceof Error ? error.message : "Replay failed."); process.exitCode = 1; }
  });
