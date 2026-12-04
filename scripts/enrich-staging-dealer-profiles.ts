import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { Client } from "pg";
import { isAllowedPreviewDatabaseUrl, isAllowedPreviewSupabaseUrl } from "./wipe-preview-marketplace/target";
import profiles from "./dealer-profile-staging-data.json";

const staging = "https://itrader.dev";
const fields = ["bio", "phone", "website", "logoUrl"] as const;
type Field = (typeof fields)[number];
type ProfileRow = Record<Field, string | null> & { id: string };
const isBlank = (value: string | null) => !value?.trim();

async function run() {
  const args = process.argv.slice(2);
  const apply = args.length === 1 && args[0] === "--apply-staging";
  if (args.length && !apply) throw new Error("Use no arguments for a dry run or --apply-staging.");
  const env = parseEnv(readFileSync(".env.local", "utf8"));
  const connectionString = env.DATABASE_URL;
  if (!connectionString || !isAllowedPreviewDatabaseUrl(connectionString)
      || !isAllowedPreviewSupabaseUrl(env.NEXT_PUBLIC_SUPABASE_URL)) {
    throw new Error("Refusing: .env.local does not point to the independently pinned staging project.");
  }

  const client = new Client({ connectionString, connectionTimeoutMillis: 8_000,
    statement_timeout: 10_000, lock_timeout: 4_000 });
  try {
    await client.connect();
    await client.query(apply ? "BEGIN" : "BEGIN READ ONLY");
    const summary = [];
    for (const item of profiles) {
      const result = await client.query<ProfileRow>(
        `SELECT d.id, d.bio, d.phone, d.website, d."logoUrl"
          FROM "DealerProfile" d JOIN "User" u ON d."userId" = u.id
          WHERE d.slug = $1 AND d.name = $2 AND NOT d."isAdminPreview"
            AND u.role = 'DEALER' AND u."disabledAt" IS NULL AND u."deletedAt" IS NULL
            AND u.email NOT ILIKE '%@preview.internal'
            AND u."authUserId" IS NOT NULL AND u."authUserId" NOT LIKE 'preview-system:%'
          ${apply ? "FOR UPDATE OF d, u" : ""}`, [item.slug, item.name]);
      if (result.rowCount !== 1) throw new Error(`Active staging identity did not match: ${item.slug}`);
      const row = result.rows[0]!;
      const logoUrl = item.logo ? `${staging}/images/dealer-profile-avatars/${item.slug}.webp` : null;
      const proposed = { bio: item.bio, phone: item.phone, website: item.website, logoUrl };
      const changes = fields.filter((key) => Boolean(proposed[key]) && isBlank(row[key]));
      if (apply && changes.includes("logoUrl") && logoUrl) {
        const response = await fetch(logoUrl, { method: "HEAD", redirect: "error", signal: AbortSignal.timeout(6_000) });
        if (!response.ok || !response.headers.get("content-type")?.startsWith("image/webp")) {
          throw new Error(`Staging avatar was not served as WebP: ${item.slug}`);
        }
      }
      if (apply && changes.length) {
        const params = changes.map((key) => proposed[key]);
        const sets = changes.map((key, index) => `"${key}" = $${index + 1}`).join(", ");
        const saved = await client.query<ProfileRow>(
          `UPDATE "DealerProfile" SET ${sets}, "updatedAt" = NOW()
           WHERE id = $${params.length + 1} AND NOT "isAdminPreview"
           RETURNING id, bio, phone, website, "logoUrl"`, [...params, row.id]);
        if (saved.rowCount !== 1 || changes.some((key) => saved.rows[0]?.[key] !== proposed[key])) {
          throw new Error(`Read-back failed: ${item.slug}`);
        }
      }
      summary.push({ dealer: item.slug, changed: changes.join(", ") || "nothing", avatar: Boolean(row.logoUrl || logoUrl) });
    }
    await client.query(apply ? "COMMIT" : "ROLLBACK");
    console.table(summary);
    console.log(apply ? "Applied to staging only." : "Staging dry run: no changes written.");
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* no active transaction */ }
    throw error;
  } finally { await client.end(); }
}

void run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Staging profile backfill failed");
  process.exitCode = 1;
});
