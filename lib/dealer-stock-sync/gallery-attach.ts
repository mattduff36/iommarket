import { photoFailure } from "./photo-failure";
import type { Prisma } from "@prisma/client";
import { claimManagedImportsForAttachment } from "@/lib/media/managed-import";
import { assertManagedMediaMutation } from "@/lib/media/managed-policy";
import { cleanupDeliveryForRemovedImage } from "@/lib/media/stored-image";
import { dealerPhotoLimit } from "@/lib/listings/photo-limits";
import type { FingerprintSnapshot } from "./fingerprint";
import type { PlanAction } from "./types";
import { baselineKey, galleryStage, matchedListing, summarizeGallery, type Gallery, type GallerySummary } from "./gallery";

// Called inside the same fenced transaction as the completed report, after the dealer and listings are locked.
export async function attachGalleries(tx: Prisma.TransactionClient, jobId:string, hash:string,
  snapshot: FingerprintSnapshot, actions: PlanAction[]) {
  const batches = await tx.dealerStockSyncAudit.findMany({where:{jobId, action:galleryStage,
    before:{path:["hash"],equals:hash}},select:{id:true,after:true}});
  const rows = batches.flatMap(b=>b.after as unknown as Gallery[]);
  const result=await saveGalleries(tx,jobId,snapshot,actions,rows);
  const stageIds=batches.flatMap(b=>(b.after as unknown as Gallery[]).map(()=>b.id));
  result.summaries.forEach((g,i)=>{if(g.protected||g.paused)g.stageId=stageIds[i];});
  return result;
}

// Keep the fast batched path. On a row failure split only the failed set,
// retaining the enclosing transaction, job lease and inventory locks.
export async function saveGalleries(tx:Prisma.TransactionClient,jobId:string,snapshot:FingerprintSnapshot,actions:PlanAction[],rows:Gallery[]){
  const images = await tx.listingImage.findMany({where:{listingId:{in:rows.map(r=>r.id)}},orderBy:{order:"asc"}});
  const duplicates=new Set(rows.filter((g,i)=>rows.findIndex(r=>r.id===g.id)!==i).map(g=>g.id));
  for(const g of rows) if(duplicates.has(g.id)){g.protected="Ambiguous duplicates";g.partial=false;}
  async function attempt(batch:Gallery[]):Promise<{summaries:GallerySummary[];changed:boolean}>{
    if(!batch.length)return {summaries:[],changed:false};
    await tx.$executeRaw`SAVEPOINT gallery_write`;
    try{
      const result=await write(batch);
      await tx.$executeRaw`RELEASE SAVEPOINT gallery_write`;
      return result;
    }catch(error){
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT gallery_write`;
      await tx.$executeRaw`RELEASE SAVEPOINT gallery_write`;
      if((error as {code?:string})?.code==="P2034")throw error;
      if(batch.length===1)return {changed:false,summaries:[summarizeGallery({...batch[0],protected:"Gallery save failed",issues:[photoFailure("save",error)],partial:false})]};
      const mid=Math.floor(batch.length/2);
      const left=await attempt(batch.slice(0,mid)),right=await attempt(batch.slice(mid));
      return {changed:left.changed||right.changed,summaries:[...left.summaries,...right.summaries]};
    }
  }
  async function write(rows:Gallery[]){
  const summaries: GallerySummary[] = [];
  const receipts:Gallery["uploads"] = [];
  const touched = new Set<string>();
  const removedIds:string[] = [];
  const moves: { id: string; order: number }[] = [];
  const additions:Prisma.ListingImageCreateManyInput[] = [];
  const cleanup:Prisma.ListingImageCleanupJobCreateManyInput[] = [];
  const audit:Prisma.DealerStockSyncAuditCreateManyInput[] = [];
  for (const g of rows) {
    const listing = snapshot.listings.find(l=>l.id === g.id);
    const action = actions.find(a=>a.listingId === g.id && a.sourceIdentityKey === g.key);
    const original = images.filter(i=>i.listingId===g.id);
    if (!action || !listing || !matchedListing(action,listing) || listing.photoRevision !== g.revision ||
        g.photos.length > dealerPhotoLimit(snapshot.dealer.tier) || original.length !== g.original.length ||
        original.some((i,index)=>i.publicId!==g.original[index]) || touched.has(g.id)) {g.protected = "Listing changed during scan";g.partial=false;}
    summaries.push(summarizeGallery(g));
    if (g.paused || (g.protected && !g.partial) || !action || !listing || !g.photos.length) continue;
    const changed = g.photos.length !== original.length || g.photos.some((p,i)=>p.publicId !== original[i]?.publicId);
    if (changed) {
      touched.add(g.id);
      receipts.push(...g.uploads);
      for (const image of original) {
        const order = g.photos.findIndex(p=>p.publicId === image.publicId);
        if (order === -1) {
          removedIds.push(image.id);
          // Preview databases may reference production assets. Never enqueue them for deletion.
          if (!image.imageKitFilePath || image.provider !== "IMAGEKIT") continue;
          try { assertManagedMediaMutation(image.imageKitFilePath); } catch { continue; }
          const delivery = cleanupDeliveryForRemovedImage(image);
          if (delivery) cleanup.push({...delivery,reason:"stock-gallery-refresh"});
        } else if (order !== image.order) {
          moves.push({ id: image.id, order });
        }
      }
      for (const image of g.uploads) {
        const {url,publicId,order,provider,width,height,assetId,version,imageKitFileId,imageKitFilePath,format,bytes} = image;
        additions.push({listingId:g.id,url,publicId,order,provider,width,height,assetId,version,imageKitFileId,imageKitFilePath,format,bytes});
      }
      summaries[summaries.length-1].revision=g.revision+1;
    }
    audit.push({jobId,action:baselineKey(g.id),before:{revision:g.revision},after:{
      revision:g.revision + Number(changed), photos:g.photos, key:g.key,
    }});
  }
  if (receipts.length) await claimManagedImportsForAttachment(tx,receipts);
  if (removedIds.length) await tx.listingImage.deleteMany({where:{id:{in:removedIds}}});
  if (moves.length) {
    // (listingId, order) is unique even between statements. Park moving rows
    // above every current and final slot before assigning the new positions.
    const highest = images.reduce((max, image) => Math.max(max, image.order), 0);
    const increment = Math.max(highest + 1, dealerPhotoLimit(snapshot.dealer.tier));
    const parked = await tx.listingImage.updateMany({
      where: { id: { in: moves.map(move => move.id) } },
      data: { order: { increment } },
    });
    if (parked.count !== moves.length) throw new Error("Gallery changed during reorder");
    for (const { id, order } of moves) {
      await tx.listingImage.update({ where: { id }, data: { order } });
    }
  }
  if (additions.length) await tx.listingImage.createMany({data:additions});
  if (cleanup.length) await tx.listingImageCleanupJob.createMany({data:cleanup});
  if (touched.size) {
    const write = await tx.listing.updateMany({where:{dealerId:snapshot.dealer.id,id:{in:[...touched]},status:"LIVE"},data:{photoRevision:{increment:1}}});
    if (write.count!==touched.size) throw new Error("Listing changed during gallery update");
  }
  if (audit.length) await tx.dealerStockSyncAudit.createMany({data:audit});
  return { summaries, changed:touched.size>0 };
  }
  const result=await attempt(rows);
  for(const summary of result.summaries){
    const action=actions.find(a=>a.listingId===summary.listingId);
    if(action?.kind==="update" && summary.revision!==undefined && (summary.added||summary.removed||summary.reordered||summary.replaced))action.photoRevision=summary.revision;
  }
  return result;
}
