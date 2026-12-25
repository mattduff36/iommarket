import { Redis } from "@upstash/redis";
import { z } from "zod";
import type { MonitoringSeverity } from "./types";

export const memoryKey = "{itrader:monitoring:production:database-memory:v1}:samples";
const pendingKey = "{itrader:monitoring:production:database-memory:v1}:pending";
export const slotMs = 300_000;
export const memoryMetrics = {
  commitment: "node_memory_Committed_AS_bytes",
  limit: "node_memory_CommitLimit_bytes",
  swapIn: "node_vmstat_pswpin",
  swapOut: "node_vmstat_pswpout",
  stalled: "node_pressure_memory_stalled_seconds_total",
  oom: "node_vmstat_oom_kill",
  boot: "node_boot_time_seconds",
} as const;

const reading = z.number().finite().nonnegative().nullable();
const schema = z.object({
  slot: z.number().int().nonnegative(), ram: reading, commitment: reading,
  swapIn: reading, swapOut: reading, stalled: reading, oom: reading, boot: reading,
});
export type MemorySample = z.infer<typeof schema>;
export type Warning = { severity: MonitoringSeverity; title: string; message: string; percent?: number; gapReason?: string; oomId?: string };

export function memorySample(totals: Map<string, number>, now: Date): MemorySample {
  const percent = (metric: string, capacity: string) => {
    const value = totals.get(metric);
    const limit = totals.get(capacity);
    return value === undefined || !limit ? null : 100 * (value / limit);
  };
  return {
    slot: Math.floor(now.getTime() / slotMs),
    ram: percent("node_memory_MemAvailable_bytes", "node_memory_MemTotal_bytes"),
    commitment: percent(memoryMetrics.commitment, memoryMetrics.limit),
    swapIn: totals.get(memoryMetrics.swapIn) ?? null,
    swapOut: totals.get(memoryMetrics.swapOut) ?? null,
    stalled: totals.get(memoryMetrics.stalled) ?? null,
    oom: totals.get(memoryMetrics.oom) ?? null,
    boot: totals.get(memoryMetrics.boot) ?? null,
  };
}

export function memoryAlerts(samples: MemorySample[]): Warning[] {
  const alerts: Warning[] = [];
  const current = samples.at(-1);
  if (!current) return alerts;
  // Four adjacent five-minute slots give three complete intervals.
  if (samples.length !== 4 || samples.some((x, i) => x.slot !== current.slot - 3 + i)) return alerts;
  if (current.ram !== null && current.ram > 15 && samples.every(x => x.ram !== null && x.ram < 25)) {
    alerts.push({ severity: "MEDIUM", title: "Database available RAM remains below 25%",
      message: "Available RAM was below 25% for four consecutive checks. Review workload and swap activity.",
      percent: Math.round(current.ram) });
  }
  const sustained = (metric: "swapOut" | "stalled", minimum: number) =>
    samples.slice(1).every((x, i) => {
      const previous = samples[i];
      const before = previous[metric], after = x[metric];
      return x.boot !== null && x.boot === previous.boot && before !== null && after !== null && after - before >= minimum;
    });
  if (sustained("swapOut", 256)) {
    alerts.push({ severity: "MEDIUM", title: "Database host is persistently swapping",
      message: "At least 256 pages were swapped out in each of the last three five-minute intervals. Check available RAM and query latency." });
  }
  if (sustained("stalled", 3)) {
    alerts.push({ severity: "HIGH", title: "Database host has sustained memory stalls",
      message: "Memory pressure stalled all active tasks for at least three seconds in each of three five-minute intervals." });
  }
  return alerts;
}

// First observation wins per slot. Retries can replay the same alerts through
// normal event deduplication. Late cron invocations cannot rewrite the window.
const record = `
local slot = tonumber(ARGV[1])
local latest = redis.call('ZREVRANGE', KEYS[1], 0, 0, 'WITHSCORES')
if #latest > 0 and tonumber(latest[2]) > slot then return {} end
if #latest == 0 or tonumber(latest[2]) < slot then
  if #latest > 0 and ARGV[3] ~= '' and ARGV[4] ~= '' then
    local previous = redis.call('ZREVRANGE', KEYS[1], 0, 3)
    for _, entry in ipairs(previous) do
      local sample = cjson.decode(string.sub(entry, 4))
      if type(sample.oom) == 'number' and type(sample.boot) == 'number' then
        local baseline = sample.boot == tonumber(ARGV[3]) and sample.oom or 0
        if tonumber(ARGV[4]) > baseline then
          redis.call('ZADD', KEYS[2], slot, 'oom:' .. ARGV[3] .. ':' .. ARGV[4])
          redis.call('EXPIRE', KEYS[2], 864000)
        end
        break
      end
    end
  end
  redis.call('ZADD', KEYS[1], slot, ARGV[2])
  redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', slot - 2880)
  redis.call('EXPIRE', KEYS[1], 864000)
end
local result = redis.call('ZRANGE', KEYS[1], -4, -1)
for _, id in ipairs(redis.call('ZRANGE', KEYS[2], 0, 2)) do
  table.insert(result, id)
end
return result
`;

export function parseMemoryRow(raw: string): MemorySample {
  if (!raw.startsWith("v1|")) throw new Error("Invalid memory sample version");
  return schema.parse(JSON.parse(raw.slice(3)));
}

function historyStore() {
  return Redis.fromEnv({ signal: () => AbortSignal.timeout(2500), retry: false });
}

export async function acknowledgeOom(id: string) {
  await historyStore().zrem(pendingKey, id);
}

export async function recordMemory(sample: MemorySample) {
  const rows = await historyStore().eval<(number | string)[], string[]>(record,
    [memoryKey, pendingKey], [sample.slot, "v1|" + JSON.stringify(schema.parse(sample)), sample.boot ?? "", sample.oom ?? ""]);
  const alerts: Warning[] = [];
  const samples: MemorySample[] = [];
  for (const row of rows) {
    if (/^oom:\d+:\d+$/.test(row)) {
      alerts.push({ severity: "CRITICAL", title: "Database host ran out of memory", oomId: row,
        message: "The host recorded an out-of-memory kill. Check database availability and workload immediately." });
    } else samples.push(parseMemoryRow(row));
  }
  return [...alerts, ...memoryAlerts(samples)];
}
