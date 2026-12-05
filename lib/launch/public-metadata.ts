import type { MetadataRoute } from "next";
import { shouldEnforceLaunchGate } from "@/lib/launch/gate";
import type { RuntimeEnv } from "@/lib/runtime-env";
import { isSearchIndexingEnabled } from "@/lib/seo/indexing-policy";
import { buildCanonicalUrl } from "@/lib/seo/structured-data";

const CRAWLABLE_RULES = {
  userAgent: "*",
  allow: "/",
  disallow: ["/admin", "/api", "/dealer/trade"],
};

export function buildLaunchRobots(
  env: RuntimeEnv = process.env,
  now = Date.now(),
): MetadataRoute.Robots {
  if (shouldEnforceLaunchGate(env, now)) {
    return {
      rules: {
        userAgent: "*",
        disallow: "/",
      },
    };
  }

  if (!isSearchIndexingEnabled(env, now)) {
    return { rules: CRAWLABLE_RULES };
  }

  return {
    rules: {
      ...CRAWLABLE_RULES,
      allow: [
        "/",
        "/api/media/listing-photo?imageId=*&source=listing&mode=fill&frame=gallery&w=",
        "/api/media/listing-photo?imageId=*&source=listing&mode=fit&frame=gallery&w=",
        "/api/media/listing-photo?imageId=*&source=listing&mode=social&frame=social&w=1200$",
      ],
    },
    sitemap: buildCanonicalUrl("/sitemap.xml"),
  };
}

export async function buildLaunchSitemap(
  env: RuntimeEnv,
  loadLiveEntries: () => Promise<MetadataRoute.Sitemap>,
  now = Date.now(),
): Promise<MetadataRoute.Sitemap> {
  if (!isSearchIndexingEnabled(env, now)) return [];
  return loadLiveEntries();
}
