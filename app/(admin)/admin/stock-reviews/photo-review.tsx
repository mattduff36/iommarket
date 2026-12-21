"use client";
import {useState} from "react";
import Image from "next/image";
import {Button} from "@/components/ui/button";
import {listingReviewHref} from "@/lib/admin/record-href";
import {reviewStockPhotos} from "@/actions/admin/stock-photos";
import type {GallerySummary} from "@/lib/dealer-stock-sync/gallery";
import {useStockSnapshotRefresh} from "./use-stock-snapshot";

type Comparison={current:string[];dealer:string[];link:string|null;complete?:boolean};
function ComparisonPhoto({url,number}:{url:string;number:number}){
 const [failed,setFailed]=useState(false);
 return <div className="mt-1 flex aspect-[4/3] w-full items-center justify-center rounded bg-surface">
  {failed?<span className="text-center text-amber-400">Photo {number} unavailable</span>:
   <Image unoptimized referrerPolicy="no-referrer" src={url} width={320} height={240} alt={"Photo "+number}
    onError={()=>setFailed(true)} className="h-full w-full object-contain" />}
 </div>;
}
function issueSummary(g:GallerySummary){
 if(g.protected==="Photo download or upload failed")return g.stageId
  ?"This older scan did not record the cause. Retry to check the photo links."
  :"This older scan did not record the transfer failure details.";
 if(g.protected==="Incomplete or empty gallery"){
  if(!g.sourceCount)return g.sourceCount===0?"The dealer provided no photo links.":"The scan could not verify a complete gallery. This older result did not record the number of source photos.";
  return "The scan found "+g.sourceCount+" dealer photo"+(g.sourceCount===1?"":"s")+" but could not verify a complete gallery. No existing photos were removed.";
 }
 return g.protected;
}
export function PhotoReview({reportId,rows,editable,expanded=false}:{expanded?:boolean;reportId:string;rows:GallerySummary[];editable:boolean}){
 const refresh=useStockSnapshotRefresh();
 const [open,setOpen]=useState(expanded);
 const [busy,setBusy]=useState("");
 const [message,setMessage]=useState("");
 const [compare,setCompare]=useState<{index:number;images:Comparison}|null>(null);
 const [confirm,setConfirm]=useState(false);
 const issues=rows.flatMap((g,i)=>g.protected?[i]:[]);
 const failures=issues.filter(i=>/failed/i.test(rows[i].protected??"")&&rows[i].stageId&&!rows[i].missingSourcePage);
 async function run(operation:string,indices:number[]){
  if(busy)return;
  setConfirm(false);
  setCompare(null);
  setMessage("");
  const messages:string[]=[];
  try{
   for(const [n,index] of indices.entries()){
    setBusy("Processing "+(n+1)+" of "+indices.length);
    try{
     const response=await reviewStockPhotos({reportId,index,operation});
     if("comparison" in response)setCompare({index,images:response.comparison});
     else if("error" in response&&!("recorded" in response))messages.push(rows[index].title+" · "+response.error);
     else if("error" in response)continue;
     else messages.push(rows[index].title+" · "+response.message);
    }catch{messages.push(rows[index].title+" · Could not confirm the result. Refresh and retry.");}
   }
  }finally{
   setBusy("");setMessage(messages.join(" "));
   if(operation!=="compare")refresh?.();
  }
 }
 const control=(title:string,op:string,indices:number[])=><Button type="button" size="sm" variant="ghost" className="border border-border px-2 text-neon-blue-400" disabled={!!busy} onClick={()=>run(op,indices)}>{title}</Button>;
 const paused=rows.flatMap((g,i)=>g.paused?[i]:[]);
 if(!issues.length&&!paused.length)return null;
 return <>
 {editable&&paused.length>0&&<details className="my-2 shrink-0 rounded-lg border border-border p-3 text-sm">
  <summary className="cursor-pointer">Photo sync disabled ({paused.length})</summary>
  {paused.map(i=><div key={i} className="flex flex-wrap items-center justify-between gap-2">{rows[i].title}{control("Enable photo sync","resume",[i])}</div>)}
  {!issues.length&&<p role="status">{busy||message}</p>}
 </details>}
 {issues.length>0&&<details data-stock-kind="photos" open={open} onToggle={e=>setOpen(e.currentTarget.open)} className={"my-2 overflow-auto rounded-lg border border-border p-3 text-sm "+(expanded?"min-h-0":"max-h-[48dvh] shrink-0")}>
  <summary className="cursor-pointer">Photo synchronisation · Check photos ({issues.length})</summary>
  <p role="status" className="text-text-secondary">{busy||message}</p>
  {editable&&issues.length>1&&<div className="flex flex-wrap gap-2 py-2">{failures.length>0&&control("Retry all failed photos","retry",failures)}{control("Keep all current photos","keep",issues)}</div>}
  <ul>{issues.map(i=>{
   // Preserve the index in the complete saved report for every server action.
   const g=rows[i];
   return <li key={g.listingId??i} className="mt-2 border-t border-border pt-2">
   <strong>{g.title}</strong> · {g.before} → {g.after} photos
   <div className="text-amber-400">
    {g.issues?.length?g.issues.map((reason,n)=><p key={n}>{reason}</p>):
     <p>{issueSummary(g)}</p>}
   </div>
   <p className="text-text-secondary">{g.added} added · Existing photos retained</p>
   {g.excluded>0&&<p>{g.excluded} above plan limit</p>}
   {g.listingId&&<a className="text-neon-blue-400" href={listingReviewHref(g.listingId)} target="_blank" rel="noreferrer">View on iTrader ↗</a>}
   {editable&&<div className="mt-2 flex flex-wrap gap-2">
    {g.stageId&&<>
     {control("Compare photos","compare",[i])}
     {!!g.sourceCount&&!g.missingSourcePage&&!/manual|ownership|above plan|ambiguous|changed during/i.test(g.protected??"")&&<>
      {control("Retry","retry",[i])}{control("Sync available","append",[i])}</>}
    </>}
    {control("Keep current photos","keep",[i])}
    {g.listingId&&control("Disable photo sync","pause",[i])}
    {!g.stageId&&<p>Run a new scan for photo comparison and retry.</p>}
   </div>}
   {compare?.index===i&&<div className="space-y-2 py-2">
    {compare.images.link&&<a href={compare.images.link} target="_blank" rel="noreferrer" className="text-neon-blue-400">Dealer listing ↗</a>}
    <div className="grid grid-cols-2 gap-2">{[compare.images.current,compare.images.dealer].map((urls,n)=><div key={n}>
     <strong>{n?"Dealer":"iTrader"} ({urls.length})</strong>
     {urls.map((url,j)=><ComparisonPhoto key={j+":"+url} url={url} number={j+1} />)}
    </div>)}</div>
    {compare.images.complete&&compare.images.link&&compare.images.dealer.length>0&&!/incomplete|empty/i.test(g.protected??"")&&(confirm?<div>
      <p>Remove all {g.after} current photos, including the cover, and replace them with the dealer gallery? Duplicate images will be skipped.</p>
      {control("Confirm replacement","replace",[i])}</div>:<Button variant="ghost" type="button" onClick={()=>setConfirm(true)}>Replace gallery</Button>)}
    <Button variant="ghost" type="button" onClick={()=>{setConfirm(false);setCompare(null);}}>Close comparison</Button>
   </div>}
  </li>;})}</ul>
 </details>}
 </>;
}
