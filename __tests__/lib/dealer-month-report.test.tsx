import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DealerMonthReport } from "@/components/admin/analytics/dealer-month-report";
import { dealerMonthRange } from "@/lib/analytics/dealer-month";
vi.mock("@/lib/db", () => ({ db: {} }));

it("uses the London month of the first visit through GMT and BST, including today", () => {
  const now = new Date("2026-06-30T23:15:00Z");
  const range=dealerMonthRange(undefined,now);
  expect(range).toMatchObject({month:"2026-07",since:new Date("2026-06-30T23:00:00Z"),until:now});
  expect(dealerMonthRange("2026-03",now)).toMatchObject({since:new Date("2026-03-01T00:00:00Z"),until:new Date("2026-03-31T23:00:00Z")});
  expect(dealerMonthRange("2025-12",now).until).toEqual(new Date("2026-01-01T00:00:00Z"));
});
it("offers both dealers and distinguishes an empty measured month from a period before attribution began", () => {
  const now=new Date("2026-12-07T18:00:00Z"), first=new Date("2026-12-07T09:00:00Z");
  const report={...dealerMonthRange(undefined,now),first,selected:"two",rows:[],dealers:[{id:"one",name:"Dealer One"},{id:"two",name:"Dealer Two"}]};
  const html=renderToStaticMarkup(<DealerMonthReport range="30d" report={report} />);
  expect(html).toContain("Dealer One");expect(html).toContain("Dealer Two");expect(html).toContain("partial coverage");
  expect(html).toContain("0 measured dealer visits");expect(html).toContain("2026-12-07");
  const old=renderToStaticMarkup(<DealerMonthReport range="30d" report={{...report,...dealerMonthRange("2026-11",now)}} />);
  expect(old).toContain("predates coverage");expect(old).not.toContain("0 measured dealer visits");
});
