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
  // Retire old photo-only reminders when a later completed scan has checked the same vehicle.
  const seen=new Set<string>();
  const overtaken=new Set<string>();
  for(const r of [...reports].sort((a,b)=>Number(b.createdAt)-Number(a.createdAt))){
    const rows=photoResults(r.plan);
    const held=rows.filter(g=>g.protected);
    if(held.length&&held.every(g=>g.listingId&&seen.has(g.listingId)))overtaken.add(r.id);
    if(r.status!=="FAILED")for(const g of rows)if(g.listingId)seen.add(g.listingId);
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
