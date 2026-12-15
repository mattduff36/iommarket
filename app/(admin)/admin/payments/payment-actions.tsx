"use client";

import { ReportableError } from "@/components/monitoring/reportable-error";
import { useMutationRecovery } from "@/lib/forms/use-mutation-recovery";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AdminActionBar,
  AdminActionButton,
} from "@/components/admin/admin-action-controls";
import {
  adminReconcileRipplePayment,
  adminRefundPayment,
} from "@/actions/admin/payments";

interface RefundButtonProps {
  paymentId: string;
  status: string;
  enabled: boolean;
  providerPortalUrl?: string | null;
}

export function RefundButton({
  paymentId,
  status,
  enabled,
  providerPortalUrl,
}: RefundButtonProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const recovery = useMutationRecovery();
  const [showConfirm, setShowConfirm] = useState(false);
  const [reason, setReason] = useState<
    "DUPLICATE" | "REQUESTED_BY_CUSTOMER" | "FRAUD" | "SERVICE_NOT_PROVIDED" | "OTHER"
  >("REQUESTED_BY_CUSTOMER");
  const [notes, setNotes] = useState("");

  if (status !== "SUCCEEDED") return null;
  if (!enabled) {
    return providerPortalUrl ? (
      <a
        href={providerPortalUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="text-xs text-text-secondary underline"
      >
        Manage in Ripple
      </a>
    ) : (
      <span className="text-xs text-text-tertiary">Manage in Ripple</span>
    );
  }

  function handleRefund() {
    setError(null);
    startTransition(async () => {
      const result = await recovery.run(() => adminRefundPayment({
        paymentId,
        reason,
        notes: notes.trim() || undefined,
      }));
      if (result.error) {
        setError(typeof result.error === "string" ? result.error : "Failed");
      } else {
        router.refresh();
      }
    });
    setShowConfirm(false);
  }

  return (
    <div className="space-y-2">
      {!showConfirm ? (
        <AdminActionButton
          onClick={() => setShowConfirm(true)}
          disabled={isPending || recovery.blocked}
          tone="danger"
        >
          Refund
        </AdminActionButton>
      ) : (
        <AdminActionBar className="rounded-lg border border-neon-red-500/20 bg-neon-red-500/5 p-1.5">
          <select
            aria-label="Refund reason"
            value={reason}
            onChange={(event) =>
              setReason(
                event.target.value as
                  | "DUPLICATE"
                  | "REQUESTED_BY_CUSTOMER"
                  | "FRAUD"
                  | "SERVICE_NOT_PROVIDED"
                  | "OTHER",
              )
            }
            className="h-8 rounded-md border border-border bg-surface px-2 text-xs"
          >
            <option value="REQUESTED_BY_CUSTOMER">Customer request</option>
            <option value="DUPLICATE">Duplicate</option>
            <option value="FRAUD">Fraud</option>
            <option value="SERVICE_NOT_PROVIDED">Service not provided</option>
            <option value="OTHER">Other</option>
          </select>
          {reason === "OTHER" ? (
            <input
              aria-label="Refund notes"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              placeholder="Notes required"
              className="h-8 rounded-md border border-border bg-surface px-2 text-xs"
            />
          ) : null}
          <AdminActionButton onClick={handleRefund} disabled={isPending || recovery.blocked} tone="danger">
            Confirm refund
          </AdminActionButton>
          <AdminActionButton onClick={() => setShowConfirm(false)} disabled={isPending || recovery.blocked}>
            Cancel
          </AdminActionButton>
        </AdminActionBar>
      )}
      {error && <ReportableError as="p" role="alert" className="text-xs text-text-error">{error}</ReportableError>}
      {recovery.blocked ? <a href="/admin/payments" className="block text-sm underline">Reload and check status</a> : null}
    </div>
  );
}

export function ReconcileRippleButton({
  paymentId,
  manualFeature = false,
  allowEmailCorrection = false,
}: {
  paymentId: string;
  manualFeature?: boolean;
  allowEmailCorrection?: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [providerPaymentId, setProviderPaymentId] = useState("");
  const [providerEventAt, setProviderEventAt] = useState("");
  const [notes, setNotes] = useState("");
  const [emailCorrection, setEmailCorrection] = useState(false);
  const [originalEmail, setOriginalEmail] = useState("");
  const [correctedEmail, setCorrectedEmail] = useState("");
  const [delivered, setDelivered] = useState(false);
  const [contractConfirmed, setContractConfirmed] = useState(false);
  const [paidConfirmed, setPaidConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recovery = useMutationRecovery();

  function submit() {
    setError(null);
    startTransition(async () => {
      const result = await recovery.run(() => adminReconcileRipplePayment({
        paymentId,
        providerPaymentId,
        providerEventAt: new Date(providerEventAt),
        ...(emailCorrection && { verifiedEmailCorrection: { originalEmail, correctedEmail } }),
        ...(manualFeature && delivered && { manualFeatureDelivered: true }),
        confirmedAmountCurrencyProduct: contractConfirmed as true,
        confirmedCurrentlyPaidAndNotRefunded: paidConfirmed as true,
        notes,
      }));
      if (result.error) {
        setError(
          typeof result.error === "string"
            ? result.error
            : "Check every recovery field.",
        );
        return;
      }
      setOpen(false);
      router.refresh();
    });
  }

  if (!open) {
    return (
      <AdminActionButton onClick={() => setOpen(true)} disabled={recovery.blocked} tone="warning">
        Reconcile
      </AdminActionButton>
    );
  }

  return (
    <div className="flex w-80 min-w-0 max-w-[min(20rem,80vw)] flex-col gap-2 whitespace-normal rounded-lg border border-warning/30 bg-surface p-3 text-left">
      <p className="text-xs text-text-secondary">
        Enter evidence copied from Ripple. The browser return reference alone
        is not proof of payment.
      </p>
      <input
        aria-label="Ripple payment job reference"
        value={providerPaymentId}
        onChange={(event) => setProviderPaymentId(event.target.value)}
        placeholder="Payment job reference"
        inputMode="numeric"
        className="h-8 w-full min-w-0 rounded-md border border-border bg-surface px-2 text-xs"
      />
      <input
        aria-label="Ripple payment time"
        type="datetime-local" step="1"
        value={providerEventAt}
        onChange={(event) => setProviderEventAt(event.target.value)}
        className="h-8 w-full min-w-0 rounded-md border border-border bg-surface px-2 text-xs"
      />
      {manualFeature && <label className="block text-xs">
          <input type="checkbox" checked={delivered} onChange={e => setDelivered(e.target.checked)} />
          I verified the manual promotion fulfilled this payment.
      </label>}
      {allowEmailCorrection && <label className="flex items-start gap-2 text-xs text-text-secondary">
        <input type="checkbox" checked={emailCorrection} onChange={event => {
          setEmailCorrection(event.target.checked);
          setContractConfirmed(false);
        }} />
        Use verified email correction
      </label>}
      {emailCorrection && <>
        <label className="text-xs text-text-secondary">
          Original receipt email
          <input type="email" value={originalEmail} onChange={event => setOriginalEmail(event.target.value)}
            className="mt-1 h-8 w-full rounded-md border border-border bg-surface px-2" />
        </label>
        <label className="text-xs text-text-secondary">
          Corrected email verified in Ripple
          <input type="email" value={correctedEmail} onChange={event => setCorrectedEmail(event.target.value)}
            className="mt-1 h-8 w-full rounded-md border border-border bg-surface px-2" />
        </label>
      </>}
      <textarea
        aria-label="Reconciliation notes"
        value={notes}
        onChange={(event) => setNotes(event.target.value)}
        placeholder="Portal evidence and reason for manual recovery"
        className="min-h-16 w-full min-w-0 rounded-md border border-border bg-surface p-2 text-xs"
      />
      <label className="flex min-w-0 items-start gap-2 text-xs text-text-secondary">
        <input
          type="checkbox"
          checked={contractConfirmed}
          onChange={(event) => setContractConfirmed(event.target.checked)}
          className="mt-0.5 shrink-0"
        />
        {emailCorrection
          ? "I verified the payer’s corrected email, Ripple job reference, GBP amount and Featured purchase against this listing’s checkout."
          : "Amount, GBP currency, product, listing and merchant reference match."}
      </label>
      <label className="flex min-w-0 items-start gap-2 text-xs text-text-secondary">
        <input
          type="checkbox"
          checked={paidConfirmed}
          onChange={(event) => setPaidConfirmed(event.target.checked)}
          className="mt-0.5 shrink-0"
        />
        Ripple currently shows paid and not refunded.
      </label>
      <AdminActionBar className="w-full min-w-0">
        <AdminActionButton
          onClick={submit}
          disabled={
            isPending ||
            !providerPaymentId ||
            (manualFeature && !delivered) || !providerEventAt ||
            (emailCorrection && (!originalEmail.trim() || !correctedEmail.trim() ||
              originalEmail.trim().toLowerCase() === correctedEmail.trim().toLowerCase())) ||
            !notes.trim() ||
            !contractConfirmed ||
            !paidConfirmed
          }
          tone="warning"
        >
          Confirm recovery
        </AdminActionButton>
        <AdminActionButton onClick={() => setOpen(false)} disabled={isPending || recovery.blocked}>
          Cancel
        </AdminActionButton>
      </AdminActionBar>
      {error ? <ReportableError as="p" role="alert" className="text-xs text-text-error">{error}</ReportableError> : null}
      {recovery.blocked ? <a href="/admin/payments" className="block text-sm underline">Reload and check status</a> : null}
    </div>
  );
}
