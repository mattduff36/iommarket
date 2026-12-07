import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { classifyLaunchRoute } from "@/lib/launch/route-class";
import { FOOTER_NAV_ITEMS } from "@/lib/navigation";
import { getAllPolicyDocuments } from "@/lib/policies/loader";
import {
  LEGAL_NAV_ITEMS,
  LEGAL_ROUTES,
  POLICY_DEFINITIONS,
  buildBundleVersion,
  isLegalRoute,
} from "@/lib/policies/registry";
import { POLICY_SLUGS } from "@/lib/policies/types";
import {
  COMPANY,
  getDataControllerReference,
} from "@/lib/policy/company";

const PLACEHOLDER_RE = /\[[A-Z0-9 _-]+\]/g;
describe("POL-DOC-001 canonical policy corpus", () => {
  const documents = getAllPolicyDocuments();

  it("publishes all policies with per-document versions and hashes", () => {
    expect(documents.map((doc) => doc.slug)).toEqual([...POLICY_SLUGS]);
    for (const doc of documents) {
      if (doc.slug === "cookies") {
        expect(doc.version).toBe("2026-12-07.1");
        expect(doc.effectiveDate).toBe("7 December 2026");
      } else {
        expect(doc.version).toMatch(/^2026-(08-\d{2}|09-23|10-03)\.\d+$/);
        expect(doc.effectiveDate).toMatch(/^(14 August 2026|23 September 2026|3 October 2026|on launch)$/);
      }
      expect(doc.markdown.length).toBeGreaterThan(400);
      expect(doc.contentHash).toMatch(/^[a-f0-9]{64}$/);
      expect(doc.markdown).toContain(COMPANY.companyNumber);
      expect(doc.markdown).toContain("Ny Croityn");
      expect(doc.markdown).toContain("Bay View Road");
      expect(doc.markdown).toContain("Port Erin");
      expect(doc.markdown).toContain("IM9 6NA");
      expect(doc.markdown).toContain(COMPANY.email);
    }
  });

  it("POL-PRICE-001 uses displayed checkout prices and treats N/S as the written-off exception", () => {
    const joined = documents.map((doc) => doc.markdown).join("\n");
    expect(joined).toMatch(/price displayed at checkout/i);
    expect(joined).toMatch(/launch offer/i);
    expect(joined).not.toMatch(/£4\.99|£5\.00|£29\.99|£49\.99/);
    expect(joined).not.toMatch(/standard private (vehicle )?Listing (fee )?is £5\b/i);
    expect(joined).toMatch(/permitted exception/);
    expect(joined).toContain("Vehicle Check");
    expect(joined).toContain("Supabase");
    expect(joined).toContain("Vercel");
    expect(joined).toContain("Cloudinary");
    expect(joined).toContain("Resend");
    expect(joined).toContain("Ripple");
    expect(joined).not.toContain("password (stored in encrypted form)");
    expect(joined).not.toContain(
      "By continuing to use the Platform, and where relevant by providing your consent",
    );
    expect(joined).toMatch(/car, van, motorbike or motorhome/i);
    expect(joined).not.toMatch(/trailer, or other vehicle/i);
    const terms = documents.find((doc) => doc.slug === "terms")?.markdown ?? "";
    expect(terms).toMatch(/Isle of Man or the United Kingdom/);
    expect(joined).toMatch(/United Kingdom/);
    expect(joined).toMatch(/last approved details/);
    expect(joined).toMatch(/requires the buyer to sign in/);
    expect(joined).toMatch(/Staff complete the provider cancellation/);
    expect(joined).not.toMatch(/Account settings/);
    expect(joined).not.toMatch(/Priority moderation/);
    expect(joined).not.toMatch(/1-2 days|1–2 days/);
  });

  it("contains no unresolved legal placeholders", () => {
    const leftovers = documents.flatMap((doc) =>
      [...(doc.markdown.match(PLACEHOLDER_RE) ?? [])],
    );
    expect(leftovers).toEqual([]);
    expect(getDataControllerReference({})).toBeNull();
  });

  it("builds deterministic bundle versions in registry order", () => {
    expect(buildBundleVersion("AGE_18")).toBe("AGE_18:1");
    expect(buildBundleVersion("ACCOUNT_BUNDLE")).toBe(
      "ACCOUNT_BUNDLE:privacy=2026-08-17.2|terms=2026-09-23.1|acceptable-use=2026-08-17.2",
    );
    expect(buildBundleVersion("LISTING_BUNDLE")).toBe(
      "LISTING_BUNDLE:private-seller-terms=2026-09-23.1|acceptable-use=2026-08-17.2|refunds=2026-09-23.1",
    );
    expect(buildBundleVersion("DEALER_BUNDLE")).toBe(
      "DEALER_BUNDLE:dealer-terms=2026-09-23.1|acceptable-use=2026-08-17.2|refunds=2026-09-23.1",
    );
  });

  it("changes only bundles containing the revised policy MD-ARCH-001", () => {
    const versions = Object.fromEntries(
      POLICY_SLUGS.map((slug) => [slug, POLICY_DEFINITIONS[slug].version]),
    ) as Record<(typeof POLICY_SLUGS)[number], string>;
    const revised = { ...versions, privacy: "privacy-next" };

    expect(buildBundleVersion("ACCOUNT_BUNDLE", revised)).not.toBe(
      buildBundleVersion("ACCOUNT_BUNDLE", versions),
    );
    expect(buildBundleVersion("LISTING_BUNDLE", revised)).toBe(
      buildBundleVersion("LISTING_BUNDLE", versions),
    );
    expect(buildBundleVersion("DEALER_BUNDLE", revised)).toBe(
      buildBundleVersion("DEALER_BUNDLE", versions),
    );
  });

  it("exposes legal routes in navigation, sitemap, and the launch gate", () => {
    for (const href of LEGAL_ROUTES) {
      expect(FOOTER_NAV_ITEMS.some((item) => item.href === href)).toBe(true);
      expect(isLegalRoute(href)).toBe(true);
      expect(classifyLaunchRoute(href)).toBe("legal");
    }
    expect(LEGAL_NAV_ITEMS).toHaveLength(8);

    const sitemap = readFileSync(
      resolve(process.cwd(), "app", "catalogue", "sitemap.ts"),
      "utf8",
    );
    for (const href of LEGAL_ROUTES) {
      expect(sitemap).toContain(`"${href}"`);
    }
  });

  it("does not allow CMS overrides on legal routes", () => {
    for (const slug of POLICY_SLUGS) {
      const page = readFileSync(
        resolve(
          process.cwd(),
          "app",
          "(public)",
          slug,
          "page.tsx",
        ),
        "utf8",
      );
      expect(page).not.toContain("getPublishedPage");
      expect(page).toContain("PolicyDocumentPage");
    }
  });
});
