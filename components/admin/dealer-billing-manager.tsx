"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { billingDate, firstChargeDate } from "@/lib/dealers/billing/schedule";
import { adminBilling } from "@/actions/dealer-billing";
import Link from "@/components/navigation/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { dealerAdminHref } from "@/lib/admin/record-href";
import type {
  BillingDealer,
  BillingSettings,
  OfferTerms,
} from "@/lib/dealers/billing/types";
import {
  LAUNCH_PROMOTION_TIMEZONE,
  parseLaunchLocalDateTime,
  wallTimeToUtc,
} from "@/lib/dealers/onboarding/campaign-window";
import {
  dateLabel,
  grid,
  OfferFields,
  panel,
  readTerms,
  selectClass,
  termsText,
} from "./billing-offer-fields";
import { BillingSettingsView, type SubmitBilling } from "./billing-settings";

type View = "Dealers" | "Offers" | "Settings";
const labels: Record<string, string> = {
  ON_HOLD: "Outreach on hold",
  DRAFT: "Draft offer",
  INVITED: "Invited",
  ARRANGED: "Billing arranged",
  ACTIVE: "Payments active",
  CANCELLED: "Cancelled",
  FAILED: "Payment needs attention",
  WITHDRAWN: "Withdrawn",
};
function usableEmail(value: string) {
  return value && !/\.preview$/i.test(value) ? value : "";
}
function matchesFilter(d: BillingDealer, filter: string) {
  if (
    d.offer?.status === "ON_HOLD" &&
    ["missing", "available", "expiring"].includes(filter)
  )
    return false;
  if (filter === "missing")
    return (
      !d.paused &&
      !d.preview &&
      !d.paid &&
      !usableEmail(d.offer?.contact || d.email)
    );
  if (filter === "expiring") {
    const remaining = d.grantEnd ? Date.parse(d.grantEnd) - Date.now() : -1;
    return remaining >= 0 && remaining <= 14 * 86400000;
  }
  if (filter === "available")
    return (
      !d.paused &&
      !d.preview &&
      !d.paid &&
      (!d.offer || ["CANCELLED", "WITHDRAWN"].includes(d.offer.status))
    );
  if (filter === "paid") return d.paid;
  return !filter || d.offer?.status === filter;
}

function IssueOffer({
  dealer,
  settings,
  busy,
  submit,
}: {
  dealer: BillingDealer;
  settings: BillingSettings;
  busy: boolean;
  submit: SubmitBilling;
}) {
  const initial =
    settings.templates.find(
      (t) =>
        t.id ===
        (dealer.offer?.status === "DRAFT"
          ? dealer.offer.terms.id
          : dealer.grantEnd
            ? "continuation"
            : settings.defaultTemplate),
    ) ?? settings.templates[0];
  const [templateId, setTemplateId] = useState(initial?.id ?? "");
  const [mode, setMode] = useState<string>(
    dealer.grantEnd ? "grant" : settings.defaultMode,
  );
  const [review, setReview] = useState<{
    data: FormData;
    terms: OfferTerms;
    end: string | null;
    first: string;
  } | null>(null);
  const [error, setError] = useState("");
  const template = settings.templates.find((t) => t.id === templateId);
  if (!template)
    return <p>Create an offer template before issuing an invitation.</p>;
  return (
    <div className="space-y-4">
      <h4 className="font-semibold">Prepare an invitation</h4>
      <form
        className="space-y-4"
        onChange={() => setReview(null)}
        onSubmit={(e) => {
          e.preventDefault();
          setError("");
          try {
            const data = new FormData(e.currentTarget);
            const terms = readTerms(data, templateId);
            const end =
              mode === "fixed"
                ? wallTimeToUtc(
                    parseLaunchLocalDateTime(String(data.get("endLocal"))),
                    LAUNCH_PROMOTION_TIMEZONE,
                  ).toISOString()
                : dealer.grantEnd && mode === "grant"
                  ? dealer.grantEnd
                  : null;
            if (end && Date.parse(end) <= Date.now())
              throw new Error("Choose an end date in the future.");
            data.set("op", "issue");
            data.set("dealerId", dealer.id);
            data.set("terms", JSON.stringify(terms));
            if (end) data.set("fixedEnd", end);
            setReview({
              data,
              terms,
              end,
              first: firstChargeDate(
                terms,
                mode === "fixed"
                  ? "fixed"
                  : mode === "grant"
                    ? "grant"
                    : "signup",
                end ? new Date(end) : null,
                new Date(),
              ).toISOString(),
            });
          } catch {
            setError(
              "Check the prices, billing terms and free-access end date.",
            );
          }
        }}
      >
        <div className={grid}>
          <Input
            label="Billing email"
            name="contact"
            required
            type="email"
            autoComplete="off"
            defaultValue={usableEmail(dealer.offer?.contact || dealer.email)}
          />
          <Input
            label="Account owner email"
            name="ownerEmail"
            type="email"
            autoComplete="off"
            helperText="For a prepared account if the owner and billing contacts differ."
          />
          <label>
            Offer template
            <select
              className={selectClass}
              value={templateId}
              onChange={(e) => setTemplateId(e.target.value)}
            >
              {settings.templates.map((t) => (
                <option value={t.id} key={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Offer timing
            <select
              className={selectClass}
              name="mode"
              value={mode}
              onChange={(e) => setMode(e.target.value)}
            >
              {dealer.grantEnd && (
                <option value="grant">After the existing grant</option>
              )}
              <option value="signup">From completed signup</option>
              <option value="fixed">Use an agreed end date</option>
            </select>
          </label>
          {mode === "fixed" && (
            <Input
              label="Agreed free period end (Isle of Man time)"
              type="datetime-local"
              name="endLocal"
              required
            />
          )}
        </div>
        <details key={template.id}>
          <summary>Override terms for this dealer</summary>
          <div className="mt-4">
            <OfferFields terms={template} />
          </div>
        </details>
        <Button disabled={busy} type="submit">
          Review simulated invitation
        </Button>
      </form>
      {error && <p role="alert">{error}</p>}
      {review && (
        <section
          className="space-y-3 rounded-md border border-border p-4"
          aria-label="Invitation preview"
        >
          <h5 className="font-semibold">
            Invitation preview for {dealer.name}
          </h5>
          <p>Billing contact: {String(review.data.get("contact"))}</p>
          <p>
            {termsText(
              review.end ? { ...review.terms, freeMonths: 0 } : review.terms,
            )}
          </p>
          <p>
            {review.end
              ? `Free access ends ${dateLabel(review.end)}. A part-day expiry is followed by collection the next calendar day. A midnight expiry bills on that date.`
              : review.terms.freeMonths
                ? "The free period starts when signup is completed."
                : "The first simulated payment is due at signup."}
          </p>
          <p>
            {review.end
              ? "First simulated collection"
              : "First simulated collection if signup is completed now"}
            : {dateLabel(review.first)}.
          </p>
          {review.terms.introMonths > 0 && (
            <p>
              Full price from{" "}
              {dateLabel(
                billingDate(
                  new Date(review.first),
                  review.terms.introMonths,
                ).toISOString(),
              )}
              .
            </p>
          )}
          <Button
            disabled={busy}
            onClick={() => submit(review.data, "Simulated invitation issued.")}
          >
            Issue simulated invitation
          </Button>
        </section>
      )}
    </div>
  );
}

export function DealerBillingManager({
  dealers,
  settings,
}: {
  dealers: BillingDealer[];
  settings: BillingSettings;
}) {
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [view, setView] = useState<View>("Dealers");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [claimPath, setClaimPath] = useState("");
  const selected = dealers.find((d) => d.id === selectedId);
  const offer = selected?.offer;
  const matches = dealers.filter(
    (d) =>
      matchesFilter(d, filter) &&
      [d.name, d.email, d.offer?.contact].some((v) =>
        v?.toLowerCase().includes(query.trim().toLowerCase()),
      ),
  );

  function submit(data: FormData, success: string) {
    setError("");
    setNotice("");
    setClaimPath("");
    startTransition(async () => {
      try {
        const result = await adminBilling(data);
        if (result.error) {
          setError(result.error);
          return;
        }
        if (
          "claimPath" in result &&
          typeof result.claimPath === "string" &&
          result.claimPath.startsWith("/") &&
          !result.claimPath.startsWith("//")
        )
          setClaimPath(result.claimPath);
        setNotice(success);
        router.refresh();
      } catch {
        setError(
          "This action could not be confirmed. Refresh the dealer record before trying again.",
        );
      }
    });
  }

  function act(op: string, success: string) {
    if (!selected || !offer) return;
    const data = new FormData();
    data.set("op", op);
    data.set("dealerId", selected.id);
    data.set("offerId", offer.id);
    if (offer.nextDue) data.set("expectedDue", offer.nextDue);
    submit(data, success);
  }

  return (
    <section aria-label="Dealer billing" className="my-8 space-y-4">
      <h2 className="text-xl font-semibold">Dealer billing</h2>
      <p className="text-sm text-text-secondary">
        On hosted staging, invitations and reminders sent from this page go only to the signed-in admin who performed the action. Scheduled reminders and collections are simulated and recorded
        here. No real payments are taken.
      </p>
      <nav aria-label="Billing views" className="flex flex-wrap gap-2">
        {(["Dealers", "Offers", "Settings"] as const).map((v) => (
          <Button
            key={v}
            variant={view === v ? "trust" : "ghost"}
            aria-pressed={view === v}
            onClick={() => {
              setView(v);
              setClaimPath("");
              setError("");
              setNotice("");
            }}
          >
            {v}
          </Button>
        ))}
      </nav>
      {error && (
        <p role="alert" className="text-text-error">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {claimPath && (
        <a className="underline" href={claimPath}>
          Open simulated invitation
        </a>
      )}
      {view !== "Dealers" ? (
        <BillingSettingsView
          key={JSON.stringify(settings)}
          settings={settings}
          submit={submit}
          busy={busy}
          view={view}
        />
      ) : (
        <>
          <section className={panel}>
            <div className={grid}>
              <Input
                label="Search dealers"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <label>
                Dealer status
                <select
                  className={selectClass}
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                >
                  <option value="">All dealers</option>
                  <option value="available">Needs an invitation</option>
                  <option value="expiring">Grant ends within 14 days</option>
                  <option value="missing">Missing billing contact</option>
                  <option value="paid">Paid membership</option>
                  {Object.entries(labels).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr>
                    {[
                      "Dealer",
                      "Access",
                      "Billing contact",
                      "Offer",
                      "Next collection",
                    ].map((h) => (
                      <th key={h} className="p-2">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {matches.map((d) => (
                    <tr className="border-t border-border" key={d.id}>
                      <td className="p-2">
                        <button
                          className="text-left font-medium underline"
                          aria-pressed={selectedId === d.id}
                          onClick={() => {
                            setSelectedId(d.id);
                            setClaimPath("");
                            setNotice("");
                            setError("");
                          }}
                        >
                          {d.name}
                        </button>
                        {d.paused && (
                          <span className="block text-xs">
                            Account disabled
                          </span>
                        )}
                      </td>
                      <td className="p-2">
                        {d.preview
                          ? "Admin preview"
                          : d.paid
                            ? "Paid"
                            : d.grantEnd
                              ? `Grant until ${dateLabel(d.grantEnd)}`
                              : "No current grant"}
                      </td>
                      <td className="p-2">
                        {usableEmail(d.offer?.contact || d.email) || "Needed"}
                      </td>
                      <td className="p-2">
                        {d.offer
                          ? (labels[d.offer.status] ?? d.offer.status)
                          : "—"}
                      </td>
                      <td className="p-2">
                        {dateLabel(d.offer?.nextDue ?? null)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!matches.length && <p>No matching dealers.</p>}
          </section>
          {selected && (
            <section
              className={panel}
              key={selected.id}
              aria-label="Selected dealer"
            >
              <h3 className="text-lg font-semibold">{selected.name}</h3>
              <Link href={dealerAdminHref(selected.id)} className="underline">
                Manage dealer profile and grant
              </Link>
              {!selected.paid &&
                !selected.preview &&
                (!offer ||
                  ["DRAFT", "CANCELLED", "WITHDRAWN", "ON_HOLD"].includes(
                    offer.status,
                  )) && (
                  <details className={panel}>
                    <summary>
                      {offer?.status === "ON_HOLD"
                        ? "Manage outreach hold"
                        : "Put dealer outreach on hold"}
                    </summary>
                    <p>
                      Pause invitations, reminders and automatic continuation.
                      Existing free access ends on the grant date shown.
                    </p>
                    <form
                      className="space-y-3"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const data = new FormData(e.currentTarget);
                        data.set("op", "hold");
                        data.set("dealerId", selected.id);
                        data.set("offerId", offer?.id ?? "");
                        const local = data.get("endLocal");
                        if (local) {
                          try {
                            data.set(
                              "grantEnd",
                              wallTimeToUtc(
                                parseLaunchLocalDateTime(String(local)),
                                LAUNCH_PROMOTION_TIMEZONE,
                              ).toISOString(),
                            );
                          } catch {
                            setError(
                              "Enter a valid Isle of Man date and time.",
                            );
                            return;
                          }
                        }
                        submit(data, "Outreach hold saved.");
                      }}
                    >
                      <Input
                        label="Reason for the hold"
                        name="note"
                        maxLength={500}
                        required
                      />
                      {selected.grantEnd && (
                        <Input
                          label="Change free-access end (optional, Isle of Man time)"
                          type="datetime-local"
                          name="endLocal"
                          helperText="Leave blank to keep the current end date."
                        />
                      )}
                      <Button disabled={busy} type="submit">
                        Save outreach hold
                      </Button>
                    </form>
                    {offer?.status === "ON_HOLD" && (
                      <Button
                        disabled={busy}
                        variant="ghost"
                        onClick={() =>
                          act(
                            "resume",
                            "Outreach resumed. Review the draft before issuing an invitation.",
                          )
                        }
                      >
                        Resume outreach
                      </Button>
                    )}
                  </details>
                )}
              {offer && (
                <div className="space-y-3">
                  <p>
                    <strong>{labels[offer.status] ?? offer.status}</strong> ·{" "}
                    {offer.status === "ON_HOLD"
                      ? offer.history.at(-1)?.message
                      : offer.terms.name}
                  </p>
                  {offer.status !== "ON_HOLD" && (
                    <>
                      <p>
                        {termsText(
                          offer.mode === "signup"
                            ? offer.terms
                            : { ...offer.terms, freeMonths: 0 },
                        )}
                      </p>
                      <p>
                        First collection {dateLabel(offer.firstDue)} · Next
                        collection {dateLabel(offer.nextDue)} · Successful
                        collections {offer.paidCount}
                      </p>
                    </>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {offer.status === "INVITED" && (
                      <>
                        <Button
                          disabled={busy}
                          variant="ghost"
                          onClick={() =>
                            act("resend", "Simulated invitation reissued.")
                          }
                        >
                          Resend invitation
                        </Button>
                        <Button
                          disabled={busy}
                          variant="ghost"
                          onClick={() =>
                            act("withdraw", "Invitation withdrawn.")
                          }
                        >
                          Withdraw invitation
                        </Button>
                      </>
                    )}
                    {["INVITED", "ARRANGED", "ACTIVE"].includes(
                      offer.status,
                    ) && (
                      <Button
                        disabled={busy}
                        variant="ghost"
                        onClick={() =>
                          act("remind", "Reminder check complete.")
                        }
                      >
                        Simulate reminder
                      </Button>
                    )}
                    {["ARRANGED", "ACTIVE", "FAILED"].includes(
                      offer.status,
                    ) && (
                      <>
                        <Button
                          disabled={busy}
                          variant="ghost"
                          onClick={() =>
                            act("collect", "Simulated collection recorded.")
                          }
                        >
                          Simulate successful collection
                        </Button>
                        <Button
                          disabled={busy}
                          variant="ghost"
                          onClick={() =>
                            act("fail", "Simulated failure recorded.")
                          }
                        >
                          Simulate failed collection
                        </Button>
                      </>
                    )}
                  </div>
                  <details>
                    <summary>Offer history</summary>
                    <ul className="mt-2 space-y-1 text-sm">
                      {offer.history.map((h, i) => (
                        <li key={i}>
                          {dateLabel(h.at)} · {h.message}
                        </li>
                      ))}
                    </ul>
                  </details>
                </div>
              )}
              {selected.preview ? (
                <p>
                  Prepare a claimable dealer account before issuing an offer.
                </p>
              ) : selected.paused ? (
                <p>
                  This dealer account is disabled. Outreach can be held here.
                </p>
              ) : selected.paid ? (
                <p>This dealer already has paid membership.</p>
              ) : (
                (!offer ||
                  ["DRAFT", "CANCELLED", "WITHDRAWN", "INVITED"].includes(
                    offer.status,
                  )) && (
                  <IssueOffer
                    key={offer?.id ?? selected.id}
                    dealer={selected}
                    busy={busy}
                    submit={submit}
                    settings={settings}
                  />
                )
              )}
            </section>
          )}
        </>
      )}
    </section>
  );
}
