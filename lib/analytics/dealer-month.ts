import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { londonDate, londonMidnight } from "./london-date";

export function dealerMonthRange(requested: string | undefined, now: Date) {
  const current = londonDate(now).slice(0, 7);
  const month = typeof requested === "string" && /^20\d{2}-(0[1-9]|1[0-2])$/.test(requested) && requested <= current ? requested : current;
  const [year, number] = month.split("-").map(Number);
  const next = new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 10);
  return { month, current, since: londonMidnight(month + "-01"), until: month === current ? now : londonMidnight(next) };
}

export interface DealerMonthCounts {
  dealerId: string; label: string; visits: number; eligible: number; revealed: number;
  tapped: number; opened: number; submitted: number;
}

export async function loadDealerMonth(requested: string | undefined, now: Date, selected?: string) {
  const range = dealerMonthRange(requested, now);
  const dealerId = typeof selected === "string" && selected.length <= 128 ? selected : undefined;
  const [first, rows, dealers] = await Promise.all([
    db.$queryRaw<{ createdAt: Date }[]>(Prisma.sql`SELECT "createdAt" FROM "ListingView" WHERE "contactDealerId" IS NOT NULL AND "contactSellerKind" = 'Dealer' ORDER BY "createdAt" LIMIT 1`),
    db.$queryRaw<DealerMonthCounts[]>(Prisma.sql`
      SELECT v."contactDealerId" AS "dealerId", COALESCE(d.name, 'Former dealer') AS label,
        COUNT(*)::int AS visits, COUNT(*) FILTER (WHERE v."phoneOffered")::int AS eligible,
        COUNT(*) FILTER (WHERE v."phoneOffered" AND v."phoneRevealed")::int AS revealed,
        COUNT(*) FILTER (WHERE v."diallerTapped")::int AS tapped,
        COUNT(*) FILTER (WHERE v."formOpened")::int AS opened,
        COUNT(*) FILTER (WHERE v."messageSubmitted")::int AS submitted
      FROM "ListingView" v LEFT JOIN "DealerProfile" d ON d.id = v."contactDealerId"
      WHERE v."createdAt" >= ${range.since} AND v."createdAt" < ${range.until}
        AND v."contactSellerKind" = 'Dealer' AND v."contactDealerId" IS NOT NULL
      ${dealerId ? Prisma.sql`AND v."contactDealerId" = ${dealerId}` : Prisma.empty}
      GROUP BY v."contactDealerId", d.name ORDER BY visits DESC, label, "dealerId"
    `),
    db.$queryRaw<{ id: string; name: string }[]>(Prisma.sql`SELECT d.id, d.name FROM "DealerProfile" d
      JOIN "User" u ON u.id = d."userId" WHERE NOT d."isAdminPreview" AND u."authUserId" NOT LIKE '00000000-0000-0000-0000-%'
      ORDER BY d.name, d.id`),
  ]);
  return { ...range, first: first[0]?.createdAt, rows, dealers, selected: dealerId };
}
