import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { oracleProfiles, profileForBearer } from "@/lib/dealer-stock-sync/oracle-pairing-config";
import { oracleMessageSchema, oraclePairingStore } from "@/lib/dealer-stock-sync/oracle-pairing";

import {createLiveDesktopStore} from "@/lib/dealer-stock-sync/desktop-store";
import {createLaunchStore} from "@/lib/dealer-stock-sync/desktop-launch-store";
import {createLiveWorkerControlStore} from "@/lib/dealer-stock-sync/worker-control-store";

const snapshots=vi.hoisted(()=>new Map<string,string>());
vi.mock("@/lib/dealer-stock-sync/worker-state",async importOriginal=>{
  const state=await importOriginal<typeof import("@/lib/dealer-stock-sync/worker-state")>();
  return {...state,withWorkerState:async (env:string,ns:string,op:(data:Map<string,unknown>,now:number)=>unknown)=>{
    const key=env+":"+ns;
    const data=state.decodeState(snapshots.get(key)??state.encodeState(new Map()));
    const result=await op(data,Date.now());
    snapshots.set(key,state.encodeState(data));
    return result;
  }};
});
vi.mock("@upstash/redis",()=>({Redis:class{constructor(){throw new Error("Shared Redis must not be contacted");}}}));

const profile = { adminId: "cadmin0000000000000000001", token: randomBytes(32).toString("base64url") };
const second = { adminId: "cadmin0000000000000000002", token: randomBytes(32).toString("base64url") };
const project = "syneonzucehwlghqmfbg";
const env = {
  VERCEL_ENV: "preview", NEXT_PUBLIC_APP_URL: "https://itrader.dev",
  NEXT_PUBLIC_SUPABASE_URL: `https://${project}.supabase.co`,
  DATABASE_URL: `postgresql://postgres@db.${project}.supabase.co:5432/postgres`,
  DEALER_STOCK_DESKTOP_ENABLED: "1", DEALER_STOCK_DESKTOP_API_ONLY: "1",
  DEALER_STOCK_DESKTOP_ALLOWED_ADMIN_IDS: [profile, second].map(p => p.adminId).join(","),
  ORACLE_PAIRING_PROFILES: JSON.stringify([profile, second]),
  UPSTASH_REDIS_REST_URL: "https://redis.example.invalid", UPSTASH_REDIS_REST_TOKEN: "fixture",
};
const productionProject = "snlqivvogfqesxpbjiei";
const production = {
  ...env, VERCEL_ENV: "production", NEXT_PUBLIC_APP_URL: "https://itrader.im",
  NEXT_PUBLIC_SUPABASE_URL: `https://${productionProject}.supabase.co`,
  DATABASE_URL: `postgresql://postgres@db.${productionProject}.supabase.co:5432/postgres`,
  DEALER_STOCK_SYNC_PRODUCTION_ENABLED: "1", ORACLE_STOCK_PRODUCTION_ENABLED: "1",
};

afterEach(() => { snapshots.clear(); vi.resetAllMocks(); });

describe("Oracle account pairing", () => {
  it("binds independent bearer credentials to the configured allowlisted admin", () => {
    const profiles = oracleProfiles(env);
    expect(profiles).toEqual([profile, second]);
    expect(profileForBearer(profiles, `Bearer ${second.token}`)).toEqual(second);
    expect(profileForBearer(profiles, "Bearer " + randomBytes(32).toString("base64url"))).toBeUndefined();
    expect(profileForBearer(profiles, null)).toBeUndefined();
  });
  it("fails closed for environment mismatch, duplicate tokens or IDs, and unknown accounts", () => {
    expect(oracleProfiles({ ...env, VERCEL_ENV: "production" })).toEqual([]);
    expect(oracleProfiles({ ...env, NEXT_PUBLIC_APP_URL: "https://itrader.im" })).toEqual([]);
    for (const duplicate of [{ ...second, token: profile.token }, { ...second, adminId: profile.adminId }]) {
      expect(oracleProfiles({ ...env, ORACLE_PAIRING_PROFILES: JSON.stringify([profile, duplicate]) })).toEqual([]);
    }
    expect(oracleProfiles({ ...env, DEALER_STOCK_DESKTOP_ALLOWED_ADMIN_IDS: profile.adminId })).toEqual([profile]);
  });
  it("requires the canonical production host, production DB and both independent production gates", () => {
    expect(oracleProfiles(production)).toEqual([profile, second]);
    for (const override of [
      { DEALER_STOCK_SYNC_PRODUCTION_ENABLED: "0" }, { ORACLE_STOCK_PRODUCTION_ENABLED: "0" },
      { DATABASE_URL: env.DATABASE_URL }, { NEXT_PUBLIC_APP_URL: "https://itrader.dev" },
      { NEXT_PUBLIC_APP_URL: "https://www.itrader.im" }, { NEXT_PUBLIC_SUPABASE_URL: env.NEXT_PUBLIC_SUPABASE_URL },
    ]) expect(oracleProfiles({ ...production, ...override })).toEqual([]);
  });
  it("isolates environments, profile requests and live PKCE pointers across server instances", async()=>{
    const a=oraclePairingStore(profile,production);
    await a.agent({op:"poll"});
    expect(await oraclePairingStore(profile,env).available()).toBe(false);
    expect(await oraclePairingStore(second,production).available()).toBe(false);
    expect(await oraclePairingStore(profile,production).available()).toBe(true);
    expect([...snapshots.values()].join("")).not.toContain(profile.token);
    const code="ABCDEFGH";
    const codeHash=createHash("sha256").update(code).digest("hex");
    const store=createLiveDesktopStore(production,"production");
    await store.savePending("pkce",{status:"pending",clientVersion:"1.1.15-linux.1",deviceName:"Oracle Stock Update VM",
      environment:"production",userCodeHash:codeHash,adminId:null,deviceId:"dev_"+"a".repeat(22),challenge:"challenge",
      expiresAt:new Date(Date.now()+60000).toISOString()},60);
    expect(await store.approve(codeHash,profile.adminId,"production")).toBe("missing");
    const invitation=a.invitation();
    await new Promise(resolve=>setTimeout(resolve,10));
    const poll=await a.agent({op:"poll"});
    const requestId=("requestId" in poll && poll.requestId) || "";
    expect(requestId).toBeTruthy();
    expect(await a.agent({op:"ready",requestId,code:"BCDEFGHJ"})).toEqual({ok:false});
    expect(await oraclePairingStore(second,production).agent({op:"ready",requestId,code})).toEqual({ok:false});
    expect(await a.agent({op:"ready",requestId,code})).toEqual({ok:true});
    expect(await invitation).toEqual({code});
    expect(await store.approve(codeHash,second.adminId,"production")).toBe("missing");
    expect(await store.approve(codeHash,profile.adminId,"production")).toBe("ok");
    expect(await store.claim("pkce","challenge","hash",60,new Date(Date.now()+60000).toISOString(),new Date().toISOString())).toBe("issued");
    const fresh=createLiveDesktopStore(production,"production");
    expect(await fresh.readSession("hash")).toMatchObject({scopedVm:true,adminId:profile.adminId});
    expect(await createLiveDesktopStore(env,"preview").readSession("hash")).toBeNull();
    expect(await fresh.revokeSession("hash")).toBe("ok");
    expect(await store.readSession("hash")).toBeNull();
  });
  it("does not allow another administrator or an arbitrary pairing URL",()=>{
    expect(oracleMessageSchema.safeParse({op:"poll",adminId:second.adminId}).success).toBe(false);
    expect(oracleMessageSchema.safeParse({op:"ready",requestId:randomUUID(),code:"https://example.test"}).success).toBe(false);
  });
  it("keeps commands and one-use launch tickets without creating shared limiter buckets",async()=>{
    const store=createLiveDesktopStore(env,"preview");
    for(const key of ["worker-heartbeat:admin","desktop-jobs:preview:admin","worker-command:admin"]) {
      expect(await store.consumeRate(key,1,60)).toBe(true);
      expect(await store.consumeRate(key,1,60)).toBe(true);
    }
    expect(snapshots.size).toBe(0);
    expect(await store.consumeRate("begin:ip",1,60)).toBe(true);
    expect(await store.consumeRate("begin:ip",1,60)).toBe(false);
    const tickets=createLaunchStore(env,"preview");
    const hash="a".repeat(64);
    const ticket={adminId:profile.adminId,environment:"preview" as const,launchId:randomUUID(),mode:"open" as const,jobIds:[],expiresAt:Date.now()+50000};
    expect(await tickets.put(hash,ticket)).toBe(true);
    expect(await createLaunchStore(env,"preview").take(hash)).toEqual(ticket);
    expect(await tickets.take(hash)).toBeNull();
    const ctl=createLiveWorkerControlStore(env,"preview");
    const now=Date.now(), instanceId=randomUUID(), deviceId="dev_"+"a".repeat(22);
    const device={adminId:profile.adminId,deviceId};
    const presence={instanceId,state:"connected" as const,activity:[],acknowledgedCommandId:null,lastSeenAt:new Date(now).toISOString(),lastSeenMs:now};
    await ctl.recordHeartbeat({...device,presence,acknowledgedCommandId:null});
    const command={id:randomUUID(),action:"start" as const,instanceId,jobIds:["cjob123456"]};
    expect(await ctl.putCommand({...device,instanceId,command,nowMs:now})).toBe("ok");
    const other=createLiveWorkerControlStore(env,"preview");
    expect(await other.recordHeartbeat({...device,presence,acknowledgedCommandId:null})).toEqual(command);
    expect(await other.recordHeartbeat({...device,presence,acknowledgedCommandId:command.id})).toBeNull();
  });
});
