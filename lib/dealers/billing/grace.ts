import type { Prisma } from "@prisma/client";
import { z } from "zod";
export const graceKey = "dealer.membership.grace";
export const day = 86400000;
export const graceDays = z.number().int().min(0).max(90);
const schema = z.object({ days: graceDays, overrides: z.record(z.string(), graceDays) });
export function policy(raw?: unknown): z.infer<typeof schema> {
  return schema.safeParse(raw).data ?? { days:14, overrides:{} };
}
export function graceWhere(now:Date, raw?:unknown): Prisma.SubscriptionWhereInput {
  const { days, overrides } = policy(raw);
  const since = (n:number) => ({ gt:new Date(+now - n*day), lte:now });
  return {source:"ADMIN_GRANT", paymentProvider:"ADMIN", status:"ACTIVE", revokedAt:null,
    grantStartsAt:{lte:now}, NOT:{id:{startsWith:"billing-bridge-"}},
    OR:[{dealerId:{notIn:Object.keys(overrides)},grantEndsAt:since(days)},
      ...Object.entries(overrides).map(([dealerId,n])=>({dealerId,grantEndsAt:since(n)}))]};
}
export async function graceFor(dealerId:string, now=new Date()){
  const {db}=await import("@/lib/db");
  const {getSettings}=await import("@/lib/config/site-settings");
  const settings=await getSettings([graceKey]);
  const raw=settings.get(graceKey);
  const grant=await db.subscription.findFirst({where:{dealerId,...graceWhere(now,raw)},orderBy:{grantEndsAt:"desc"},select:{grantEndsAt:true}});
  const config=policy(raw);
  return grant?.grantEndsAt ? new Date(+grant.grantEndsAt+(config.overrides[dealerId]??config.days)*day) : null;
}
