import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { expiringMap, withWorkerState, type WorkerData } from "./worker-state";
import type { PendingRecord } from "./desktop-store";
import { z } from "zod";
import { oracleDeployment, type OracleProfile } from "./oracle-pairing-config";

const codeSchema = z.string().regex(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
const id = z.uuid();
export const oracleMessageSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("poll") }).strict(),
  z.object({ op: z.literal("ready"), requestId: id, code: codeSchema }).strict(),
  z.object({ op: z.literal("failed"), requestId: id }).strict(),
]);
type OracleMessage = z.infer<typeof oracleMessageSchema>;

type Entry<T> = { value:T; expiresAt:number };
type Request = {id:string; code?:string; failed?:boolean};
const codeHash = (code:string)=>createHash("sha256").update(code).digest("hex");

function pairingData(data:WorkerData, now:number) {
  return {
    requests:expiringMap<Entry<Request>>(data,"requests",now),
    presence:expiringMap<Entry<boolean>>(data,"presence",now),
    users:expiringMap<Entry<string>>(data,"users",now),
    pending:expiringMap<Entry<PendingRecord>>(data,"pending",now),
    owners:expiringMap<Entry<string>>(data,"owners",now),
  };
}

export function oraclePairingStore(profile: OracleProfile, env: Record<string, string | undefined> = process.env) {
  const deployment = oracleDeployment(env);
  if (!deployment || !deployment.allowlist.includes(profile.adminId)) throw new Error("Oracle pairing is disabled");
  const {environment}=deployment;
  const key=profile.adminId+":"+codeHash(profile.token).slice(0,24);
  const run=<T>(op:(state:ReturnType<typeof pairingData>,now:number)=>T)=>
    withWorkerState(environment,"auth",(data,now)=>op(pairingData(data,now),now));
  return {
    available:()=>run(s=>s.presence.has(key)),
    async agent(message:OracleMessage) {
      return run((s,now)=>{
        const current=s.requests.get(key);
        const request=current?.value;
        if (message.op==="poll") {
          s.presence.set(key,{value:true,expiresAt:now+90_000});
          return {ok:true as const,requestId:request && !request.code && !request.failed ? request.id : null};
        }
        if (!request || request.id!==message.requestId || request.failed) return {ok:false};
        if (message.op==="failed") {
          if (request.code) return {ok:false};
          s.requests.set(key,{value:{id:request.id,failed:true},expiresAt:now+4000});
          return {ok:true};
        }
        if (request.code) return {ok:request.code===message.code};
        const hash=codeHash(message.code);
        const pointer=s.users.get(hash)?.value;
        const pending=pointer ? s.pending.get(pointer) : undefined;
        const record=pending?.value;
        const owner=s.owners.get(hash)?.value;
        if (!pending || !record || record.status!=="pending" || record.environment!==environment ||
          record.clientVersion!=="1.1.15-linux.1" || record.deviceName!=="Oracle Stock Update VM" ||
          record.userCodeHash!==hash || pending.expiresAt-now<1000 || (owner && owner!==profile.adminId)) return {ok:false};
        s.owners.set(hash,{value:profile.adminId,expiresAt:pending.expiresAt+1000});
        s.requests.set(key,{value:{id:request.id,code:message.code},expiresAt:Math.min(pending.expiresAt,now+60_000)});
        return {ok:true};
      });
    },
    async invitation(): Promise<{ code: string } | { error: string }> {
      const deadline=Date.now()+40_000;
      const freshId=randomUUID();
      while (Date.now()<deadline) {
        const result=await run((s,now)=>{
          if (!s.presence.has(key)) return null;
          const request=s.requests.get(key)?.value;
          if (request?.failed) return null;
          if (request?.code && s.users.has(codeHash(request.code))) return request.code;
          if (!request || request.code) s.requests.set(key,{value:{id:freshId},expiresAt:now+75_000});
          return "waiting";
        });
        if (!result) return {error:"The VM could not start pairing. Check its connection and try again."};
        if (result!=="waiting") return {code:result};
        await delay(1800);
      }
      return {error:"The VM has not replied yet. Try linking again."};
    },
  };
}
