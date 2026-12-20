import { isStagingDeployment } from "@/lib/deployment/environment";
import { assertManagedMediaMutation, managedMediaPublicId, parseManagedMediaPath } from "@/lib/media/managed-policy";
import type { TableData } from "./copy";

export type Candidate = { id: string; path: string; heldBy: string };
export type CleanupSummary = { removed: number; bytes: number; held: number; deferred: number };

export function stockActive(data: TableData[]) {
  return data.some(t => t.name === "DealerStockSyncJob" &&
    t.rows.some(row => row.status === "LEASED" || row.status === "QUEUED"));
}

function owned(id: unknown, path: unknown) {
  return typeof id === "string" && /^[a-f0-9]{24}$/.test(id) && typeof path === "string" &&
    parseManagedMediaPath(path)?.scope === "staging";
}

export function mediaRefs(data: TableData[]) {
  const refs = new Set<string>();
  for (const table of data) {
    if (table.schema !== "public") continue;
    for (const row of table.rows) for (const [name, raw] of Object.entries(row)) {
      if (!raw) continue;
      if (/fileId$|filePath$|publicId$|assetId$/i.test(name)) refs.add(raw);
      if (table.name === "ListingImageUploadIntent" && name === "id") refs.add(raw);
      if (!/iommarket|imagekit|fileId/i.test(raw)) continue;
      const text = raw.replace(/%2F/gi,"/").replaceAll("\\/","/");
      for (const match of text.matchAll(/\/iommarket-media\/staging\/[\w./-]+|iommarket\/listings\/[\w./-]+|[a-f0-9]{24}/gi)) refs.add(match[0]);
    }
  }
  return refs;
}

export function referenced(item: Candidate, refs: Set<string>) {
  const parsed = parseManagedMediaPath(item.path);
  return !parsed || refs.has(item.id) || refs.has(item.path) || refs.has(managedMediaPublicId(item.path)) ||
    (parsed.kind !== "imports" && refs.has(parsed.intentId));
}

export function mediaPlan(previous: Candidate[], backup: TableData[], source: TableData[], run: string, retained: string[]) {
  const archived = mediaRefs(backup), current = mediaRefs(source);
  const queue = new Map<string,Candidate>();
  for (const item of previous) {
    if (!owned(item.id,item.path) || !item.heldBy) throw Error("Invalid preview media record");
    queue.set(item.id, referenced(item,archived) ? {...item,heldBy:run} : item);
  }
  for (const table of backup) {
    if (table.schema !== "public" || !["ListingImage","ListingRevisionImage","ListingImageUploadIntent","ListingImageCleanupJob"].includes(table.name)) continue;
    for (const row of table.rows) {
      const id = row.imageKitFileId, path = row.imageKitFilePath;
      if (!id || !path || !owned(id,path)) continue;
      if (row.reason === "media-retention-hold") {
        queue.delete(id);
        continue;
      }
      if (queue.has(id) && queue.get(id)?.path !== path) throw Error("Conflicting preview media identities");
      queue.set(id,{id,path,heldBy:run});
    }
  }
  const pending = Array.from(queue.values());
  const safe = retained.includes(run) && new Set(retained).size === 3 && !stockActive(source) && !stockActive(backup);
  const eligible = safe ? pending.filter(item => !retained.includes(item.heldBy) && !referenced(item,current)) : [];
  return { pending, eligible };
}

// Called only after confirmed commit while the refresh lock is still held.
// A missed inventory entry is never permission to delete by name or folder.
export async function purgeStagingFiles(items: Candidate[], env: NodeJS.ProcessEnv,
  stillSafe: (batch: Candidate[]) => Promise<boolean>, fetcher: typeof fetch = fetch, deadline = Date.now()+32_000) {
  if (!isStagingDeployment(env) || env.IMAGEKIT_URL_ENDPOINT !== "https://ik.imagekit.io/itraderim" ||
      !env.IMAGEKIT_PRIVATE_KEY) throw Error("Preview storage unavailable");
  const pending = new Map(items.map(item=>[item.id,item]));
  const headers = { Authorization:"Basic "+Buffer.from(env.IMAGEKIT_PRIVATE_KEY+":").toString("base64") };
  const verified = new Map<string,number>();
  const removed: string[] = [];
  let bytes = 0;
  try {
    for (let skip=0; skip<50000 && verified.size<pending.size && Date.now()<deadline; skip+=1000) {
      const query = new URLSearchParams({type:"file",searchQuery:'path : "/iommarket-media/staging/"',
        limit:"1000",skip:String(skip),sort:"ASC_CREATED"});
      const response = await fetcher("https://api.imagekit.io/v1/files?"+query,{
        headers,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(7000),
      });
      if (!response.ok) break;
      const rows = await response.json();
      if (!Array.isArray(rows)) break;
      for (const file of rows) {
        const candidate = pending.get(file.fileId);
        if (!candidate || !owned(candidate.id,candidate.path) || file.filePath !== candidate.path ||
          file.isPrivateFile !== true || file.versionInfo?.name !== "Version 1" ||
          !Number.isSafeInteger(file.size) || file.size <= 0 ||
          !(Date.parse(file.updatedAt) < Date.now()-86400000)) continue;
        assertManagedMediaMutation(candidate.path,env);
        verified.set(candidate.id,file.size);
      }
      if (rows.length<1000) break;
    }
    const ids = [...verified.keys()];
    for (let i=0;i<ids.length && Date.now()<deadline;i+=100) {
      const fileIds = ids.slice(i,i+100);
      if (!await stillSafe(fileIds.map(id=>pending.get(id)!)) || Date.now()>=deadline) break;
      const res = await fetcher("https://api.imagekit.io/v1/files/batch/deleteByFileIds",{
        method:"POST",headers:{...headers,"Content-Type":"application/json"},body:JSON.stringify({fileIds}),
        redirect:"error",cache:"no-store",signal:AbortSignal.timeout(6000),
      });
      if (!res.ok) break;
      const confirmed = (await res.json()).successfullyDeletedFileIds;
      if (!Array.isArray(confirmed) || confirmed.some(id=>!fileIds.includes(id))) break;
      for (const id of new Set<string>(confirmed)) { removed.push(id); bytes += verified.get(id)!; }
    }
  } catch { /* Unconfirmed files remain queued for the next manual refresh. */ }
  return { removed, bytes };
}
