import type { PoolClient } from "pg";
import { managedMediaPublicId } from "@/lib/media/managed-policy";
import { guardedSource } from "./reader";
import { purgeStagingFiles, type Candidate, type CleanupSummary } from "./media";

// Recheck both databases just before each provider call. The immutable paths
// came from staging rows and are never accepted as arbitrary client inputs.
const liveCheck = `SELECT
  EXISTS (SELECT 1 FROM public."DealerStockSyncJob" WHERE status IN ('QUEUED','LEASED'))
  OR EXISTS (SELECT 1 FROM public."ListingImage" WHERE "imageKitFileId"=ANY($1) OR "imageKitFilePath"=ANY($1) OR "publicId"=ANY($1))
  OR EXISTS (SELECT 1 FROM public."ListingRevisionImage" WHERE "imageKitFileId"=ANY($1) OR "imageKitFilePath"=ANY($1) OR "publicId"=ANY($1))
  OR EXISTS (SELECT 1 FROM public."ListingImageUploadIntent" WHERE "imageKitFileId"=ANY($1) OR "imageKitFilePath"=ANY($1) OR "publicId"=ANY($1))
  OR EXISTS (SELECT 1 FROM public."ListingImageCleanupJob" WHERE "imageKitFileId"=ANY($1) OR "imageKitFilePath"=ANY($1) OR "publicId"=ANY($1))
  OR EXISTS (SELECT 1 FROM public."TradeListingImage" WHERE "fileId"=ANY($1) OR "filePath"=ANY($1))
  OR EXISTS (SELECT 1 FROM public."TradeMembership" WHERE "evidenceFileId"=ANY($1) OR "evidenceFilePath"=ANY($1))
  AS blocked`;

export async function mediaBatchSafe(source: PoolClient, target: PoolClient, run: string, batch: Candidate[]) {
  const keys = batch.flatMap(f=>[f.id,f.path,managedMediaPublicId(f.path)]);
  const [live,preview] = await Promise.all([
    guardedSource(source).query(liveCheck,[keys]),
    target.query(`SELECT
      (SELECT blocked FROM (${liveCheck}) AS checks)
      OR NOT EXISTS (SELECT 1 FROM preview_mirror.state WHERE id=1 AND generation_id=$2)
      OR EXISTS (SELECT 1 FROM preview_mirror.protected_references WHERE kind='media' AND value=ANY($1))
      OR EXISTS (SELECT 1 FROM preview_mirror.runs WHERE id::text=ANY($3)) AS blocked`,
      [keys,run,batch.map(item=>item.heldBy)]),
  ]);
  return live.rows[0]?.blocked === false && preview.rows[0]?.blocked === false;
}

export function pendingSummary(pending: Candidate[], eligible: Candidate[]): CleanupSummary {
  return { removed:0,bytes:0,held:pending.length-eligible.length,deferred:eligible.length };
}

export async function finishMediaCleanup(source: PoolClient, target: PoolClient, run: string,
  plan: {pending: Candidate[];eligible: Candidate[]}, env: NodeJS.ProcessEnv, deadline: number) {
  const summary = pendingSummary(plan.pending,plan.eligible);
  if (!plan.eligible.length || Date.now()>=deadline) return;
  const result = await purgeStagingFiles(plan.eligible,env,batch=>mediaBatchSafe(source,target,run,batch),fetch,deadline);
  const deleted = new Set(result.removed);
  summary.removed = deleted.size;
  summary.deferred -= deleted.size;
  summary.bytes = result.bytes;
  await target.query("UPDATE preview_mirror.state SET media_queue=$1::jsonb,media_summary=$2::jsonb WHERE id=1 AND generation_id=$3",
    [JSON.stringify(plan.pending.filter(item=>!deleted.has(item.id))),JSON.stringify(summary),run]);
}
