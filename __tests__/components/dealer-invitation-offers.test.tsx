// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IssueOffer } from "@/components/admin/dealer-invitation-offers";
import type { BillingDealer } from "@/lib/dealers/billing/types";
import { DealerCurrentOffer } from "@/components/admin/dealer-current-offer";
import { defaults, type BillingOffer } from "@/lib/dealers/billing/types";

const dealer: BillingDealer = {
  id: "dealer", slug: "sample-motors", name: "Sample Motors", email: "billing@example.org",
  tier: "PRO", paid: false, preview: false, paused: false, grantEnd: "2027-03-01T00:00:00.000Z", offer: null,
};

describe("dealer invitation offers", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-08T14:00:00Z")); });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it.each([true, false])("allows editing the onboarding address, existing account=%s", existing => {
    const submit = vi.fn();
    const row = existing ? {...dealer,accountEmail:dealer.email} : {...dealer,slug:"bcc-cars",
      agreedOffer:{firstDay:"2027-12-07",contact:"sales@bcccars.im"},email:"updated@example.org"};
    render(<IssueOffer dealer={row} submit={submit} busy={false}/>);
    const input = screen.getByLabelText(/Account owner email/);
    expect(input).not.toHaveAttribute("readonly");
    expect(input).toHaveValue(row.email);
    fireEvent.change(input,{target:{value:"edited@example.org"}});
    fireEvent.click(screen.getByRole("button",{name:"Save draft"}));
    expect(submit.mock.calls[0][0].get("contact")).toBe("edited@example.org");
  });

  it("saves without sending, restores a draft and reviews the dealer email once",()=>{
    const submit=vi.fn();
    const {unmount}=render(<IssueOffer dealer={{...dealer,email:""}} submit={submit} busy={false}/>);
    fireEvent.click(screen.getByRole("button",{name:"Save draft"}));
    expect(submit.mock.calls[0][0].get("op")).toBe("save-draft");
    expect(screen.queryByTitle("Dealer invitation email")).toBeNull();
    unmount();
    const saved:BillingOffer={id:"draft",status:"DRAFT",updatedAt:"2026-12-08T14:00:00.000Z",
      contact:"draft@example.org",terms:defaults.templates[0],mode:"fixed",firstDue:null,
      fixedEnd:"2027-03-03T00:00:00.000Z",nextDue:null,paidCount:0,history:[]};
    render(<IssueOffer dealer={{...dealer,offer:saved}} busy={false} submit={submit}/>);
    const input=screen.getByLabelText(/Account owner email/);
    expect(input).toHaveValue(saved.contact);
    fireEvent.click(screen.getByRole("button",{name:"Review invitation"}));
    const preview=screen.getByRole("region",{name:"Invitation preview"});
    expect(preview).toHaveTextContent("Your dealer invitation for Sample Motors");
    const frame=within(preview).getByTitle("Dealer invitation email");
    expect(frame).toHaveAttribute("sandbox","");
    const body=frame.getAttribute("srcdoc")!;
    expect(body).toContain("3 March 2027");
    expect(body).toContain("1p card check");
    expect(body).not.toMatch(/href=|token=/);
    expect(submit).toHaveBeenCalledTimes(1);
    fireEvent.change(input,{target:{value:"changed@example.org"}});
    expect(screen.queryByTitle("Dealer invitation email")).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"Update draft"}));
    const data=submit.mock.calls[1][0];
    expect(data.get("expectedUpdatedAt")).toBe(saved.updatedAt);
    expect(data.get("contact")).toBe("changed@example.org");
    expect(data.get("op")).toBe("save-draft");
  });
  it("shows only eligible collection dates and passes the reviewed Ripple code to the action", () => {
    const submit = vi.fn();
    render(<IssueOffer dealer={dealer} submit={submit} busy={false} />);
    const dates = within(screen.getByRole("group", { name: "First monthly collection" }));
    expect(dates.getAllByRole("radio")).toHaveLength(1);
    expect(dates.getByRole("radio", { name: "3 March 2027" })).toBeChecked();
    fireEvent.change(screen.getByLabelText(/Account owner email/), { target: { value: "owner@example.org" } });
    fireEvent.click(screen.getByRole("button", { name: "Review invitation" }));
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Send invitation" }));
    const data: FormData = submit.mock.calls[0][0];
    expect(data.get("packageCode")).toBe("F29B7525A9874FD9");
    expect(data.get("expectedGrantEnd")).toBe(dealer.grantEnd);
    expect(data.get("contact")).toBe("owner@example.org");
    expect(data.get("ownerEmail")).toBe("owner@example.org");
  });

  it("shows the upfront amount and delay before confirming a rolling package", () => {
    const submit = vi.fn();
    render(<IssueOffer dealer={{ ...dealer, grantEnd: null }} submit={submit} busy={false} />);
    fireEvent.click(screen.getByRole("radio", { name: /Dealer Starter/ }));
    fireEvent.click(screen.getByRole("radio", { name: "Count from sign-up" }));
    expect(screen.getByRole("radio", { name: "1 month" })).toBeChecked();
    expect(screen.getByText("£1.00 at sign-up")).toBeVisible();
    expect(screen.getByText("Monthly payments start 1 calendar month after sign-up")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Review invitation" }));
    fireEvent.click(screen.getByRole("button", { name: "Send invitation" }));
    expect(submit.mock.calls[0][0].get("packageCode")).toBe("BB930FFCDBF14D05");
  });
  it("explains the immediate Pro grant tier change before sending a Starter offer", () => {
    render(<IssueOffer dealer={dealer} submit={vi.fn()} busy={false} />);
    const notice = /access switches from Dealer Pro to Dealer Starter immediately/i;
    expect(screen.queryByText(notice)).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /Dealer Starter/ }));
    expect(screen.getByRole("radio", { name: "3 March 2027" })).toBeChecked();
    expect(screen.getByText(notice)).toHaveTextContent(/1 March 2027/i);
    fireEvent.click(screen.getByRole("button", { name: "Review invitation" }));
    expect(screen.getByRole("region", {name: "Invitation preview"})).toHaveTextContent(notice);
  });

  it("clears a reviewed invitation when switching to a different payment start", () => {
    render(<IssueOffer dealer={dealer} submit={vi.fn()} busy={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Review invitation" }));
    fireEvent.click(screen.getByRole("radio", { name: "Count from sign-up" }));
    expect(screen.getByRole("radio", { name: "3 months" })).toBeChecked();
    expect(screen.queryByRole("radio", { name: "1 month" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send invitation" })).toBeNull();
  });

  it("uses the dealer's dedicated Ripple link when it replaces a general date", () => {
    const submit = vi.fn();
    render(<IssueOffer dealer={{ ...dealer, slug: "van-mossel-motor-mall", grantEnd: null }} submit={submit} busy={false} />);
    expect(screen.getAllByRole("radio", { name: "2 January 2027" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Review invitation" }));
    fireEvent.click(screen.getByRole("button", { name: "Send invitation" }));
    expect(submit.mock.calls[0][0].get("packageCode")).toBe("C0B42DA1FA3D4125");
  });

  it("blocks review when the current grant outlasts all registered offers", () => {
    render(<IssueOffer dealer={{ ...dealer, grantEnd: "2029-01-01T00:00:00Z" }} submit={vi.fn()} busy={false} />);
    expect(screen.getByRole("radio", { name: /Dealer Pro/ })).toBeDisabled();
    expect(screen.getByText(/No registered invitation offer is available/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Review invitation" })).toBeDisabled();
  });

  it("explains when a draft grant ends and shows collection metrics once billing is active", () => {
    const offer: BillingOffer = {
      id: "offer", contact: dealer.email, terms: defaults.templates[0], status: "DRAFT",
      mode: "fixed", fixedEnd: "2027-03-03T00:00:00Z", firstDue: "2027-03-03T00:00:00Z",
      nextDue: null, paidCount: 0, history: [],
    };
    const { rerender } = render(
      <DealerCurrentOffer offer={offer} grantEnd={dealer.grantEnd} statusLabel="Draft offer">{null}</DealerCurrentOffer>,
    );
    expect(screen.getByText(/Free grant access continues until/)).toHaveTextContent(/1 March 2027/);
    expect(screen.getByText("3 March 2027")).toBeVisible();
    expect(screen.queryByText("Successful collections")).not.toBeInTheDocument();
    rerender(
      <DealerCurrentOffer offer={{ ...offer, status: "ACTIVE", paidCount: 1 }} grantEnd={null} statusLabel="Payments active">{null}</DealerCurrentOffer>,
    );
    expect(screen.getByText("Successful collections")).toBeVisible();
  });
});
