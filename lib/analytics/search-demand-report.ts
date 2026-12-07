import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";

export interface DemandRow {
  bucket: "total" | "popular" | "unmatched" | "term";
  criteria: Record<string,string>;
  searches: number;
  empty: number;
  matches: number;
}
export async function loadSearchDemand(start: string, end: string) {
  return db.$queryRaw<DemandRow[]>(Prisma.sql`
    WITH profiles AS (
      SELECT criteria, COUNT(*)::int AS searches, COUNT(*) FILTER (WHERE "resultCount" = 0)::int AS empty,
        SUM("resultCount")::bigint AS matches
      FROM "SearchDemand" WHERE day BETWEEN ${start}::date AND ${end}::date GROUP BY criteria
    ), popular AS (SELECT * FROM profiles ORDER BY searches DESC, criteria LIMIT 12),
    unmatched AS (SELECT * FROM profiles WHERE empty > 0 ORDER BY empty DESC, searches DESC, criteria LIMIT 12),
    terms AS (
      SELECT jsonb_build_object('term', criteria->>'term') AS criteria, SUM(searches)::int AS searches,
        SUM(empty)::int AS empty, SUM(matches)::float8 AS matches FROM profiles
      WHERE criteria ? 'term' GROUP BY criteria->>'term' ORDER BY searches DESC, criteria->>'term' LIMIT 12
    )
    SELECT 'total' AS bucket, '{}'::jsonb AS criteria, COALESCE(SUM(searches),0)::int AS searches,
      COALESCE(SUM(empty),0)::int AS empty, COALESCE(SUM(matches),0)::float8 AS matches FROM profiles
    UNION ALL SELECT 'popular', criteria, searches, empty, matches::float8 FROM popular
    UNION ALL SELECT 'unmatched', criteria, searches, empty, matches::float8 FROM unmatched
    UNION ALL SELECT 'term', criteria, searches, empty, matches FROM terms
  `);
}
