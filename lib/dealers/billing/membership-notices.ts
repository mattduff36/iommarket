import { onboardingRecipient } from "./contact";
import {createHash} from "node:crypto";
import {db} from "@/lib/db";
import {billingEmailUrl,deliverBillingEmail} from "./delivery";
import {isLiveDealerOnboardingEnabled} from "./ripple-links";
import {lockDealer} from "./commands";
import {history} from "./repository";
import {graceKey} from "./grace";
import {noticeFor,snapshot} from "./membership";
import {localBillingDay} from "./schedule";

// Existing cron only. A separate production opt-in is required for delivery.
export async function processMembershipNotices(){
 let sent=0,failed=0;
 if(process.env.DEALER_MEMBERSHIP_MAIL!=="1" || !isLiveDealerOnboardingEnabled())return {sent,failed};
 const rows=await db.dealerProfile.findMany({where:{isAdminPreview:false,user:{role:"DEALER",disabledAt:null,deletedAt:null},
   OR:[{billingOffers:{some:{status:{in:["INVITED","ACTIVE","ARRANGED"]}}}},{subscriptions:{some:{paymentProvider:{in:["RIPPLE","ADMIN"]}}}}]},select:{id:true}});
 for(const {id} of rows){
  try{
   const delivered=await db.$transaction(async tx=>{
    const dealer=await lockDealer(tx,id);
    const now=new Date();
    const {offer,grant,state,target,sub}=await snapshot(tx,id,now);
    if(state.pending || offer?.status==="ON_HOLD")return false;
    const invited=offer?.status==="INVITED";
    if(invited && (offer.rippleCheckoutStartedAt || offer.rippleSignupId || offer.rippleMerchantReference || sub))return false;
    const claim=invited && offer.claimId ? await tx.dealerOnboardingInvite.findUnique({where:{id:offer.claimId}}):null;
    if(claim && !["SENT","EXPIRED","COMPLETED"].includes(claim.status))return false;
    const to=onboardingRecipient(dealer.user.email, offer, claim?.recipientEmailNorm);
    if(!to || (claim && (to.toLowerCase()!==claim.recipientEmailNorm || claim.dealerId!==id)))return false;
    let text:string|null=null;
    let version=offer?.id;
    const latest=state.history[0];
    if((invited || (!offer && !sub)) && grant?.grantEndsAt){
      const end=grant.grantEndsAt;
      const config=await tx.siteSetting.findUnique({where:{key:graceKey}});
      version=(version??grant.id)+"-"+end.toISOString();
      text=noticeFor(end,config?.value,id,now);
      if(!text && invited && end>now && history(offer.history).some(e=>e.message==="Grant extended. First payment "+end.toISOString()))
        text="Your free grant was extended. If you accept the revised offer in time, your first monthly payment starts on "+localBillingDay(end)+".";
    }else if(target && latest?.target===target){
      version=latest.requested;
      text="Your "+latest.action+" change was verified. Next collection: "+latest.after+".";
    }else if(target && offer?.acceptedAt && +now-+offer.acceptedAt<86400000){
      text="Your dealer subscription is confirmed.";
    }
    if(!text || !version)return false;
    const key="dealer-notice-"+createHash("sha256").update(JSON.stringify([id,version,text])).digest("hex");
    if(await tx.siteSetting.findUnique({where:{key}}))return false;
    const link=claim && claim.status!=="COMPLETED" ? "Use your original iTrader invitation to continue securely." :
      billingEmailUrl(invited?"/dealer/billing-offer":target?"/dealer/subscription":"/dealer/subscribe");
    await deliverBillingEmail(to,{subject:"Your iTrader dealer membership",text:text+" "+link},key,id);
    await tx.siteSetting.create({data:{key,value:{sentAt:now.toISOString()}}});
    return true;
   },{timeout:15000});
   if(delivered)sent++;
  }catch{failed++;}
 }
 return {sent,failed};
}
