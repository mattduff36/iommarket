"use client";

import { ReportableError } from "@/components/monitoring/reportable-error";
import { useEffect, useState, useTransition } from "react";
import { isUncertainActionResult, UNCERTAIN_SAMPLE_MESSAGE } from "@/lib/forms/outcome-uncertainty";
import { useNavigationRouter as useRouter } from "@/components/navigation/navigation-pending";
import "@/components/payments/flowpay.css";
import { CreditCard } from "lucide-react";
import {
  cancelSamplePayment,
  submitSamplePayment,
} from "@/actions/sample-payments";
import { useCheckoutWindowHandoff } from "@/components/payments/checkout-window-handoff";
import {
  createPaymentReturnEvent,
  publishCheckoutHandoff,
  type PaymentReturnContext,
  type PaymentReturnEvent,
} from "@/lib/payments/checkout-handoff";
import type { SampleCheckoutKind, SampleCheckoutView } from "@/lib/payments/sample-checkout";

import { SampleReceiptConfirmation } from "./sample-receipt-confirmation";

type CardChoice = "approve" | "decline";

function sampleReturnContext(kind: SampleCheckoutKind): PaymentReturnContext {
  if (kind === "featured_upgrade") return "featured";
  if (kind === "dealer_subscription") return "subscription";
  return "listing";
}

function formatAmount(amountPence: number, currency: string) {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(amountPence / 100);
}

export function SampleCheckout({
  checkout: initialCheckout,
}: {
  checkout: SampleCheckoutView;
}) {
  const [checkout, setCheckout] = useState(initialCheckout);
  const [selectedCard, setSelectedCard] = useState<CardChoice | null>(null);
  const accountEmail = initialCheckout.accountEmail;
  const [receiptEmail, setReceiptEmail] = useState(accountEmail ?? "");
  const [confirmingReceipt, setConfirmingReceipt] = useState(false);
  const [message, setMessage] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [retrying, setRetrying] = useState(initialCheckout.status !== "FAILED");
  const [isExpired, setIsExpired] = useState(false);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();
  const [handoffEvent, setHandoffEvent] = useState<PaymentReturnEvent | null>(null);
  const showReturnFallback = useCheckoutWindowHandoff(handoffEvent);
  const isTerminal = checkout.status === "SUCCEEDED" || checkout.status === "CANCELLED";
  const attemptsLeft = Math.max(0, 3 - checkout.attemptCount);
  const formattedAmount = formatAmount(checkout.amountPence, checkout.currency);

  useEffect(() => {
    let timer: number;
    const checkExpiry = () => {
      const delay = Date.parse(checkout.expiresAt) - Date.now();
      if (delay <= 0) {
        setIsExpired(true);
        return;
      }
      timer = window.setTimeout(checkExpiry, Math.min(delay, 2_147_000_000));
    };
    checkExpiry();
    return () => window.clearTimeout(timer);
  }, [checkout.expiresAt]);

  function notifyMarketplace(nextStatus: SampleCheckoutView["status"]) {
    if (nextStatus === "SUCCEEDED") {
      setHandoffEvent(createPaymentReturnEvent({
        status: "success",
        context: sampleReturnContext(checkout.kind),
        sampleCheckoutId: checkout.id,
      }));
      return;
    }
    publishCheckoutHandoff(createPaymentReturnEvent({
      status: nextStatus === "FAILED" ? "failed" : "cancel",
      context: sampleReturnContext(checkout.kind),
      sampleCheckoutId: checkout.id,
    }));
  }

  function startPayment() {
    if (isPending || uncertain || isExpired) return;
    if (accountEmail && checkout.kind === "featured_upgrade" && selectedCard === "approve") {
      const address = receiptEmail.trim().toLowerCase();
      if (address.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
        setMessage("Enter a valid sample receipt email.");
        return;
      }
      if (address !== accountEmail.trim().toLowerCase()) {
        setMessage("");
        setConfirmingReceipt(true);
        return;
      }
    }
    submitPayment();
  }

  function submitPayment() {
    if (uncertain || !selectedCard || isPending || checkout.status === "SUCCEEDED" || checkout.status === "CANCELLED") return;
    const card = selectedCard;
    const attempt = checkout.attemptCount + 1;
    setMessage("");
    startTransition(async () => {
      try {
        const result = await submitSamplePayment({
          checkoutId: checkout.id,
          card,
          attempt,
        });
        if (result.data) {
          notifyMarketplace(result.data.status);
          setCheckout(result.data);
          setRetrying(result.data.status !== "FAILED");
          setMessage(result.data.status === "FAILED" ? "The sample payment was declined." : "");
          if (result.data.status === "SUCCEEDED") setSelectedCard(null);
        } else {
          setUncertain(isUncertainActionResult(result) || !result.error);
          setMessage(result.error ?? UNCERTAIN_SAMPLE_MESSAGE);
        }
      } catch {
        setUncertain(true);
        setMessage("We haven't confirmed this sample attempt. Check the listing before using a sample card again.");
      }
    });
  }

  function cancelCheckout() {
    if (uncertain || isPending || isTerminal) return;
    startTransition(async () => {
      try {
        const result = await cancelSamplePayment({ checkoutId: checkout.id });
        if (result.data) {
          notifyMarketplace(result.data.status);
          setCheckout(result.data);
        }
        if (result.error) {
          setUncertain(isUncertainActionResult(result));
          setMessage(result.error);
          return;
        }
        if (!result.data) { setUncertain(true); setMessage(UNCERTAIN_SAMPLE_MESSAGE); return; }
        router.push(result.data.returnUrl);
      } catch {
        setUncertain(true);
        setMessage("We haven't confirmed whether this sample checkout was closed. Check the listing before paying again.");
      }
    });
  }

  function continueToMarketplace() {
    router.push(checkout.returnUrl);
  }

  const terminalSuccess = checkout.status === "SUCCEEDED";
  const terminalCancel = checkout.status === "CANCELLED";
  const declined = checkout.status === "FAILED";

  useEffect(() => {
    if (!terminalSuccess || handoffEvent) return;
    setHandoffEvent(createPaymentReturnEvent({
      status: "success",
      context: sampleReturnContext(checkout.kind),
      sampleCheckoutId: checkout.id,
    }));
  }, [checkout.id, checkout.kind, handoffEvent, terminalSuccess]);

  return (
    <main className="flowpay-page font-body">
      <h1 className="flowpay-logo">FlowPay</h1>
      <p className="flowpay-sample">Sample payment — no money will be charged</p>

      <div className="flowpay-frame">
        <div className="flowpay-watermark" aria-hidden="true">
          <span className="flowpay-watermark-left">SAMPLE</span>
          <span className="flowpay-watermark-right">PAYMENT</span>
        </div>
      <section className="flowpay-panel" aria-label="Sample card checkout">
        <header className="flowpay-order">
          <div><strong>{checkout.description}</strong><small>Order: {checkout.id.slice(-8).toUpperCase()}</small></div>
          <div className="flowpay-amount"><small>{checkout.currency.toUpperCase()}</small><span>{formattedAmount.replace(/^[^\d]+/, "")}</span></div>
        </header>
        <div className="flowpay-cardbar">
          <button type="button" onClick={isTerminal ? continueToMarketplace : cancelCheckout} disabled={isPending || uncertain}>‹ Back</button>
          <span>Card</span>
          <CreditCard size={24} aria-hidden="true" />
        </div>

        <div className="flowpay-content">
          {uncertain ? <ReportableError as="div" role="alert"><p>{message || UNCERTAIN_SAMPLE_MESSAGE}</p><a href={`/sample-checkout/${checkout.id}`} className="flowpay-pay">Reload payment status</a></ReportableError> : terminalSuccess ? (
            <div className="flowpay-result" role="status">
              <strong>Sample payment approved</strong>
              <p>
                {showReturnFallback
                  ? "This tab stayed open. Return to your original itrader tab."
                  : "No money was charged. Updating your original itrader tab…"}
              </p>
              {showReturnFallback ? (
                <button type="button" className="flowpay-pay" onClick={continueToMarketplace}>
                  Return to itrader
                </button>
              ) : null}
            </div>
          ) : terminalCancel ? (
            <div className="flowpay-result" role="status">
              <strong>Checkout cancelled</strong>
              <p>No money was charged.</p>
            </div>
          ) : confirmingReceipt ? (
            <SampleReceiptConfirmation email={receiptEmail.trim()} listing={checkout.description}
              disabled={isPending || isExpired} expired={isExpired} onConfirm={submitPayment} error={message} />
          ) : declined && !retrying ? (
            <ReportableError as="div" className="flowpay-result flowpay-error" role="alert">
              <strong>Sample card declined</strong>
              <p>{message || "The sample payment was declined."}</p>
              <p>{checkout.attemptCount} of 3 sample attempts used.</p>
              {attemptsLeft > 0 && !isExpired ? (
                <button type="button" className="flowpay-pay" onClick={() => { setRetrying(true); setSelectedCard(null); setMessage(""); }}>Retry</button>
              ) : <p>Return to iTrader to start another sample checkout.</p>}
            </ReportableError>
          ) : (
            <>
              <fieldset className="flowpay-saved" role="radiogroup" aria-label="Use your saved card to pay">
                <legend>Use your saved card to pay</legend>
                <label className="flowpay-saved-card">
                  <input type="radio" name="sample-card" value="approve" checked={selectedCard === "approve"} onChange={() => setSelectedCard("approve")} disabled={uncertain || isPending || attemptsLeft === 0 || isExpired} />
                  <span><span className="flowpay-cardnumber">424242••••••4242</span><small>Successful payment</small></span>
                  <span className="flowpay-outcome">Approves</span>
                </label>
                <label className="flowpay-saved-card">
                  <input type="radio" name="sample-card" value="decline" checked={selectedCard === "decline"} onChange={() => setSelectedCard("decline")} disabled={uncertain || isPending || attemptsLeft === 0 || isExpired} />
                  <span><span className="flowpay-cardnumber">400000••••••0002</span><small>Declined payment</small></span>
                  <span className="flowpay-outcome">Declines</span>
                </label>
              </fieldset>

              {checkout.kind === "featured_upgrade" && accountEmail && (
                <div className="mb-4"><label className="block font-medium">
                  Receipt email
                  <input type="email" value={receiptEmail} maxLength={254}
                    className="mt-1 block w-full rounded border border-gray-400 bg-white px-3 py-2 text-gray-900"
                    onChange={(event) => setReceiptEmail(event.target.value)} />
                  <small className="mt-1 block font-normal">Use your registered email for automatic confirmation, or a different address to try the mock inbox.</small>
                </label>
                  {receiptEmail.trim().toLowerCase() !== accountEmail.toLowerCase() && (
                    <button type="button" className="mt-2 break-all underline" onClick={() => {
                      setReceiptEmail(accountEmail);
                      setMessage("");
                    }}>Use my iTrader email ({accountEmail})</button>
                  )}
                </div>
              )}
              <fieldset className="flowpay-entry" disabled aria-describedby="sample-card-note">
                <legend>Use a new card <span>Unavailable in sample checkout</span></legend>
                <label>Card Number<input type="text" placeholder="0000 0000 0000 0000" disabled autoComplete="off" /></label>
                <div className="flowpay-expiry">
                  <label>Expiration Month<select disabled defaultValue=""><option value="">MM</option></select></label>
                  <label>Expiration Year<select disabled defaultValue=""><option value="">YY</option></select></label>
                </div>
                <label className="flowpay-security">Security code<input type="text" placeholder="000" disabled autoComplete="off" /></label>
              </fieldset>
              <p className="flowpay-note" id="sample-card-note">Select a saved sample card above. Real card details cannot be entered.</p>
              {message ? <ReportableError as="p" className="flowpay-error" role="alert">{message}</ReportableError> : null}
              {isExpired ? <p className="flowpay-error" role="status">This sample checkout has expired. Return to iTrader to start again.</p> : null}
              <button type="button" className="flowpay-pay" disabled={uncertain || !selectedCard || isPending || attemptsLeft === 0 || isExpired} onClick={startPayment}>
                {isPending ? "Processing…" : "Pay using Card"}
              </button>
            </>
          )}
          {isTerminal ? <button type="button" className="flowpay-pay" onClick={continueToMarketplace}>Continue to iTrader</button>
            : <button type="button" className="flowpay-cancel" onClick={cancelCheckout} disabled={isPending || uncertain}>Cancel payment</button>}
        </div>
      </section>
      </div>
      <footer className="flowpay-footer">FlowPay is a sample checkout for iTrader.<br />No real payments or card details are processed.</footer>

    </main>
  );
}
