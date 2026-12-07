import { headers } from "next/headers";
import { createHmac } from "node:crypto";
import { db } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import { getViewerHashSecret } from "@/lib/privacy/viewer-hash";
import { contactAnalyticsAllowed } from "./contact-visit";
import { londonDate } from "./london-date";

export const submissionId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Called only with the encrypted closure of the rendered search results. No caller-supplied result count.
export async function recordSearchDemand(id: string, criteria: Record<string,string>, total: number, issued: number) {
  if (!submissionId.test(id) || Date.now() - issued > 10 * 60_000 || issued > Date.now()) return;
  if (!await contactAnalyticsAllowed()) return;
  const request = await headers();
  const ip = request.get(process.env.VERCEL ? "x-vercel-forwarded-for" : "x-forwarded-for");
  const secret = getViewerHashSecret();
  if (!ip || !secret) return;
  const day = londonDate(new Date(issued));
  const key = createHmac("sha256",secret).update("search-demand|" + day + "|" + ip).digest("hex");
  const limit = await checkRateLimit(key, { policy: "search-demand", windowMs: 60_000, maxRequests: 30 });
  if (!limit.allowed || limit.exemption) return;
  await db.$executeRaw`INSERT INTO "SearchDemand" ("id", "day", "criteria", "resultCount")
    VALUES (${id}::uuid, ${day}::date, ${JSON.stringify(criteria)}::jsonb, ${total}) ON CONFLICT ("id") DO NOTHING`;
}
