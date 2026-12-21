"use server";

import {listingPhotoDeliveryUrl} from "@/lib/images/delivery-widths";
import {z} from "zod";
import type {Prisma} from "@prisma/client";
import {requireRole} from "@/lib/auth";
import {db} from "@/lib/db";
import {checkRateLimit} from "@/lib/rate-limit";
import {dealerPhotoLimit} from "@/lib/listings/photo-limits";
import {dealerSyncBlockReason} from "@/lib/dealer-stock-sync/eligibility";
import {loadStockSyncSnapshot} from "@/lib/dealer-stock-sync/snapshot";
import {fingerprintSnapshot,matchesStockFingerprint} from "@/lib/dealer-stock-sync/fingerprint";
import {readPlanActions,planAfterCorrection} from "@/lib/dealer-stock-sync/review-edit";
import {readQueuedReviewBatches} from "@/lib/dealer-stock-sync/selection-batches";
import {photoResults} from "@/lib/dealer-stock-sync/result-history";
import {baselineKey,collectGallery,galleryStage,pauseKey,type Gallery,type Photo} from "@/lib/dealer-stock-sync/gallery";
import {saveGalleries} from "@/lib/dealer-stock-sync/gallery-attach";

const schema=z.object({reportId:z.string().min(1).max(100),index:z.number().int().min(0).max(1999),
  operation:z.enum(["compare","keep","pause","resume","retry","append","replace"])});
const stale={error:"Stock or photos changed. Refresh the review or run a new scan."};
const safe=(url:string)=>/^https?:\/\//i.test(url);

export async function reviewStockPhotos(input:unknown){
 const admin=await requireRole("ADMIN");
 const parsed=schema.safeParse(input);
 if(!parsed.success)return stale;
 const {reportId,index,operation}=parsed.data;
 const limited=await checkRateLimit(`stock-photos:${admin.id}`,{windowMs:60000,maxRequests:300,policy:"dealer-stock-sync"});
 if(!limited.allowed)return {error:"Too many requests. Try again shortly."};
 try{
  const report=await db.dealerStockSyncReport.findUnique({where:{id:reportId},include:{binding:{select:{registryKey:true}}}});
  if(!report)return stale;
  const summaries=photoResults(report.plan),g=summaries[index];
  if(!g||(operation==="resume")!==!!g.paused||(!g.protected&&!g.paused)||!["PENDING_REVIEW","APPLIED","REJECTED"].includes(report.status))return stale;
  const id=g.listingId;
  const write=["retry","append","replace"].includes(operation);
  let prepared:Gallery|undefined;
  let failure:string[]|undefined;
  if(write||operation==="compare"){
   if(!id||!g.stageId||g.revision===undefined||g.paused)return {error:"Run a new scan to collect current photo evidence."};
   const stage=await db.dealerStockSyncAudit.findFirst({where:{id:g.stageId,jobId:report.scrapeRunId,action:galleryStage},select:{after:true}});
   const source=(stage?.after as unknown as Gallery[]|undefined)?.find(row=>row.id===id);
   if(!source?.urls)return stale;
   const images=await db.listingImage.findMany({where:{listingId:id,listing:{dealerId:report.dealerId}},orderBy:{order:"asc"}});
   if(operation==="compare")return {comparison:{current:images.map(i=>listingPhotoDeliveryUrl({id:i.id},"gallery","fit",640)),dealer:source.urls.filter(safe),
     complete:!!source.complete,link:source.sourceUrl&&safe(source.sourceUrl)?source.sourceUrl:null}};
   if(!source.urls.length||!source.sourceUrl)return {error:"No usable source gallery. Run a new dealer scan."};
   const replace=operation==="replace";
   if(replace&&(!source.complete||!source.urls.length))return {error:"Replacement requires a complete dealer gallery."};
   if(!replace&&/manual|ownership|above plan|ambiguous|changed during/i.test(g.protected??""))
    return {error:"Compare the galleries and confirm replacement, or keep the current photos."};
   const listing=await db.listing.findFirst({where:{id,dealerId:report.dealerId,status:"LIVE",photoRevision:g.revision},select:{dealer:{select:{tier:true}}}});
   if(!listing?.dealer||images.length!==g.after)return stale;
   const limit=dealerPhotoLimit(listing.dealer.tier);
   if(source.urls.length>limit||(!replace&&images.length>limit))return stale;
   const baseline=await db.dealerStockSyncAudit.findFirst({where:{action:baselineKey(id)},orderBy:{createdAt:"desc"},select:{after:true}});
   const previous=baseline?.after as {photos:Photo[];revision:number}|undefined;
   const saved=previous?.revision===g.revision?previous?.photos:undefined;
   prepared={...source,original:images.map(i=>i.publicId),revision:g.revision!,photos:[],uploads:[],partial:false,
    protected:!source.complete?"Incomplete gallery. The dealer page did not confirm the full photo list.":operation==="append"?"Only available photos were synced. Check the gallery before replacing existing photos.":undefined};
   await collectGallery(prepared,source.urls.slice(0,limit),replace?[]:saved??[],report.binding.registryKey,report.scrapeRunId,()=>{},undefined,undefined,
     replace||saved?[]:images,limit);
   if(prepared.protected&&(replace||!prepared.partial)){
     // An unsuccessful retry may still supply better evidence for a saved review.
     // Never submit a partial replacement to the gallery writer.
     failure=prepared.issues?.length?prepared.issues:[prepared.protected];
   }
  }
  return await db.$transaction(async tx=>{
   await tx.$queryRaw`SELECT id FROM "DealerStockSyncReport" WHERE id=${reportId} FOR UPDATE`;
   const fresh=await tx.dealerStockSyncReport.findUnique({where:{id:reportId}});
   if(!fresh||fresh.status!==report.status||fresh.fingerprint!==report.fingerprint||JSON.stringify(fresh.plan)!==JSON.stringify(report.plan))return stale;
   const actions=readPlanActions(fresh.plan);
   if(!actions)return stale;
   let fingerprint=fresh.fingerprint;
   if(operation!=="keep"){
    if(!id||readQueuedReviewBatches(fresh.plan).length)return stale;
    const newer=await tx.dealerStockSyncReport.findFirst({where:{bindingId:report.bindingId,createdAt:{gt:report.createdAt},status:{not:"FAILED"},inventoryCount:{gt:0}},select:{id:true}});
    if(newer||await tx.dealerStockSyncJob.findFirst({where:{bindingId:report.bindingId,status:{in:["QUEUED","LEASED"]}},select:{id:true}}))return stale;
    await tx.$queryRaw`SELECT id FROM "Listing" WHERE id=${id} FOR UPDATE`;
    const snapshot=await loadStockSyncSnapshot(report.dealerId,actions,tx);
    // Weekly scheduling is independent of verified, manual admin actions.
    if(!snapshot||!snapshot.binding.verifiedAt||snapshot.binding.id!==report.bindingId||
       dealerSyncBlockReason({...snapshot.dealer,role:snapshot.dealer.role as "DEALER"})||
       !snapshot.listings.some(l=>l.id===id&&l.photoRevision===g.revision&&l.status==="LIVE"))return stale;
    if(failure){
     g.issues=failure;
    }else if(prepared){
     if(dealerPhotoLimit(snapshot.dealer.tier)<prepared.photos.length)return stale;
     if(report.status==="PENDING_REVIEW"&&!matchesStockFingerprint(snapshot,fingerprint))return stale;
     const result=await saveGalleries(tx,report.scrapeRunId,snapshot,actions,[prepared]);
     const summary=result.summaries[0];
     if(summary.protected&&!result.changed){
       failure=summary.issues??[summary.protected];
       g.issues=failure;
     }else summaries[index]={...summary,stageId:g.stageId};
     if(result.changed&&report.status==="PENDING_REVIEW"){
       const next=await loadStockSyncSnapshot(report.dealerId,actions,tx);
       if(!next)throw Error("Snapshot unavailable");
       fingerprint=fingerprintSnapshot(next);
     }
    }else{
     const paused=operation==="pause";
     await tx.dealerStockSyncAudit.create({data:{reportId,actorId:admin.id,action:pauseKey(id),before:{paused:!!g.paused},after:{paused}}});
     g.paused=paused;
    }
   }
   if(!summaries[index].protected||!prepared){
     delete summaries[index].protected;
     delete summaries[index].issues;
     summaries[index].resolution=operation;
   }
   const plan={...planAfterCorrection(fresh.plan,actions),galleries:summaries};
   await tx.dealerStockSyncReport.update({where:{id:reportId},data:{fingerprint,plan:plan as unknown as Prisma.InputJsonValue}});
   await tx.dealerStockSyncAudit.create({data:{reportId,actorId:admin.id,action:"photo-review-"+operation,before:{index},after:{count:summaries[index].after}}});
   if(failure)return {error:failure[0],recorded:true};
   return {message:summaries[index].protected?"Available photos added. Current photos kept. Review still needed.":"Photo review saved."};
  },{isolationLevel:"Serializable",timeout:20000});
 }catch{return {error:"Could not save the photo review. Refresh and retry."};}
}
