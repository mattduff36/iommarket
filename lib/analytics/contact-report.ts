import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";

export function phoneRevealRate(eligible: number, revealed: number) {
  return eligible ? `${Number((100 * revealed / eligible).toFixed(1))}%` : "—";
}

export interface ContactCounts {
  label: string;
  eligible: number;
  revealed: number;
  tapped: number;
  opened: number;
  submitted: number;
}

export async function loadContactReport(since: Date, until: Date) {
  const measured = Prisma.sql`"contactSellerKind" IN ('Dealer', 'Private')`;
  const [coverage, rows] = await Promise.all([
    db.listingView.findFirst({
      where: { contactSellerKind: { in: ["Dealer", "Private"] } },
      orderBy: { createdAt: "asc" }, select: { createdAt: true },
    }),
    db.$queryRaw<(ContactCounts & { bucket: string })[]>(Prisma.sql`
      WITH cohorts AS (
        SELECT "listingId", "contactSellerKind", ("createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/London')::date AS day,
          "phoneOffered", "phoneRevealed", "diallerTapped", "formOpened", "messageSubmitted"
        FROM "ListingView"
        WHERE ${measured} AND "createdAt" >= ${since} AND "createdAt" < ${until}
      ), totals AS (
        SELECT CASE WHEN GROUPING(day) = 0 THEN 'day' WHEN GROUPING("listingId") = 0 THEN 'listing'
          WHEN GROUPING("contactSellerKind") = 0 THEN 'seller' ELSE 'all' END AS bucket,
          COALESCE(day::text, "listingId", "contactSellerKind", 'All') AS label,
          COUNT(*) FILTER (WHERE "phoneOffered")::int AS eligible,
          COUNT(*) FILTER (WHERE "phoneOffered" AND "phoneRevealed")::int AS revealed,
          COUNT(*) FILTER (WHERE "diallerTapped")::int AS tapped,
          COUNT(*) FILTER (WHERE "formOpened")::int AS opened,
          COUNT(*) FILTER (WHERE "messageSubmitted")::int AS submitted
        FROM cohorts GROUP BY GROUPING SETS ((), (day), ("listingId"), ("contactSellerKind"))
      ), top_listings AS (
        SELECT * FROM totals WHERE bucket = 'listing' ORDER BY eligible DESC, revealed DESC, label LIMIT 10
      )
      SELECT * FROM totals WHERE bucket <> 'listing'
      UNION ALL SELECT t.bucket, l.title AS label, t.eligible, t.revealed, t.tapped, t.opened, t.submitted
      FROM top_listings t JOIN "Listing" l ON l.id = t.label
    `),
  ]);
  return { first: coverage?.createdAt, rows };
}
