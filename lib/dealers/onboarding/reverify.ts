import { db } from "@/lib/db";
import { z } from "zod";
import { billingEmailUrl, deliverBillingEmail } from "../billing/delivery";
import { isLiveDealerOnboardingEnabled } from "../billing/ripple-links";
import { createOnboardingToken, hashOnboardingToken } from "./tokens";

const proof = z.object({id:z.string(), original:z.string(), recipient:z.string()});
const prefix = "dealer.reverify.";
export async function requestVerification(invite:{id:string;tokenHash:string;recipientEmailNorm:string;dealerId:string}){
  if (!isLiveDealerOnboardingEnabled(process.env,invite.dealerId) || process.env.DEALER_MEMBERSHIP_MAIL !== "1")
    return {error:"Your invitation remains open. Contact iTrader to verify the account owner email while automatic delivery is disabled."};
  const token="verify_"+createOnboardingToken();
  const key=prefix+hashOnboardingToken(token);
  await db.siteSetting.create({data:{key,value:{id:invite.id, original:invite.tokenHash,recipient:invite.recipientEmailNorm}}});
  const href=billingEmailUrl("/dealer/onboarding/claim?token="+encodeURIComponent(token));
  await deliverBillingEmail(invite.recipientEmailNorm,{subject:"Verify your iTrader account email",text:"Continue your dealer invitation within 20 minutes. If you did not request this, ignore this email. "+href},key,invite.dealerId);
  return {error:"Your invitation remains open. Check the account owner inbox for a fresh verification link."};
}
// Only a successful proof rotates the old token. A forwarded old link cannot claim the account.
export async function redeemVerification(hash:string,now:Date){
  const key=prefix+hash;
  return db.$transaction(async tx=>{
    const row=await tx.siteSetting.findUnique({where:{key}});
    if (!row || +now-+row.updatedAt>=1200000) return null;
    const {id,original,recipient}=proof.parse(row.value);
    const result=await tx.dealerOnboardingInvite.updateMany({where:{id,tokenHash:original,recipientEmailNorm:recipient,
      status:{in:["SENT","EXPIRED","CLAIMING"]},expiresAt:{lte:now},OR:[{leaseExpiresAt:null},{leaseExpiresAt:{lte:now}}]},
      data:{leaseToken:null,leaseExpiresAt:null,tokenHash:hash,status:"SENT",expiresAt:new Date(+now+1200000)}});
    if(!result.count) return null;
    await tx.siteSetting.delete({where:{key}});
    return tx.dealerOnboardingInvite.findUnique({where:{id},include:{campaign:{select:{key:true}}}});
  });
}
