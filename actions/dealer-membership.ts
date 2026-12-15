"use server";
import {requireRole} from "@/lib/auth";
import {db} from "@/lib/db";
import {logAdminAction} from "@/lib/admin/audit";
import {revalidatePath} from "next/cache";
import {dealerBillingAvailable} from "@/lib/dealers/billing/ripple-links";
import {lockDealer,OfferError} from "@/lib/dealers/billing/commands";
import {calendarDay,managementKey,requestSchema,snapshot} from "@/lib/dealers/billing/membership";
import {graceKey,policy,graceDays} from "@/lib/dealers/billing/grace";

import {rippleDayStart} from "@/lib/payments/dated-onboarding-calendar";
import {billingDate} from "@/lib/dealers/billing/schedule";

export async function changeMembership(form:FormData){
 const admin=await requireRole("ADMIN");
 const dealerId=String(form.get("dealerId")??"");
 const op=String(form.get("op"));
 if(!dealerBillingAvailable(dealerId||undefined))throw new OfferError("Membership management is unavailable.");
 await db.$transaction(async tx=>{
   const now=new Date();
   if(dealerId)await lockDealer(tx,dealerId);
   if(op==="grace"){
     const previous=await tx.siteSetting.findUnique({where:{key:graceKey}});
     const config=policy(previous?.value);
     const value=String(form.get("days")??"").trim();
     if(!value && dealerId) delete config.overrides[dealerId];
     else {
       if(!/^\d{1,2}$/.test(value))throw new OfferError("Check the grace period.");
       const days=graceDays.parse(Number(value));
       if(dealerId) config.overrides[dealerId]=days;
       else config.days=days;
     }
     await tx.siteSetting.upsert({where:{key:graceKey},create:{key:graceKey,value:config},update:{value:config}});
   }else{
     const {state,target,next,sub,dated,grant,bridge,gift}=await snapshot(tx,dealerId,now);
     const key=managementKey+dealerId;
     if(op==="discard" && state.pending && state.pending.requested===form.get("version"))state.pending=null;
     else if(op==="request" && !state.pending && target && next && form.get("target")===target && form.get("before")===next){
       const pending=requestSchema.parse({action:form.get("action"),before:next,after:form.get("after"),reason:form.get("reason"),target,requested:now.toISOString(),by:admin.id});
       if(pending.after<next || pending.after<=now.toISOString().slice(0,10) ||
         (pending.action==="complimentary" && pending.after===next))throw new OfferError("Verify the revised collection date.");
       const anchor=dated?.firstDue??rippleDayStart(next);
       if(!Array.from({length:13},(_,i)=>billingDate(rippleDayStart(next),i)).some(d=>calendarDay(d)===pending.after) ||
         (dated && !Array.from({length:120},(_,i)=>billingDate(anchor,i)).some(d=>calendarDay(d)===pending.after)))
         throw new OfferError("Use a scheduled monthly collection date.");
       state.pending=pending;
     }else if(op==="verify" && state.pending && state.pending.target===target && next===state.pending.before &&
       state.pending.requested===form.get("version") && form.get("confirmed")==="on" && form.get("actual")===state.pending.after){
       const entry={...state.pending,verified:now.toISOString()};
       const until=rippleDayStart(entry.after);
       if(until<=now)throw new OfferError("Review the next collection in Ripple.");
       if(entry.action==="complimentary"){
         const covered=[sub?.currentPeriodEnd,bridge?.grantEndsAt,grant?.grantEndsAt,gift?.grantEndsAt]
           .filter((d):d is Date=>!!d).sort((a,b)=>+b-+a)[0];
         if(!covered || covered<now || calendarDay(covered)!==entry.before || until<=covered ||
           until>billingDate(covered,12) || (grant?.grantEndsAt && grant.grantEndsAt>covered))
           throw new OfferError("Recheck paid coverage and grant dates.");
         // Keep paid periods untouched. Extend the existing confirmed bridge or retire a spent manual grant first.
         if(bridge && bridge.grantEndsAt && +bridge.grantEndsAt===+covered){
           await tx.subscription.update({where:{id:bridge.id},data:{grantEndsAt:until,currentPeriodEnd:until,grantedByAdminId:admin.id}});
         }else if(dated && !sub && grant?.grantEndsAt && +grant.grantEndsAt===+covered && !bridge){
           await tx.subscription.create({data:{id:"billing-bridge-ripple-"+dated.id,dealerId,source:"ADMIN_GRANT",
             paymentProvider:"RIPPLE",status:"ACTIVE",grantStartsAt:covered,grantEndsAt:until,currentPeriodEnd:until,grantedByAdminId:admin.id}});
         }else if(gift?.grantEndsAt && +gift.grantEndsAt===+covered){
           await tx.subscription.update({where:{id:gift.id},data:{grantEndsAt:until,currentPeriodEnd:until,grantedByAdminId:admin.id}});
         }else{
         if((grant?.grantEndsAt && grant.grantEndsAt>now) || (gift?.grantEndsAt && gift.grantEndsAt>now))
           throw new OfferError("Resolve overlapping grant coverage before continuing.");
         if(grant || gift) await tx.subscription.updateMany({where:{dealerId,source:"ADMIN_GRANT",paymentProvider:"ADMIN",status:"ACTIVE",
           grantEndsAt:{lte:now}},data:{status:"CANCELLED"}});
         await tx.subscription.create({data:{id:"billing-bridge-gift-"+dealerId+"-"+entry.before,dealerId,source:"ADMIN_GRANT",
           paymentProvider:"ADMIN",status:"ACTIVE",grantStartsAt:covered,grantEndsAt:until,currentPeriodEnd:until,grantedByAdminId:admin.id}});
         }
       }
       if (dated) await tx.dealerBillingOffer.update({where:{id:dated.id},data:{nextDue:until}});
       state.history.unshift(entry);
       state.pending=null;
     }else throw new OfferError("Refresh and check the subscription and dates.");
     await tx.siteSetting.upsert({where:{key},create:{key,value:state},update:{value:state}});
   }
   await logAdminAction({adminId:admin.id,action:"DEALER_MEMBERSHIP_"+op.toUpperCase(),entityType:"DealerProfile",entityId:dealerId||"default",details:{op,days:String(form.get("days")??""),version:String(form.get("version")??"")}},tx);
 },{isolationLevel:"Serializable"});
 revalidatePath("/admin/dealer-onboarding");
}
