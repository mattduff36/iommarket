import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { photoResults,canMoveResult, isGenuineNoChangeReview, RESULT_HISTORY_ACTIONS, visibleResultState, type ResultHistoryEntry } from "./result-history";

export async function loadResultHistory(
  reports: Array<{ id: string; status: string; plan: unknown; scrapeRunId: string; createdAt?:Date }>,
  jobs: Array<{ id: string; status: string; reportId: string | null; report?: {status:string} | null }>,
): Promise<ResultHistoryEntry[]> {
  const events = await db.dealerStockSyncAudit.findMany({
    where: {
      action: { in: [...RESULT_HISTORY_ACTIONS] },
      OR: [{ reportId: { in: reports.map(row => row.id) } }, { jobId: { in: jobs.map(row => row.id) } }],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    distinct: ["reportId", "jobId"],
    select: { reportId: true, jobId: true, action: true },
  });
  const latest = new Map(events.map(event => [event.reportId ?? event.jobId, event.action]));
  // Older summaries lacked listing IDs. Only use an unambiguous, complete
  // staging audit from the exact run. Never match a vehicle by display title.
  const legacy = reports.filter(row => ["APPLIED","REJECTED","PENDING_REVIEW"].includes(row.status)
    && photoResults(row.plan).some(g => g.protected && !g.listingId));
  const evidence = legacy.length ? await db.$queryRaw<Array<{run:string; ids:string[]; total:number; versions:number}>>`
    SELECT a."jobId" AS run, array_agg(g->>'id') FILTER (WHERE g->>'protected' IS NOT NULL) AS ids,
      count(*)::int AS total, count(DISTINCT a.before->>'hash')::int AS versions
    FROM "DealerStockSyncAudit" a
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(a.after)='array' THEN a.after ELSE '[]'::jsonb END) g
    WHERE a.action='stock-gallery-stage' AND a."jobId" IN (${Prisma.join(legacy.map(row=>row.scrapeRunId))})
    GROUP BY a."jobId"
  ` : [];
  const auditByRun = new Map(evidence.map(row => [row.run,row]));
  const latestCheck = new Map<string,number>();
  for (const report of reports) {
    if (report.status === "FAILED" || !report.createdAt) continue;
    for (const g of photoResults(report.plan)) {
      if (g.listingId) latestCheck.set(g.listingId,Math.max(latestCheck.get(g.listingId) ?? 0,Number(report.createdAt)));
    }
  }
  const overtaken = new Set<string>();
  for (const row of reports) {
    const galleries = photoResults(row.plan);
    const held = galleries.filter(g=>g.protected);
    if (!held.length || !row.createdAt) continue;
    const audit = auditByRun.get(row.scrapeRunId);
    const ids = audit?.versions===1 && audit.total===galleries.length && audit.ids?.length===held.length
      ? audit.ids : held.map(g=>g.listingId);
    if (new Set(ids).size===ids.length && ids.every(id=>id && (latestCheck.get(id)??0)>Number(row.createdAt))) {
      overtaken.add(row.id);
    }
  }
  return [
    ...reports.map(row => {
      const activeJob = jobs.some(job => ["QUEUED", "LEASED"].includes(job.status) && (job.reportId === row.id || job.id === row.scrapeRunId));
      const manageable = !activeJob && canMoveResult(row.status, row.plan);
      const plan=overtaken.has(row.id)&&row.plan&&typeof row.plan==="object"?{...row.plan,galleries:[]}:row.plan;
      return { id: row.id, kind: "report" as const, manageable,
        ...(isGenuineNoChangeReview(row.status, row.plan) ? { restoreState: "archived" as const } : {}),
        state: manageable ? visibleResultState(row.status, latest.get(row.id) ?? null, plan) : "active" as const };
    }),
    ...jobs.map(row => {
      const manageable = ["SUCCEEDED", "FAILED", "CANCELLED"].includes(row.status);
      const status = ["SUCCEEDED", "FAILED"].includes(row.status) && row.report?.status === "APPLIED" ? "APPLIED" : row.status;
      return { id: row.id, kind: "job" as const, manageable,
        state: manageable ? visibleResultState(status, latest.get(row.id) ?? null) : "active" as const };
    }),
  ];
}
