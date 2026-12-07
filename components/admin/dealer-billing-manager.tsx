"use client";

import {
  useEffect,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { billingDate, firstChargeDate } from "@/lib/dealers/billing/schedule";
import { adminBilling } from "@/actions/dealer-billing";
import { ArrowUpRight } from "lucide-react";
import { AdminRecordLink } from "@/components/admin/admin-record-link";
import { AdminTable, AdminTableEmpty } from "@/components/admin/admin-table";
import { DealerAccountBadge } from "@/components/admin/dealer-account-badge";
import { getDealerPackageLabel } from "@/lib/config/dealer-tiers";
import {
  TableHeader,
  TableRow,
  TableHead,
  TableBody,
  TableCell,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
      !(usableEmail(d.email) || usableEmail(d.offer?.contact ?? ""))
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
  liveBilling,
  firstDays,
}: {
  firstDays: string[];
  liveBilling: boolean;
  dealer: BillingDealer;
  settings: BillingSettings;
  busy: boolean;
  submit: SubmitBilling;
}) {
  const agreed = dealer.agreedOffer;
  const templates = liveBilling || agreed
    ? settings.templates.filter(
        (t) =>
          t.tier === "PRO" &&
          t.monthlyPence === 4999 &&
          !t.introMonths &&
          !t.freeMonths,
      )
    : settings.templates;
  const initial =
    templates.find(
      (t) =>
        t.id ===
        (dealer.offer?.status === "DRAFT"
          ? dealer.offer.terms.id
          : dealer.grantEnd
            ? "continuation"
            : settings.defaultTemplate),
    ) ?? templates[0];
  const [templateId, setTemplateId] = useState(initial?.id ?? "");
  const [mode, setMode] = useState<string>(
    agreed ? "fixed" : dealer.grantEnd ? "grant" : liveBilling ? "fixed" : settings.defaultMode,
  );
  const [review, setReview] = useState<{
    data: FormData;
    terms: OfferTerms;
    end: string | null;
    first: string;
  } | null>(null);
  const [error, setError] = useState("");
  const template = templates.find((t) => t.id === templateId);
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
            const terms = liveBilling || agreed ? template : readTerms(data, templateId);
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
            defaultValue={
              agreed?.contact || usableEmail(dealer.email) ||
              usableEmail(dealer.offer?.contact ?? "")
            }
          />
          <Input
            label="Account owner email"
            name="ownerEmail"
            defaultValue={agreed?.contact}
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
              {templates.map((t) => (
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
              {!liveBilling && !agreed && (
                <option value="signup">From completed signup</option>
              )}
              <option value="fixed">Use an agreed end date</option>
            </select>
          </label>
          {mode === "fixed" && agreed ? (
            <label>
              Agreed first monthly payment
              <select className={selectClass} name="endLocal" defaultValue={agreed.firstDay + "T00:00"}>
                <option value={agreed.firstDay + "T00:00"}>{dateLabel(agreed.firstDay + "T12:00:00Z")}</option>
              </select>
            </label>
          ) : mode === "fixed" && (
            <Input
              label="Agreed free period end (Isle of Man time)"
              type="datetime-local"
              name="endLocal"
              required
            />
          )}
        </div>
        <p className="text-sm text-text-secondary">
          {termsText(
            mode === "signup" ? template : { ...template, freeMonths: 0 },
          )}
        </p>
        {liveBilling || agreed ? (
          <p className="text-sm text-text-secondary">
            Available first payment dates:{" "}
            {(agreed ? [agreed.firstDay] : firstDays).map((day) => dateLabel(day + "T12:00:00Z")).join(" or ")}
            .
          </p>
        ) : (
          <details key={template.id}>
            <summary>Override terms for this dealer</summary>
            <div className="mt-4">
              <OfferFields terms={template} />
            </div>
          </details>
        )}
        <Button disabled={busy} type="submit">
          Review invitation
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
                : "The first monthly payment is due at signup."}
          </p>
          <p>
            {review.end
              ? "First monthly payment"
              : "First monthly payment if signup is completed now"}
            : {dateLabel(review.first)}.
          </p>
          {(review.end || review.terms.freeMonths > 0) && (
            <p>A £0.01 card check is due when the dealer sets up billing.</p>
          )}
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
          {agreed && (!dealer.offer || dealer.offer.status === "DRAFT") && (
            <Button disabled={busy} onClick={() => {
              const draft = new FormData();
              review.data.forEach((value, key) => draft.set(key, value));
              draft.set("op", "save-draft");
              submit(draft, "Draft saved.");
            }}>Save draft</Button>
          )}
          <Button
            disabled={busy}
            onClick={() => submit(review.data, "Invitation sent.")}
          >
            Send invitation
          </Button>
        </section>
      )}
    </div>
  );
}

export function DealerBillingManager({
  dealers,
  settings,
  children,
  initialDealerId,
  liveBilling = false,
  readOnly = false,
  pilotDealerId,
  firstDays = [],
}: {
  liveBilling?: boolean;
  readOnly?: boolean;
  pilotDealerId?: string;
  firstDays?: string[];
  children?: ReactNode;
  initialDealerId?: string;
  dealers: BillingDealer[];
  settings: BillingSettings;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const [view, setView] = useState<View>("Dealers");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [selectedId, setSelectedId] = useState(initialDealerId ?? "");
  const editor = useRef<HTMLElement>(null);
  const lastManage = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (selectedId && view === "Dealers") editor.current?.focus();
  }, [selectedId, view]);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [claimPath, setClaimPath] = useState("");
  const selected = dealers.find((d) => d.id === selectedId);
  const dealerReadOnly = readOnly && (!pilotDealerId || selected?.id !== pilotDealerId);
  const busy = pending || dealerReadOnly;
  const offer = selected?.offer;
  const matches = dealers.filter(
    (d) =>
      matchesFilter(d, filter) &&
      [d.name, d.email, d.offer?.contact].some((v) =>
        v?.toLowerCase().includes(query.trim().toLowerCase()),
      ),
  );

  function submit(data: FormData, success: string) {
    if (readOnly && (dealerReadOnly || view !== "Dealers" || data.get("dealerId") !== pilotDealerId)) return;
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
      <p className="rounded-md border border-border bg-surface-subtle px-4 py-3 text-sm text-text-secondary">
        {readOnly && pilotDealerId
          ? "Live billing invitations are enabled only for the pilot dealer. Select Manage beside the pilot dealer to review and send its invitation."
          : readOnly
          ? "You can review dealer grants, offers and billing settings. Billing invitations and payment setup are paused pending the Ripple check."
          : liveBilling
          ? "Invitations go to the dealer. Ripple collects £49.99 monthly from the approved first payment date."
          : "Approved staging testers receive their own emails. Other dealer emails go to the admin performing the action. Scheduled reminders and collections are simulated."}
      </p>
      <Tabs
        value={view}
        onValueChange={(value) => {
          setView(value as View);
          setClaimPath("");
          setError("");
          setNotice("");
        }}
      >
        <TabsList aria-label="Billing views">
          {(["Dealers", "Offers", "Settings"] as const).map((v) => (
            <TabsTrigger key={v} value={v}>
              {v}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value={view} className="space-y-4">
          {error && (
            <p role="alert" className="text-text-error">
              {error}
            </p>
          )}
          {notice && <p role="status">{notice}</p>}
          {claimPath && (
            <a className="underline" href={claimPath}>
              Open invitation
            </a>
          )}
          {view !== "Dealers" ? (
            <BillingSettingsView
              liveBilling={liveBilling}
              key={JSON.stringify(settings)}
              settings={settings}
              submit={submit}
              busy={pending || readOnly}
              view={view}
            />
          ) : (
            <>
              <section className={panel} aria-label="Dealer directory">
                <div className="flex flex-wrap items-end gap-3">
                  <h2 className="mr-auto self-center text-lg font-semibold">
                    Dealer directory
                  </h2>
                  <Input
                    label="Search dealers"
                    placeholder="Search dealers or contacts"
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                  <label className="text-sm">
                    Dealer status
                    <select
                      className={selectClass}
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                    >
                      <option value="">All dealers</option>
                      <option value="available">Needs an invitation</option>
                      <option value="expiring">
                        Grant ends within 14 days
                      </option>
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
                <AdminTable>
                  <TableHeader>
                    <TableRow>
                      {["Dealer", "Access", "Billing contact", "Offer"].map(
                        (heading) => (
                          <TableHead key={heading}>{heading}</TableHead>
                        ),
                      )}
                      <TableHead>
                        <span className="sr-only">Actions</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {matches.map((d) => {
                      const contact =
                        usableEmail(d.email) ||
                        usableEmail(d.offer?.contact ?? "");
                      return (
                        <TableRow
                          key={d.id}
                          data-state={
                            d.id === selectedId ? "selected" : undefined
                          }
                        >
                          <TableCell>
                            <AdminRecordLink
                              external
                              href={dealerAdminHref(d.id)}
                              className="font-medium"
                            >
                              {d.name}{" "}
                              <ArrowUpRight
                                className="inline size-3.5"
                                aria-hidden="true"
                              />
                            </AdminRecordLink>
                            {d.paused && (
                              <span className="block text-xs text-text-tertiary">
                                Account disabled
                              </span>
                            )}
                          </TableCell>
                          <TableCell>
                            <span
                              className={
                                d.paid
                                  ? "text-[#76cc9b]"
                                  : d.grantEnd || d.preview
                                    ? "text-text-secondary"
                                    : "text-[#ff8181]"
                              }
                            >
                              {d.preview
                                ? "Admin preview"
                                : d.paid
                                  ? "Paid"
                                  : d.grantEnd
                                    ? "Free grant"
                                    : "No access"}
                            </span>
                            {d.grantEnd && (
                              <span className="block text-xs text-text-tertiary">
                                {dateLabel(d.grantEnd)}
                              </span>
                            )}
                          </TableCell>
                          <TableCell>
                            {contact || (
                              <Badge variant="warning">Contact needed</Badge>
                            )}
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={
                                ["DRAFT", "INVITED"].includes(
                                  d.offer?.status ?? "",
                                )
                                  ? "info"
                                  : "neutral"
                              }
                            >
                              {d.offer
                                ? (labels[d.offer.status] ?? d.offer.status)
                                : "No offer"}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-expanded={selectedId === d.id}
                              onClick={(e) => {
                                lastManage.current = e.currentTarget;
                                setSelectedId(d.id);
                                editor.current?.focus();
                                setClaimPath("");
                                setNotice("");
                                setError("");
                              }}
                            >
                              Manage
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                    {!matches.length && (
                      <TableRow>
                        <AdminTableEmpty colSpan={5}>
                          No matching dealers.
                        </AdminTableEmpty>
                      </TableRow>
                    )}
                  </TableBody>
                </AdminTable>
              </section>
              {selected && (
                <section
                  className={`${panel} border-l-4 border-l-neon-blue-500`}
                  key={selected.id}
                  ref={editor}
                  tabIndex={-1}
                  aria-label="Selected dealer"
                >
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="text-lg font-semibold">{selected.name}</h3>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setSelectedId("");
                        setClaimPath("");
                        setNotice("");
                        setError("");
                        lastManage.current?.focus();
                      }}
                    >
                      Close
                    </Button>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <DealerAccountBadge tier={selected.tier}>
                      {getDealerPackageLabel(selected.tier)}
                    </DealerAccountBadge>
                    <AdminRecordLink
                      external
                      href={dealerAdminHref(selected.id)}
                    >
                      Manage dealer profile and grant{" "}
                      <ArrowUpRight
                        aria-hidden="true"
                        className="inline size-3.5"
                      />
                    </AdminRecordLink>
                  </div>
                  {!selected.preview && (
                    <form
                      className="flex flex-wrap items-end gap-3"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const data = new FormData(event.currentTarget);
                        data.set("op", "contact");
                        data.set("dealerId", selected.id);
                        submit(data, "Billing contact saved.");
                      }}
                    >
                      <Input
                        label="Billing contact email"
                        name="email"
                        type="email"
                        required
                        maxLength={254}
                        defaultValue={
                          usableEmail(selected.email) ||
                          usableEmail(offer?.contact ?? "")
                        }
                      />
                      <Button disabled={busy} type="submit" variant="ghost">
                        Save billing contact
                      </Button>
                    </form>
                  )}
                  {!selected.paid &&
                    !selected.preview &&
                    (!offer ||
                      (!offer.ripplePending &&
                        ["DRAFT", "CANCELLED", "WITHDRAWN", "ON_HOLD"].includes(
                          offer.status,
                        ))) && (
                      <details className={panel}>
                        <summary>
                          {offer?.status === "ON_HOLD"
                            ? "Manage outreach hold"
                            : "Put dealer outreach on hold"}
                        </summary>
                        <p>
                          Pause invitations, reminders and automatic
                          continuation. Existing free access ends on the grant
                          date shown.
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
                        <strong>{labels[offer.status] ?? offer.status}</strong>{" "}
                        ·{" "}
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
                        {offer.ripplePending && (
                          <p>
                            Ripple checkout has started. Awaiting confirmation.
                          </p>
                        )}
                        {offer.status === "INVITED" && !offer.ripplePending && (
                          <>
                            <Button
                              disabled={busy}
                              variant="ghost"
                              onClick={() =>
                                act("resend", "Invitation sent again.")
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
                        {!offer.ripplePending &&
                          ["INVITED", "ARRANGED", "ACTIVE"].includes(
                            offer.status,
                          ) && (
                            <Button
                              disabled={busy}
                              variant="ghost"
                              onClick={() =>
                                act("remind", "Reminder check complete.")
                              }
                            >
                              {liveBilling
                                ? "Send reminder"
                                : "Simulate reminder"}
                            </Button>
                          )}
                        {!liveBilling &&
                          ["ARRANGED", "ACTIVE", "FAILED"].includes(
                            offer.status,
                          ) && (
                            <>
                              <Button
                                disabled={busy}
                                variant="ghost"
                                onClick={() =>
                                  act(
                                    "collect",
                                    "Simulated collection recorded.",
                                  )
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
                      Prepare a claimable dealer account before issuing an
                      offer.
                    </p>
                  ) : selected.paused ? (
                    <p>
                      This dealer account is disabled. Outreach can be held
                      here.
                    </p>
                  ) : selected.paid ? (
                    <p>This dealer already has paid membership.</p>
                  ) : (
                    (!offer ||
                      (!offer.ripplePending &&
                        ["DRAFT", "CANCELLED", "WITHDRAWN", "INVITED"].includes(
                          offer.status,
                        ))) && (
                      <IssueOffer
                        key={`${offer?.id ?? selected.id}-${selected.email}`}
                        dealer={selected}
                        liveBilling={liveBilling}
                        firstDays={firstDays}
                        busy={busy}
                        submit={submit}
                        settings={settings}
                      />
                    )
                  )}
                </section>
              )}
              <details className={panel}>
                <summary className="cursor-pointer font-semibold">
                  Account invitations &amp; history
                </summary>
                {children}
              </details>
            </>
          )}
        </TabsContent>
      </Tabs>
    </section>
  );
}
