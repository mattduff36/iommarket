import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { IslandVanLinks } from "@/components/marketplace/search/island-van-links";

vi.mock("@/components/navigation/link", () => ({ default: "a" }));

describe("Island van discovery in initial HTML", () => {
  const east = { slug: "iom-east", name: "IOM East" };
  const listings = [
    { id: "dealer", title: "Dealer van", status: "LIVE", region: east },
    { id: "private", title: "Private van", status: "LIVE", region: { slug: "iom-north", name: "IOM North" } },
    { id: "uk", title: "Manx dealer van in UK", status: "LIVE", region: { slug: "uk", name: "UK" } },
    { id: "missing", title: "No region", status: "LIVE", region: null },
    { id: "unknown", title: "Unknown", status: "LIVE", region: { slug: "iom-other", name: "Island" } },
    ...["SOLD", "DRAFT", "ADMIN_PREVIEW", "EXPIRED"].map((status) => ({ id: status, title: status, status, region: east })),
  ];

  it("links only live vans in established Island regions and keeps a path to broad results", () => {
    const html = renderToStaticMarkup(<IslandVanLinks listings={listings} />);
    expect(html).toContain('href="/listings/dealer"');
    expect(html).toContain('href="/listings/private"');
    expect(html.match(/href="\/listings\//g)).toHaveLength(2);
    expect(html).toContain('href="#van-results"');
  });

  it("qualifies the empty state to the first results", () => {
    const html = renderToStaticMarkup(<IslandVanLinks listings={listings.slice(2)} />);
    expect(html).toContain("No live vans in the first results");
    expect(html).not.toContain('href="/listings/');
  });
});
