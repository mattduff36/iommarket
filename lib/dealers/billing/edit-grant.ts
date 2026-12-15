import type { Prisma } from "@prisma/client";
import { resolveOnboardingRippleLink } from "./ripple-links";
import { bccFixedOffer } from "./fixed-onboarding-terms";
import { history } from "./repository";
import { termsSchema } from "./types";
import { z } from "zod";
import { logAdminAction } from "@/lib/admin/audit";
import { checkPaid, OfferError } from "./commands";
import { grantEndAfterDay } from "./grant-dates";

// The caller holds the dealer row lock used by the invitation and checkout actions.
export async function editGrantEnd(
  tx: Prisma.TransactionClient, dealerId: string, adminId: string, form: FormData, now: Date,
) {
  const date = z.iso.date().safeParse(form.get("lastDay"));
  if (!date.success) throw new OfferError("Enter a valid last day of free access.");
  const endsAt = grantEndAfterDay(date.data);
  if (endsAt <= now) throw new OfferError("Choose today or a later day for the grant to end.");
  await checkPaid(tx, dealerId, now);
  const offer = await tx.dealerBillingOffer.findFirst({
    where: { dealerId }, orderBy: { createdAt: "desc" },
  });
  if (offer && (!["INVITED","DRAFT", "WITHDRAWN", "CANCELLED", "ON_HOLD"].includes(offer.status) || (["INVITED","DRAFT"].includes(offer.status) && (offer.rippleCheckoutStartedAt || offer.rippleSignupId || offer.rippleMerchantReference))))
    throw new OfferError("Resolve the current billing invitation or arrangement before changing this grant.");

  const active = {
    dealerId, source: "ADMIN_GRANT", status: "ACTIVE", revokedAt: null,
    grantStartsAt: { lte: now }, grantEndsAt: { gt: now }, NOT: { id: { startsWith: "billing-bridge-" } },
  } satisfies Prisma.SubscriptionWhereInput;
  const grants = await tx.subscription.findMany({
    where: active, select: { id: true, paymentProvider: true, grantEndsAt: true }, take: 2,
  });
  const grant = grants[0];
  const creating=!grants.length && form.get("expectedEnd")==="";
  if (!creating && (grants.length !== 1 || grant.paymentProvider !== "ADMIN" || !grant.grantEndsAt))
    throw new OfferError("A single active manual grant is required to change its end date.");
  const stale = "The grant changed. Refresh the dealer record and check the new date.";
  if (!creating && grant.grantEndsAt?.toISOString() !== form.get("expectedEnd")) throw new OfferError(stale);
  if (offer && ["DRAFT","INVITED"].includes(offer.status)) {
    if ((!creating && grant.grantEndsAt && endsAt <= grant.grantEndsAt) || (offer.fixedEnd && endsAt <= offer.fixedEnd) || offer.mode==="signup")
      throw new OfferError("Only extend a dated invitation beyond its current free period.");
    const dealer=await tx.dealerProfile.findUniqueOrThrow({where:{id:dealerId},select:{slug:true}});
    if(dealer.slug===bccFixedOffer.dealerSlug) throw new OfferError("Protect this agreed payment schedule.");
    const terms=termsSchema.parse(offer.terms);
    const link=resolveOnboardingRippleLink({dealerSlug:dealer.slug,terms,mode:"grant",firstDue:endsAt});
    if (!link && offer.rippleLinkCode) throw new OfferError("Choose a registered first payment date for this plan.");
    const changed=await tx.dealerBillingOffer.updateMany({where:{id:offer.id,updatedAt:offer.updatedAt,rippleCheckoutStartedAt:null,rippleSignupId:null},
      data:{fixedEnd:endsAt,mode:"grant",rippleLinkCode:offer.rippleLinkCode ? link!.code : null,
      history:[...history(offer.history),{at:now.toISOString(),message:"Grant extended. First payment "+endsAt.toISOString()}]}});
    if(!changed.count) throw new OfferError(stale);
    if(offer.claimId) await tx.dealerOnboardingInvite.updateMany({where:{id:offer.claimId,status:{in:["SENT","EXPIRED"]}},data:{campaignEndsAt:endsAt}});
  }
  if(creating){
    if(await tx.subscription.count({where:{dealerId,source:"PAYMENT",status:{in:["ACTIVE","INCOMPLETE","PAST_DUE"]}}}))
      throw new OfferError("Verify the payment schedule before adding a free period.");
    // The partial unique index counts expired ACTIVE rows too. Retire only elapsed manual grants.
    await tx.subscription.updateMany({where:{dealerId,source:"ADMIN_GRANT",paymentProvider:"ADMIN",status:"ACTIVE",
      grantEndsAt:{lte:now}},data:{status:"CANCELLED"}});
    const created=await tx.subscription.create({data:{dealerId,paymentProvider:"ADMIN",source:"ADMIN_GRANT",
      grantStartsAt:now,grantEndsAt:endsAt,currentPeriodEnd:endsAt,grantedByAdminId:adminId,status:"ACTIVE"}});
    await logAdminAction({adminId,action:"ADD_DEALER_GRANT",entityType:"Subscription",entityId:created.id,details:{dealerId,endsAt:endsAt.toISOString()}},tx);
    return;
  }
  const updated = await tx.subscription.updateMany({
    where: { ...active, id: grant.id, paymentProvider: "ADMIN", grantEndsAt: grant.grantEndsAt },
    data: { grantEndsAt: endsAt, currentPeriodEnd: endsAt },
  });
  if (updated.count !== 1) throw new OfferError(stale);
  await logAdminAction({
    adminId, action: "EDIT_DEALER_GRANT_END", entityType: "Subscription", entityId: grant.id,
    details: { dealerId, previousEndsAt: grant.grantEndsAt!.toISOString(), endsAt: endsAt.toISOString() },
  }, tx);
}
