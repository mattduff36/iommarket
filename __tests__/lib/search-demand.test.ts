import { beforeEach, describe, expect, it, vi } from "vitest";
import { searchDemandCriteria } from "@/lib/analytics/search-demand-criteria";
import { recordSearchDemand } from "@/lib/analytics/record-search-demand";
const mocks=vi.hoisted(() => ({ write: vi.fn(), consent: vi.fn(), limit: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { $executeRaw: mocks.write } }));
vi.mock("@/lib/analytics/contact-visit", () => ({ contactAnalyticsAllowed: mocks.consent }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: mocks.limit }));
vi.mock("@/lib/privacy/viewer-hash", () => ({ getViewerHashSecret: () => "test" }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for":"192.0.2.12","x-vercel-forwarded-for":"192.0.2.12" }) }));
const catalogue = [["Ford","Fiesta"],["Volkswagen","Touareg"],["BMW","3 Series"]] as const;
const id="2db35489-f10a-42fb-a795-999d01729bbd";

describe("search demand", () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.consent.mockResolvedValue(true); mocks.limit.mockResolvedValue({allowed:true}); });
  it("recognises complete typed catalogue terms and filter values across vehicle categories", () => {
    expect(searchDemandCriteria({ q:" BLUE   ford fiesta automatic ", make:"Volkswagen", model:"Touareg", maxPrice:"20000", transmission:"Automatic" },catalogue))
      .toEqual({term:"Blue Ford Fiesta Automatic", make:"Volkswagen", model:"Touareg", maxPrice:"20000", transmission:"Automatic"});
    expect(searchDemandCriteria({q:"BMW 3 Series",category:"van",minPayload:"500",minBerths:"2"},catalogue))
      .toEqual({term:"BMW 3 Series",category:"van",minPayload:"500"});
  });
  it.each(["someone@example.com","07624 123456","AB12 CDE","Ford Fiesta John Smith","https://example.test/ford","automatic 07624123456"])("discards the entire unknown phrase %s", q => {
    expect(searchDemandCriteria({q, make:"personal name",model:"private", region:"unexpected",minPrice:"07624123456"},catalogue)).toEqual({term:"Other search text",make:"Other make",model:"Other model"});
  });
  it("accepts a server result of zero and inserts once per submission, without address or visitor fields", async () => {
    await recordSearchDemand(id,{term:"Ford"},0,Date.now());
    const [sql,...params]=mocks.write.mock.calls[0];
    expect(sql.join("?")).toContain('ON CONFLICT ("id") DO NOTHING');
    expect(params).toEqual([id,expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),'{"term":"Ford"}',0]);
    expect(mocks.limit.mock.calls[0][0]).toMatch(/^[a-f0-9]{64}$/);
  });
  it("checks consent again at recording, enforces expiry and excludes exempt or rate-limited traffic", async () => {
    mocks.consent.mockResolvedValueOnce(false);
    await recordSearchDemand(id,{},4,Date.now());
    await recordSearchDemand(id,{},4,Date.now()-610_000);
    await recordSearchDemand("bad",{},4,Date.now());
    mocks.limit.mockResolvedValueOnce({allowed:false}).mockResolvedValueOnce({allowed:true,exemption:"ip"});
    await recordSearchDemand(id,{},4,Date.now());
    await recordSearchDemand(id,{},4,Date.now());
    expect(mocks.write).not.toHaveBeenCalled();
  });
});
