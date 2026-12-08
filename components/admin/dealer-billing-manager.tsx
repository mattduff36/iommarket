"use client";

import {
  Fragment,
  useEffect,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { formatGrantEnd } from "@/lib/dealers/billing/grant-dates";
import { IssueOffer } from "./dealer-invitation-offers";
import { BillingEmailEditor, FreeGrantEditor } from "./dealer-invitation-editors";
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
} from "@/lib/dealers/billing/types";
import {
  dateLabel,
  panel,
  selectClass,
  termsText,
} from "./billing-offer-fields";
import { BillingSettingsView } from "./billing-settings";

type View = "Dealers" | "Offers" | "Settings";
const labels: Record<string, string> = {
  ON_HOLD: "Invitations paused",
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
  if (filter === "missing") {
    return !(usableEmail(d.email) || usableEmail(d.offer?.contact ?? ""));
  }
  if (filter === "expiring") {
    const remaining = d.grantEnd ? Date.parse(d.grantEnd) - Date.now() : -1;
    return remaining >= 0 && remaining <= 14 * 86400000;
  }
  if (filter === "available") {
    return !d.offer || ["CANCELLED", "WITHDRAWN"].includes(d.offer.status);
  }
  return !filter || d.offer?.status === filter;
}

export function DealerBillingManager({
  dealers,
  settings,
  children,
  progressByDealer,
  initialDealerId,
  liveBilling = false,
  readOnly = false,
  pilotDealerId,
}: {
  liveBilling?: boolean;
  readOnly?: boolean;
  pilotDealerId?: string;
  children?: ReactNode;
  progressByDealer: Record<string, { status: string; timeline: ReactNode; accountOnlyCompleted?: boolean }>;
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
  const [expandedDealerId, setExpandedDealerId] = useState<string | null>(null);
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
          ? "Invitations go to the dealer. Review the signup amount, monthly price and first payment date before sending."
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
                      {["Dealer", "Access", "Billing contact", "Offer", "Invitation progress"].map(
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
                      const progress = progressByDealer[d.id];
                      const expanded = expandedDealerId === d.id;
                      const prepareBilling = progress?.accountOnlyCompleted && (!d.offer || ["DRAFT", "WITHDRAWN", "CANCELLED"].includes(d.offer.status));
                      return (
                        <Fragment key={d.id}>
                          <TableRow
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
                            </TableCell>
                            <TableCell>
                              <span
                                className={d.grantEnd ? "text-text-secondary" : "text-text-tertiary"}
                              >
                                {d.grantEnd ? "Free grant" : "No access"}
                              </span>
                              {d.grantEnd && (
                                <span className="block text-xs text-text-tertiary">
                                  {formatGrantEnd(new Date(d.grantEnd))}
                                </span>
                              )}
                            </TableCell>
                            <TableCell>
                              {contact || (
                                <Badge variant="neutral">Missing</Badge>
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
                                {d.offer && d.offer.status !== "ON_HOLD"
                                  ? (labels[d.offer.status] ?? d.offer.status)
                                  : "N/A"}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              <button
                                type="button"
                                className="inline-flex items-center gap-2 text-left text-sm font-medium hover:underline focus-visible:underline"
                                aria-expanded={expanded}
                                aria-controls={`progress-${d.id}`}
                                aria-label={`Invitation progress for ${d.name}: ${progress?.status ?? "No invitation"}`}
                                onClick={() => setExpandedDealerId(expanded ? null : d.id)}
                              >
                                <span aria-hidden="true">{expanded ? "▾" : "▸"}</span>
                                {progress?.status ?? "No invitation"}
                              </button>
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
                                {prepareBilling ? "Prepare billing invitation" : "Manage"}
                              </Button>
                            </TableCell>
                          </TableRow>
                          <TableRow id={`progress-${d.id}`} hidden={!expanded}>
                            <TableCell colSpan={6} className="whitespace-normal">
                              {expanded && (
                                <section className="rounded-md border border-border bg-surface-subtle p-4" aria-label={`Invitation history for ${d.name}`}>
                                  <h3 className="mb-3 font-semibold">Invitation history · {d.name}</h3>
                                  {progress?.timeline ?? <p className="text-sm text-text-secondary">No invitation recorded for this dealer.</p>}
                                </section>
                              )}
                            </TableCell>
                          </TableRow>
                        </Fragment>
                      );
                    })}
                    {!matches.length && (
                      <TableRow>
                        <AdminTableEmpty colSpan={6}>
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
                  <div className="space-y-4 border-t border-border pt-4">
                    <h4 className="font-semibold">Invitation review</h4>
                    <div className="grid gap-4 md:grid-cols-2">
                      <BillingEmailEditor key={selected.email} dealer={selected} busy={busy} submit={submit} />
                      <FreeGrantEditor key={selected.grantEnd ?? "none"} dealer={selected} busy={busy} submit={submit} />
                    </div>
                    {offer?.status === "ON_HOLD" ? (
                      <Button disabled={busy} variant="ghost" onClick={() => act("resume", "Invitations enabled for this dealer.")}>
                        Enable invitations
                      </Button>
                    ) : (!offer || (!offer.ripplePending && ["DRAFT", "CANCELLED", "WITHDRAWN", "INVITED"].includes(offer.status))) && (
                      <IssueOffer
                        key={JSON.stringify([selected.id, offer?.id, offer?.status, selected.email, selected.grantEnd])}
                        dealer={selected}
                        busy={busy}
                        submit={submit}
                      />
                    )}
                  </div>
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
