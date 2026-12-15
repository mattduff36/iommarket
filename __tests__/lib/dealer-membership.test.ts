import {describe,it,expect,vi} from "vitest";
import {calendarDay,noticeFor,snapshot,record} from "@/lib/dealers/billing/membership";
import {day,graceWhere,policy} from "@/lib/dealers/billing/grace";
import type {Prisma} from "@prisma/client";

describe("dealer membership continuity",()=>{
 const now=new Date("2027-01-02T00:00:00Z");
 it("keeps grace separate from paid, revoked, bridge and publishing entitlement",()=>{
  const where=graceWhere(now,{days:14,overrides:{held:0}});
  expect(where).toMatchObject({source:"ADMIN_GRANT",revokedAt:null,status:"ACTIVE",paymentProvider:"ADMIN",NOT:{id:{startsWith:"billing-bridge-"}}});
  expect(where.OR).toEqual([{dealerId:{notIn:["held"]},grantEndsAt:{gt:new Date(+now-14*day),lte:now}},{dealerId:"held",grantEndsAt:{gt:now,lte:now}}]);
 });
 it("defaults to 14 days and handles a local summer midnight",()=>{
  expect(policy().days).toBe(14);
  expect(calendarDay(new Date("2027-07-01T23:00:00Z"))).toBe("2027-07-02");
 });
 it.each([14,7,1,0,-7,-12,-14])("notifies at day %s",n=>{
  expect(noticeFor(new Date(+now+n*day),null,"a",now)).toBeTruthy();
 });
 it("does not notify between milestones",()=>expect(noticeFor(new Date(+now-3*day),null,"a",now)).toBeNull());
 it("rejects corrupt pending changes",()=>expect(()=>record({pending:{action:"pause"}})).toThrow());
 const sub={source:"PAYMENT",paymentProvider:"RIPPLE",providerSubscriptionId:"signup",status:"ACTIVE",currentPeriodEnd:now};
 function read(rows:unknown[],offer:unknown=null){
  const tx={dealerBillingOffer:{findFirst:vi.fn().mockResolvedValue(offer)},subscription:{findMany:vi.fn().mockResolvedValue(rows)},siteSetting:{findUnique:vi.fn().mockResolvedValue(null)}};
  return snapshot(tx as unknown as Prisma.TransactionClient,"d",now);
 }
 it("requires one bound active subscription",async()=>{
  expect((await read([sub])).target).toBe("signup");
  expect((await read([{...sub,status:"CANCELLED",providerLifecycle:"PAUSED",cancelAtPeriodEnd:true}])).target).toBe("signup");
  expect((await read([sub,sub])).target).toBeNull();
  expect((await read([sub],{status:"ARRANGED",rippleSignupId:"different"})).target).toBeNull();
  expect((await read([sub],{status:"ON_HOLD"})).target).toBeNull();
  expect((await read([],{status:"ARRANGED",rippleSignupId:"future",firstDue:now})).next).toBe("2027-01-02");
 });
});
