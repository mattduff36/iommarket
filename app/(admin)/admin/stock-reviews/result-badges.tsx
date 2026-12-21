import type {PlanAction} from "@/lib/dealer-stock-sync/types";
import {isSoldStockReviewAction} from "@/lib/dealer-stock-sync/review";
import {photoResults} from "@/lib/dealer-stock-sync/result-history";
import {readQueuedReviewBatches,sharesStockRow} from "@/lib/dealer-stock-sync/selection-batches";

const danger="border-red-400/50 bg-red-400/10 text-red-400";
export const categories=[
 ["New listings","border-emerald-400/50 bg-emerald-400/10 text-emerald-400","create"],
 ["Listing changes","border-neon-blue-500/50 bg-neon-blue-500/10 text-neon-blue-400","update"],
 ["Removals",danger,"unpublish","missing_once"],
 ["Check photos","border-amber-400/50 bg-amber-400/10 text-amber-400","photos"],
 ["Blocked",danger,"blocked","conflict"],
 ["Drafts","border-purple-400/50 bg-purple-400/10 text-purple-400","draft"],
] as const;
export function countsFor(status:string,plan:unknown){
 const data=plan as {actions?:PlanAction[];pendingReviewActions?:PlanAction[]}|null;
 const claimed=readQueuedReviewBatches(plan).flatMap(b=>b.actions);
 const kinds=[...(Array.isArray(data?.actions)?data.actions:[]),...(Array.isArray(data?.pendingReviewActions)?data.pendingReviewActions:[])].filter(a=>a&&!isSoldStockReviewAction(a)&&
   !claimed.some(c=>sharesStockRow(a,c))&&(status==="PENDING_REVIEW"||a.stockDraft||(Array.isArray(data?.pendingReviewActions)&&data.pendingReviewActions.includes(a))))
   .map(a=>a.stockDraft?"draft":a.kind);
 return categories.map(([, ,...keys],i)=>i===3?photoResults(plan).filter(g=>g.protected).length:
   kinds.filter(k=>(keys as string[]).includes(k)).length);
}
export function ResultBadges({counts,filters,select}:{counts:number[];filters?:number[];select:(i:number)=>void}){
 const active=(i:number)=>filters&&(i<0?!filters.length:filters.includes(i));
 function chip(i:number,label:string,tone:string,count:number){
   return <button type="button" key={i} aria-pressed={active(i)} onClick={()=>select(i)}
    className={"relative z-10 min-h-9 border px-3 text-xs font-semibold hover:brightness-125 pointer-coarse:min-h-11 "+
      (filters?"rounded-full ":"rounded-md ")+(filters&&!active(i)?"border-border text-text-secondary hover:bg-surface-elevated":tone)}>
    {active(i)?"✓ ":""}{label} {count}</button>;
 }
 return <div className="flex flex-wrap gap-2">{filters&&chip(-1,"All","border-neon-blue-500 text-neon-blue-400",counts[categories.length])}
 {categories.map(([label,tone],i)=>counts[i]||active(i)?chip(i,label,tone,counts[i]):null)}</div>;
}
export function jumpToGroup(i:number){
 const target=categories[i].slice(2).map(kind=>'[data-stock-kind="'+kind+'"]').join(",");
 requestAnimationFrame(()=>{
   const node=document.querySelector<HTMLElement>("#stock-review-detail")?.querySelector<HTMLElement>(target);
   if(node instanceof HTMLDetailsElement)node.open=true;
   node?.scrollIntoView?.({block:"nearest"});
 });
}
