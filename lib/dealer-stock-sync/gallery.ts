import { automaticScan } from "./auto-scope";
import { photoFailure, photoIssue } from "./photo-failure";
import { createHash, randomUUID } from "node:crypto";
import type { ListingImage, Prisma } from "@prisma/client";
import { isDealerPlaceholderImage } from "@/lib/images/dealer-placeholder";
import { db } from "@/lib/db";
import { downloadSafeRemoteImage } from "@/lib/images/safe-remote-image";
import { dealerPhotoLimit } from "@/lib/listings/photo-limits";
import { downloadManagedImageKitBytes } from "@/lib/media/managed-io";
import { stripListingImageMetadata } from "@/lib/media/strip-metadata";
import { uploadManagedImport } from "@/lib/media/managed-import";
import { previewImagePublicId } from "@/lib/preview-packs/upload";
import { inventoryFromReconciled } from "@/scripts/dealer-stock-sync/to-inventory";
import type { PipelineResult } from "@/scripts/dealer-stock-sync/types";
import { buildStockSyncPlan } from "./plan";
import { loadStockSyncSnapshot } from "./snapshot";
import { dealerSyncBlockReason } from "./eligibility";
import type { DesktopJobRecord } from "./desktop-jobs";
import type { PlanAction, SyncListing } from "./types";

type Import = Awaited<ReturnType<typeof uploadManagedImport>>;
export type Photo = { url: string; digest: string; publicId: string };
export type Gallery = {
  id: string; key: string; revision: number; title: string; original: string[];
  urls?: string[]; sourceUrl?: string; complete?: boolean; partial?: boolean; paused?: boolean;
  photos: Photo[]; uploads: Import[]; protected?: string; issues?: string[]; excluded: number;
};
export type GallerySummary = {
  stageId?:string; listingId?: string; revision?: number; paused?: boolean; resolution?: string; sourceCount?: number; missingSourcePage?:boolean;
  title: string; before: number; after: number; added: number; removed: number;
  replaced: number; reordered: boolean; mainChanged: boolean; protected?: string; issues?: string[]; excluded: number;
};

export function summarizeGallery(g: Gallery): GallerySummary {
  const next = g.paused || (g.protected && !g.partial) ? g.original : g.photos.map(p => p.publicId);
  const added = next.filter(id => !g.original.includes(id)).length;
  const removed = g.original.filter(id => !next.includes(id)).length;
  const replaced = Math.min(added, removed);
  const common = next.filter(id => g.original.includes(id));
  return { listingId:g.id, revision:g.revision, ...(g.paused && {paused:true}),
    ...(g.urls && !g.sourceUrl && {missingSourcePage:true}), ...(g.urls && {sourceCount:g.urls.length}), title: g.title, before: g.original.length, after: next.length,
    added: added - replaced, removed: removed - replaced, replaced,
    reordered: g.original.filter(id => next.includes(id)).some((id,i) => common[i] !== id),
    mainChanged: next[0] !== g.original[0], excluded: g.excluded,
    ...(g.protected && { protected: g.protected }),
    ...(g.protected && g.issues?.length ? {issues:g.issues} : {}) };
}

export function matchedListing(action: PlanAction, row?: SyncListing) {
  return !!row && row.status === "LIVE" && !row.openRevision && !row.stockReviewHeld && !row.soldAt &&
    row.reviewSourceIdentity === action.sourceIdentityKey &&
    (action.kind === "unchanged" || action.kind === "update" ||
      (action.kind === "conflict" && ["absent-baseline","dealer-edited"].includes(action.reason)));
}

export function managedGallery(images: Pick<ListingImage,"publicId"|"uploadIntentId"|"focalX"|"focalY">[],
  registry: string, key: string, revision: number, saved?: { revision: number; photos: Photo[] }) {
  if (images.some(i => i.uploadIntentId || i.focalX != null || i.focalY != null)) return false;
  if (saved) return saved.revision === revision && saved.photos.length === images.length &&
    saved.photos.every((p,i) => images[i].publicId === p.publicId);
  const prefix = previewImagePublicId(registry,key,"initial",0).split("/initial/")[0] + "/";
  return revision === 0 && images.every(i => i.publicId.startsWith(prefix) ||
    (/^iommarket\/listings\/import\/production-dealers-[^/]+\//.test(i.publicId) && i.publicId.split("/")[4] === registry));
}

// These automated repairs predate gallery baselines and incremented photoRevision.
// Match retained rows in their original order and require the repair's exact
// dealer, vehicle and sequential file names for any additional photos.
export function matchesRepairRecord(
  images: Pick<ListingImage,"id"|"order"|"publicId"|"uploadIntentId"|"focalX"|"focalY">[],
  registry: string, key: string, details: unknown,
) {
  const record = details as {run?:unknown;sourceVehicleId?:unknown;retainedPhotoIds?:unknown;placeholder?:unknown} | null;
  if (!record || record.run !== "five-dealers-source-repair-20261001" || !images.length ||
      typeof record.sourceVehicleId !== "string" || !/^[a-z0-9-]+$/i.test(record.sourceVehicleId) ||
      key !== "sourceVehicleId:" + record.sourceVehicleId) return false;
  const retained = record.retainedPhotoIds;
  if (!Array.isArray(retained) || retained.length > images.length) return false;
  const prefix = "iommarket/listings/repair/five-dealers-20261001/production/" + registry + "/" + record.sourceVehicleId + "/";
  return images.every((image,index) => {
    if (image.order !== index || image.uploadIntentId || image.focalX != null || image.focalY != null) return false;
    if (index < retained.length) return retained[index] === image.id;
    if (!image.publicId.startsWith(prefix)) return false;
    const name = image.publicId.slice(prefix.length);
    if (record.placeholder === true) return images.length === 1 && name === "image-coming-soon";
    return name.startsWith(String(index-retained.length) + "-") && /^\d+-[a-f0-9]{12}$/.test(name);
  });
}

// Older stock imports did not save the file size. Index each unmeasured
// asset once so reordered photos can be reused without guessing by position.
export async function indexLegacyPhotos(images: Pick<ListingImage,"publicId"|"imageKitFilePath"|"bytes">[],
  guard:()=>void, read=downloadManagedImageKitBytes) {
  const index = new Map<string,string>();
  const missing = images.filter(i=>i.bytes == null && i.imageKitFilePath);
  for (let offset=0; offset<missing.length; offset+=5) {
    guard();
    await Promise.all(missing.slice(offset,offset+5).map(async img=>{
      const bytes = await read({filePath:img.imageKitFilePath!}).catch(()=>null);
      if (bytes) index.set(createHash("sha256").update(bytes).digest("hex"),img.publicId);
    }));
  }
  return index;
}

export async function collectGallery(g: Gallery, urls: string[], previous: Photo[], registry: string,
  jobId: string, guard: () => void, download = downloadSafeRemoteImage, upload = uploadManagedImport, legacy: ListingImage[] = [], limit = 70, autoRetry = false) {
  const seen = new Set<string>();
  delete g.issues;
  function failed(stage:"download"|"upload",error:unknown,index:number){
    (g.issues??=[]).push(photoIssue(stage,error,urls[index],index+1));
    g.protected="Photo transfer failed";
  }
  const attempt = jobId + "-" + randomUUID();
  const deadline = Date.now() + 150_000;
  try {
    const unmeasured = await indexLegacyPhotos(legacy,guard);
    for (let i = 0; i < urls.length; i += 5) {
      guard();
      if (Date.now() > deadline) throw new Error("Gallery deadline");
      const files = await Promise.allSettled(urls.slice(i,i+5).map(async (url,offset) => {
        if (isDealerPlaceholderImage(url) || /placeholder|no[-_]?image|coming[-_]?soon|no[-_]?photo/i.test(url)) throw new Error("Placeholder");
        const file = await download({ url }).catch(() => {
          guard();
          if (Date.now()>deadline) throw new Error("Gallery deadline");
          return download({url}).catch(error => {
            if (!autoRetry || !/Retry later|closed the download/i.test(photoFailure("download", error)) || Date.now() > deadline) throw error;
            guard();
            return download({url});
          });
        });
        return { url, index:i+offset, file, digest: createHash("sha256").update(file.bytes).digest("hex") };
      }));
      guard();
      files.forEach((file,offset)=>{
        if(file.status==="rejected")failed("download",file.reason,i+offset);
      });
      const unique = files.flatMap(f=>f.status==="fulfilled"?[f.value]:[]).filter(({digest}) => !seen.has(digest) && seen.add(digest));
      const next = await Promise.allSettled(unique.map(async ({file,url,digest}, offset) => {
        const old = previous.find(p => p.digest === digest);
        if (old) return { url, digest, publicId: old.publicId };
        // Bootstrap older stock only after matching the actual stored bytes, never the count or filename.
        if (legacy.length) {
          const cleaned = await stripListingImageMetadata({ bytes:file.bytes, format:file.contentType?.replace("image/","").replace("jpeg","jpg") ?? null, purpose:"dealer-import" });
          const match = unmeasured.get(createHash("sha256").update(cleaned.bytes).digest("hex"));
          if (match) return {url,digest,publicId:match};
          const candidates = legacy.filter(img=>img.imageKitFilePath && img.bytes === cleaned.bytesLength);
          for (const image of candidates.slice(0,3)) {
            const stored = await downloadManagedImageKitBytes({filePath:image.imageKitFilePath!}).catch(()=>null);
            if (stored?.equals(cleaned.bytes)) return { url, digest, publicId:image.publicId };
          }
        }
        guard();
        const order = i + offset;
        const publicId = previewImagePublicId(registry,g.key,attempt,order);
        const input = { publicId, bytes:file.bytes, contentType:file.contentType ?? "", order };
        const uploaded = await upload(input).catch(error => {
          if (!autoRetry || !/Retry the upload/i.test(photoFailure("upload", error)) || Date.now() > deadline) throw error;
          guard();
          return upload({ ...input, publicId: previewImagePublicId(registry,g.key,attempt + "-retry",order) });
        });
        g.uploads.push(uploaded);
        return { url, digest, publicId };
      }));
      for (const [offset,item] of next.entries()) {
        if (item.status === "rejected") { failed("upload",item.reason,unique[offset].index); continue; }
        g.photos.push(item.value);
      }
    }
    guard();
    if (!g.photos.length && !g.protected) g.protected = "Empty gallery";
    if (new Set(g.photos.map(p=>p.publicId)).size !== g.photos.length) {
      g.protected="Ambiguous duplicates"; return g;
    }
    if(g.protected) {
      // Only append verified additions. Preserve the cover, order and all original rows.
      const retained = g.original.map(id=>previous.find(p=>p.publicId===id) ?? g.photos.find(p=>p.publicId===id));
      const extra = g.photos.filter(p=>!g.original.includes(p.publicId)).slice(0,Math.max(0,limit-g.original.length));
      if(retained.every((p):p is Photo=>!!p) && extra.length){
        g.photos=[...retained,...extra];
        g.partial=true;
      } else {g.photos=[];g.uploads=[];}
    }
    g.uploads=g.uploads.filter(u=>g.photos.some(p=>p.publicId===u.publicId)).map(u=>({...u,order:g.photos.findIndex(p=>p.publicId===u.publicId)}));
  } catch (error) {
    guard();
    // Unattached managed imports retain their durable cleanup receipts.
    g.protected = "Photo processing failed";
    g.issues = [photoFailure("download",error)];
    g.photos = []; g.uploads = [];
  }
  return g;
}

export const pauseKey = (id:string) => "stock-gallery-pause:" + id;
export const galleryStage = "stock-gallery-stage";
export const baselineKey = (id:string) => "stock-gallery:" + id;
export const galleryRuns = new WeakMap<PipelineResult, string>();

// The worker supplies only source evidence. All gallery identities, receipts and cursors are server-owned.
export async function stageGallery(job: DesktopJobRecord, owner: string, result: PipelineResult, guard: () => void) {
  const registry = result.dealer.key;
  const vehicles = inventoryFromReconciled(result.reconciled);
  if (!result.canArchive || !vehicles.length || result.reconciled.some(r => r.identityConflict) ||
      vehicles.some(v => !v.sourceIdentityKey) || new Set(vehicles.map(v=>v.sourceIdentityKey)).size !== vehicles.length) return false;
  const payload = job.payload as { gallery?: { hash:string; offset:number } };
  const hash = createHash("sha256").update(JSON.stringify(result.sourceResults)).digest("hex");
  const offset = payload.gallery?.hash === hash ? payload.gallery.offset : 0;
  const snapshot = await loadStockSyncSnapshot(job.dealerId, []);
  if (!snapshot || snapshot.binding.id !== job.bindingId || !snapshot.binding.verifiedAt ||
      snapshot.binding.registryKey !== registry || dealerSyncBlockReason({...snapshot.dealer, role:snapshot.dealer.role as "DEALER"})) return false;
  const plan = buildStockSyncPlan({ scrapeRunId:job.id, registryKey:registry, regionId:snapshot.dealer.regionId,
    vehicles, identities:snapshot.identities, listings:snapshot.listings });
  const limit = dealerPhotoLimit(snapshot.dealer.tier);
  let cursor = offset;
  const rows: Gallery[] = [];
  const started = Date.now();
  let budget = 24;
  while (cursor < vehicles.length && budget > 0 && rows.length < 8) {
    const index = cursor++;
    const vehicle = vehicles[index];
    const source = result.reconciled[index].vehicle;
    const key = vehicle.sourceIdentityKey!;
    const action = plan.actions.find(a=>a.sourceIdentityKey === key);
    const listing = snapshot.listings.find(l=>l.id === action?.listingId);
    if (!listing || !action || !matchedListing(action, listing) || vehicle.availability === "sold") continue;
    const id = listing.id;
    const [images, audit, pause] = await Promise.all([
      db.listingImage.findMany({where:{listingId:id},orderBy:{order:"asc"}}),
      db.dealerStockSyncAudit.findFirst({where:{action:baselineKey(id)}, orderBy:{createdAt:"desc"},select:{after:true}}),
      db.dealerStockSyncAudit.findFirst({where:{action:pauseKey(id)},orderBy:{createdAt:"desc"},select:{after:true}}),
    ]);
    const old = audit?.after as {revision:number;photos:Photo[]} | undefined;
    const urls = (vehicle.sourceImageUrls ?? []).slice(0,limit);
    const g: Gallery = {id,key,revision:listing.photoRevision,title:listing.title ?? key,
      urls, ...(vehicle.sourceUrl && {sourceUrl:vehicle.sourceUrl}), complete:!!source.galleryComplete,
      original:images.map(i=>i.publicId),photos:[],uploads:[],excluded:Math.max(0,source.imageUrls.length-limit)};
    let managed = managedGallery(images,registry,key,g.revision,old);
    if (!managed && !old && images.some(i => /^iommarket\/listings\/(repair|import)\//.test(i.publicId))) {
      const repair = await db.adminAuditLog.findFirst({
        where:{entityType:"Listing",entityId:id,action:"DEALER_SOURCE_REPAIR"},
        orderBy:{createdAt:"desc"},select:{details:true},
      });
      managed = matchesRepairRecord(images,registry,key,repair?.details);
    }
    if ((pause?.after as {paused?:boolean}|undefined)?.paused) {g.paused=true;rows.push(g);continue;}
    if (!managed) g.protected = "Manual photos or unknown ownership";
    else if (!urls.length) g.protected = "Empty gallery. The dealer supplied no photo links.";
    else if (!vehicle.sourceUrl) g.protected = "The stock feed supplied no vehicle page link. Only preview photos were available. Run a new scan when the dealer publishes the link.";
    else if (images.length > limit) g.protected = "Existing gallery above plan limit";
    else {
      if(!source.galleryComplete) g.protected="Incomplete gallery. The dealer page did not confirm the full photo list.";
      budget -= urls.length;
      await collectGallery(g,urls,old?.photos ?? [],registry,job.id,guard,undefined,undefined,old ? [] : images,limit,automaticScan(job.payload));
      if (new Set(g.photos.map(p=>p.publicId)).size !== g.photos.length) g.protected = "Ambiguous duplicates";
    }
    rows.push(g);
    if (budget <= 12 || g.uploads.length || Date.now()-started > 10_000) break;
  }
  guard();
  await db.$transaction(async tx => {
    const changed = await tx.dealerStockSyncJob.updateMany({where:{id:job.id,status:"LEASED",leaseOwner:owner,leaseExpiresAt:{gt:new Date()}},
      data:{payload:{...payload,gallery:{hash,offset:cursor}} as Prisma.InputJsonValue}});
    if (changed.count !== 1) throw new Error("Gallery lease lost");
    if (rows.length) await tx.dealerStockSyncAudit.create({ data:{jobId:job.id,action:galleryStage,
      before:{hash,offset},after:rows as unknown as Prisma.InputJsonValue} });
  });
  if (cursor < vehicles.length) return true;
  galleryRuns.set(result,hash);
  return false;
}
