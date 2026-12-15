import {grantLastDay} from "./grant-dates";
export function calendarDay(date:Date){return grantLastDay(new Date(+date+1));}
import type {Prisma} from "@prisma/client";
import {z} from "zod";
import {day,policy} from "./grace";
export const managementKey="dealer.membership.control.";
export const requestSchema=z.object({
  action:z.enum(["pause","resume","complimentary"]),reason:z.string().trim().min(3).max(300),
  before:z.iso.date(),after:z.iso.date(),target:z.string(),requested:z.string(),by:z.string(),verified:z.string().optional()
});
export const recordSchema=z.object({pending:requestSchema.nullable(),history:z.array(requestSchema)});
export function record(raw:unknown){return recordSchema.parse(raw??{pending:null,history:[]});}

export async function snapshot(tx:Prisma.TransactionClient,dealerId:string,now:Date){
 const [offer,subscriptions,stored]=await Promise.all([
  tx.dealerBillingOffer.findFirst({where:{dealerId},orderBy:{createdAt:"desc"}}),
  tx.subscription.findMany({where:{dealerId,revokedAt:null,OR:[{status:{in:["ACTIVE","PAST_DUE","INCOMPLETE"]}},{providerLifecycle:"PAUSED"}]},orderBy:{grantEndsAt:"desc"}}),
  tx.siteSetting.findUnique({where:{key:managementKey+dealerId}})
 ]);
 const paid=subscriptions.filter(s=>s.source==="PAYMENT" && (s.providerLifecycle==="PAUSED" || (!s.cancelAtPeriodEnd && s.providerLifecycle!=="CANCELLED")));
 const bridge=subscriptions.find(s=>s.source==="ADMIN_GRANT" && s.status==="ACTIVE" && s.id==="billing-bridge-ripple-"+offer?.id && s.paymentProvider==="RIPPLE");
 const gift=subscriptions.find(s=>s.source==="ADMIN_GRANT" && s.status==="ACTIVE" && s.id?.startsWith("billing-bridge-gift-"));
 const grant=subscriptions.find(s=>s.source==="ADMIN_GRANT" && s.status==="ACTIVE" && s.paymentProvider==="ADMIN" && !s.id.startsWith("billing-bridge-") && s.grantStartsAt && s.grantStartsAt<=now);
 const dated=offer && ["ARRANGED","ACTIVE"].includes(offer.status) && offer.rippleSignupId ? offer:null;
 const sub=paid[0];
 const conflict=paid.length>1 || (dated && sub && dated.rippleSignupId!==sub.providerSubscriptionId) ||
  (offer && ["FAILED","ON_HOLD","INVITED"].includes(offer.status)) ||
  (sub && (sub.paymentProvider!=="RIPPLE" || (sub.status!=="ACTIVE" && sub.providerLifecycle!=="PAUSED")));
 const target=conflict?null:dated?.rippleSignupId??sub?.providerSubscriptionId;
 const state=record(stored?.value);
 const latest=state.history.find(item=>item.target===target);
 const due=dated?.nextDue??dated?.firstDue??sub?.currentPeriodEnd;
 const next=latest && (!due || latest.after>calendarDay(due)) ? latest.after:due ? calendarDay(due):undefined;
 return {offer,grant,sub,dated,target,state,next,conflict,bridge,gift};
}
export function noticeFor(end:Date,raw:unknown,id:string,now:Date){
 const config=policy(raw);
 const days=config.overrides[id]??config.days;
 const remaining=Math.ceil((+end-+now)/day);
 if([14,7,1].includes(remaining))return "Free access ends in "+remaining+(remaining===1?" day.":" days.");
 if(remaining===-days)return "Free access and grace have ended. Eligible listings are hidden until access resumes.";
 if(!remaining && days)return "Grace has started. Existing listings stay visible for "+days+" days. New publishing is paused.";
 if(remaining<0 && [7,2].includes(days+remaining))return "Grace ends in "+(days+remaining)+" days.";
 return null;
}
