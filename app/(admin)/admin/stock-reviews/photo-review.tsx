"use client";
import {useState} from "react";
import Image from "next/image";
import {Button} from "@/components/ui/button";
import {listingReviewHref} from "@/lib/admin/record-href";
import {reviewStockPhotos} from "@/actions/admin/stock-photos";
import type {GallerySummary} from "@/lib/dealer-stock-sync/gallery";
import {useStockSnapshotRefresh} from "./use-stock-snapshot";

type Comparison={current:string[];dealer:string[];link:string|null};
export function PhotoReview({reportId,rows,editable}:{reportId:string;rows:GallerySummary[];editable:boolean}){
 const refresh=useStockSnapshotRefresh();
 const [busy,setBusy]=useState("");
 const [message,setMessage]=useState("");
 const [compare,setCompare]=useState<{index:number;images:Comparison}|null>(null);
 const [confirm,setConfirm]=useState(false);
 const issues=rows.flatMap((g,i)=>g.protected?[i]:[]);
 const failures=issues.filter(i=>/failed/i.test(rows[i].protected??"")&&rows[i].stageId);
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
     else if("error" in response)messages.push(rows[index].title+" · "+response.error);
     else messages.push(rows[index].title+" · "+response.message);
    }catch{messages.push(rows[index].title+" · Could not confirm the result. Refresh and retry.");}
   }
  }finally{
   setBusy("");setMessage(messages.join(" "));
   if(operation!=="compare")refresh?.();
  }
 }
 const control=(title:string,op:string,indices:number[])=><Button type="button" size="sm" variant="ghost" className="border border-border px-2 text-neon-blue-400" disabled={!!busy} onClick={()=>run(op,indices)}>{title}</Button>;
 return <details data-stock-kind="photos" className="my-2 max-h-[48dvh] shrink-0 overflow-auto rounded-lg border border-border p-3 text-sm">
  <summary className="cursor-pointer">Photo synchronisation ({rows.length} listings){issues.length>0&&" · Check photos ("+issues.length+")"}</summary>
  <p role="status" className="text-text-secondary">{busy||message}</p>
  {editable&&issues.length>1&&<div className="flex flex-wrap gap-2 py-2">{failures.length>0&&control("Retry all failed photos","retry",failures)}{control("Keep all current photos","keep",issues)}</div>}
  <ul>{rows.map((g,i)=>({g,i})).sort((a,b)=>Number(!!b.g.protected)-Number(!!a.g.protected)).map(({g,i})=><li key={i} className="mt-2 border-t border-border pt-2">
   <strong>{g.title}</strong> · {g.before} → {g.after} photos
   {g.protected?<p className="text-amber-400">{g.protected} · {g.added} added, existing photos retained</p>:
   <p>{g.paused?"Photo sync disabled":g.resolution==="keep"?"Current photos kept":g.added+" added · "+g.removed+" removed · "+g.replaced+" replaced"+(g.mainChanged?" · Main photo changed":"")+(g.reordered?" · Reordered":"")}</p>}
   {g.excluded>0&&<p>{g.excluded} above plan limit</p>}
   {g.listingId&&<a className="text-neon-blue-400" href={listingReviewHref(g.listingId)} target="_blank" rel="noreferrer">View on iTrader ↗</a>}
   {editable&&(g.protected||g.paused)&&<div className="mt-2 flex flex-wrap gap-2">
    {g.paused?control("Enable photo sync","resume",[i]):<>
    {g.stageId&&<>
     {control("Compare photos","compare",[i])}
     {!!g.sourceCount&&!/manual|ownership|above plan|ambiguous|changed during/i.test(g.protected??"")&&<>
      {control("Retry","retry",[i])}{control("Sync available","append",[i])}</>}
    </>}
    {control("Keep current photos","keep",[i])}
    {g.listingId&&control("Disable photo sync","pause",[i])}
    {!g.stageId&&<p>Run a new scan for photo comparison and retry.</p>}
    </>}
   </div>}
   {compare?.index===i&&<div className="space-y-2 py-2">
    {compare.images.link&&<a href={compare.images.link} target="_blank" rel="noreferrer" className="text-neon-blue-400">Dealer listing ↗</a>}
    <div className="grid grid-cols-2 gap-2">{[compare.images.current,compare.images.dealer].map((urls,n)=><div key={n}>
     <strong>{n?"Dealer":"iTrader"} ({urls.length})</strong>
     {urls.map((url,j)=><Image key={j} unoptimized referrerPolicy="no-referrer" src={url} width={320} height={220} alt={"Photo "+(j+1)} className="mt-1 w-full rounded object-contain" />)}
    </div>)}</div>
    {compare.images.dealer.length>0&&!/incomplete|empty/i.test(g.protected??"")&&(confirm?<div>
      <p>Remove all {g.after} current photos, including the cover, and replace them with the dealer gallery? Duplicate images will be skipped.</p>
      {control("Confirm replacement","replace",[i])}</div>:<Button variant="ghost" type="button" onClick={()=>setConfirm(true)}>Replace gallery</Button>)}
    <Button variant="ghost" type="button" onClick={()=>{setConfirm(false);setCompare(null);}}>Close comparison</Button>
   </div>}
  </li>)}</ul>
 </details>;
}
