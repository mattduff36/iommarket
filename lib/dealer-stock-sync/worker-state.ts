import type { DesktopEnvironment } from "./desktop-config";

// Shared by serverless instances. Keep records in the application's own private
// schema. Never use the public request limiter as a fallback for worker state.
export type WorkerData = Map<string, unknown>;
export function collection<T>(data: WorkerData, key: string): Map<string,T> {
  if (!data.has(key)) data.set(key,new Map());
  const map = data.get(key);
  if (!(map instanceof Map)) throw new Error("Invalid stock state");
  return map;
}

export function encodeState(state: WorkerData) {
  return JSON.stringify(state, (_, item) => item instanceof Map ? { mapEntries:[...item] } :
    item instanceof Set ? { setEntries:[...item] } : item);
}
export function decodeState(json: string): WorkerData {
  const result = JSON.parse(json, (_, item) => Array.isArray(item?.mapEntries) ? new Map(item.mapEntries) :
    Array.isArray(item?.setEntries) ? new Set(item.setEntries) : item);
  if (!(result instanceof Map)) throw new Error("Invalid worker state");
  return result;
}

export async function withWorkerState<T>(environment: DesktopEnvironment, namespace: "auth"|"control"|"launch"|"security",
  work: (data:WorkerData, now:number)=>Promise<T> | T): Promise<T> {
  const {db} = await import("@/lib/db");
  return db.$transaction(async tx=>{
    // One small row per purpose. Serialise creation as well as consumption,
    // including concurrent approvals, one-use launches, revocations and stops.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"stock-runtime:"+environment+":"+namespace},0))::text AS locked`;
    const [record] = await tx.$queryRaw<{payload:string}[]>`
      SELECT payload FROM stock_runtime.state WHERE environment=${environment} AND namespace=${namespace}
      AND expires_at > clock_timestamp() FOR UPDATE`;
    const state = record ? decodeState(record.payload) : new Map();
    const result = await work(state,Date.now());
    const json = encodeState(state);
    if (json !== record?.payload) {
      const seconds = namespace === "auth" ? 31*86400 : namespace === "security" ? 3600 : 300;
      await tx.$executeRaw`INSERT INTO stock_runtime.state(environment,namespace,payload,expires_at)
        VALUES (${environment},${namespace},${json},clock_timestamp()+make_interval(secs=>${seconds}::int))
        ON CONFLICT (environment,namespace) DO UPDATE SET payload=excluded.payload,expires_at=excluded.expires_at`;
    }
    return result;
  },{ timeout:8000 });
}

export function expiringMap<T extends {expiresAt:number}>(data:WorkerData,key:string,now:number) {
  const map = collection<T>(data,key);
  for (const [id,record] of map) if (record.expiresAt<=now) map.delete(id);
  return map;
}
