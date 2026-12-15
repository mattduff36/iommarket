import {db} from "@/lib/db";
import {changeMembership} from "@/actions/dealer-membership";
import {excludePreviewPackDealersWhere} from "@/lib/preview-packs/frontend-visibility";
import {policy,graceKey,day} from "@/lib/dealers/billing/grace";
import {noticeFor,snapshot} from "@/lib/dealers/billing/membership";
import {localBillingDay} from "@/lib/dealers/billing/schedule";

const portal="https://portal.startyourripple.co.uk/portal/codelabplatfdcf3a8/card-portal#subscribers";
const style="rounded border border-border bg-surface p-2";
function Grace({id,days}:{id:string;days?:number}){
 return <form action={changeMembership} className="flex flex-wrap items-center gap-2">
  <input type="hidden" name="dealerId" value={id}/>
  <label>{id?"Individual grace days":"Default grace days"} <input className={style} name="days" type="number" min="0" max="90" required={!id} placeholder="Default" defaultValue={days}/></label>
  <button className={style} name="op" value="grace">Save grace</button>
 </form>
}
export async function DealerMemberships(){
 const now=new Date();
 const config=policy((await db.siteSetting.findUnique({where:{key:graceKey}}))?.value);
 const dealers=await db.dealerProfile.findMany({where:{AND:[excludePreviewPackDealersWhere(),{isAdminPreview:false,user:{role:"DEALER",deletedAt:null}}]},
 orderBy:{name:"asc"}, select:{name:true,id:true,user:{select:{disabledAt:true}},_count:{select:{listings:{where:{status:"LIVE"}}}}}});
 return <details className="rounded-lg border border-border p-4">
 <summary className="cursor-pointer font-semibold">Memberships, grace and Ripple controls</summary>
 <p className="my-3">Grace keeps existing listings visible. New publishing requires active access. Leave an individual override blank to use the default.</p>
 <Grace id="" days={config.days}/>
 <p className="my-3">Record a request, update the matching subscriber in Ripple and verify the next collection here. iTrader cannot change Ripple directly. Check for manual restarts before each due date.</p>
 {await Promise.all(dealers.map(async d=>{
 const {offer,grant,target,state,next,sub,conflict}=await snapshot(db,d.id,now);
 const end=grant?.grantEndsAt;
 const grace=end && new Date(+end+day*(config.overrides[d.id]??config.days));
 const pending=state.pending;
 const latest=state.history[0];
 const paused=sub?.providerLifecycle==="PAUSED" || offer?.rippleLastEventType==="subscription.paused";
 const status=d.user.disabledAt?"Disabled":pending?"Awaiting verification":paused?"Paused":target?"Subscribed":end && end<=now && grace ? grace>now?"Grace":"Grant ended":offer?.status??(end?"Free grant":"No arrangement");
 return <details key={d.id} className="border-t border-border py-3">
 <summary className="cursor-pointer">{d.name} · {status} · {d._count.listings} live listings {next && " · Next date "+next} {latest && latest.action!=="resume" && " · Check restart "+latest.after}</summary>
 <div className="grid gap-3 pt-3 text-sm">
 {end && grace && <p>Grant ends {localBillingDay(end)} · Grace ends {localBillingDay(grace)} · {noticeFor(end,config,d.id,now)}</p>}
 {!d.user.disabledAt && <Grace id={d.id} days={config.overrides[d.id]}/>}
 {(target || pending || sub) && <p><a className="underline" href={portal} target="_blank" rel="noopener noreferrer">Open in Ripple</a> · Match signup {target??pending?.target??sub?.providerSubscriptionId}</p>}
 {conflict && sub && <p>Review conflicting arrangements before proceeding.</p>}
 {!d.user.disabledAt && (pending || (target && next)) && <form action={changeMembership} className="flex flex-wrap items-center gap-2">
 <input type="hidden" name="dealerId" value={d.id}/>
 {pending ? <>
 <input type="hidden" name="version" value={pending.requested}/>
 <p>{pending.action} · {pending.before} to {pending.after} · {pending.reason}</p>
 <label>Verified collection <input className={style} name="actual" type="date" required/></label>
 <label><input type="checkbox" name="confirmed" required/> I verified this subscriber, change and collection date in Ripple</label>
 <button className={style} name="op" value="verify">Record verification</button>
 <button formNoValidate className={style} name="op" value="discard">Discard request</button>
 </>:<>
 <input type="hidden" name="target" value={target??""}/><input type="hidden" name="before" value={next}/>
 <select className={style} name="action" aria-label="Billing change"><option value="pause">Pause</option><option value="resume">Resume</option><option value="complimentary">Free period</option></select>
 <label>New collection date <input className={style} name="after" type="date" min={next} required/></label>
 <input className={style} aria-label="Reason" placeholder="Reason" name="reason" required minLength={3} maxLength={300}/>
 <button className={style} name="op" value="request">Record request</button>
 </>}
 </form>}
 {state.history.map(h=><p key={h.requested}>{h.verified} · {h.action} · {h.before} to {h.after} · {h.reason}</p>)}
 </div></details>
 }))}
 </details>
}
