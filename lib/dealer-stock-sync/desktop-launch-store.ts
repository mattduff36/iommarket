import { expiringMap, withWorkerState } from "./worker-state";
import { z } from "zod";
import type { DesktopEnvironment } from "./desktop-config";

export const LAUNCH_TTL_SECONDS = 90;
export const launchJobIds = z.array(z.string().regex(/^[a-z0-9]{8,40}$/)).min(1).max(100)
  .refine(ids => new Set(ids).size === ids.length);
const recordSchema = z.object({
  adminId: z.string().regex(/^c[a-z0-9]{24,32}$/), environment: z.enum(["preview", "production"]),
  launchId: z.string().uuid(), mode: z.enum(["open", "task"]),
  jobIds: z.array(z.string().regex(/^[a-z0-9]{8,40}$/)).max(100), expiresAt: z.number().int(),
}).strict().refine(value => value.mode === "task" ? launchJobIds.safeParse(value.jobIds).success : value.jobIds.length === 0);
export type LaunchRecord = z.infer<typeof recordSchema>;
export interface DesktopLaunchStore {
  put(hash: string, record: LaunchRecord): Promise<boolean>;
  take(hash: string): Promise<LaunchRecord | null>;
}

export function createLaunchStore(env: Record<string, string | undefined>, environment: DesktopEnvironment): DesktopLaunchStore {
  if (env.VERCEL_ENV !== environment) throw new Error("Launch service unavailable.");
  return {
    put: (hash,record)=>withWorkerState(environment,"launch",(data,now)=>{
      const records=expiringMap<LaunchRecord>(data,"codes",now);
      if (!/^[a-f0-9]{64}$/.test(hash) || record.environment!==environment || records.has(hash)) return false;
      records.set(hash,recordSchema.parse({...record,expiresAt:Math.min(record.expiresAt,now+LAUNCH_TTL_SECONDS*1000)}));
      return true;
    }),
    take: hash=>withWorkerState(environment,"launch",(data,now)=>{
      const records=expiringMap<LaunchRecord>(data,"codes",now);
      const record=records.get(hash);
      records.delete(hash);
      return record?.environment===environment ? recordSchema.parse(record) : null;
    }),
  };
}

export function memoryLaunchStore(now: () => number): DesktopLaunchStore {
  const records = new Map<string, LaunchRecord>();
  return {
    async put(hash, record) {
      if (records.has(hash)) return false;
      records.set(hash, recordSchema.parse(record)); return true;
    },
    async take(hash) {
      const record = records.get(hash); records.delete(hash);
      return record && record.expiresAt > now() ? record : null;
    },
  };
}
