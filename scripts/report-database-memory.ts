import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { Redis } from "@upstash/redis";
import { memoryAlerts, memoryKey, parseMemoryRow, slotMs } from "../lib/monitoring/database-memory";

// Read only the last seven days of numeric samples. Never print credentials or Redis errors.
async function report() {
  const env = parseEnv(readFileSync(".env.production", "utf8"));
  const url = env.KV_REST_API_URL;
  const token = env.KV_REST_API_READ_ONLY_TOKEN;
  if (!url || !token || !url.startsWith("https://")) throw new Error("Read-only configuration missing");
  const redis = new Redis({ url, token, retry: false, signal: AbortSignal.timeout(10000) });
  const end = Math.floor(Date.now() / slotMs);
  const expected = 7 * 24 * 12;
  const rows = await redis.zrange<string[]>(memoryKey, end - expected + 1, end, { byScore: true });
  const samples = rows.map(parseMemoryRow);
  const date = (slot: number) => new Date(slot * slotMs).toISOString();
  const ram = samples.flatMap(x => x.ram === null ? [] : [x.ram]);
  const commitment = samples.flatMap(x => x.commitment === null ? [] : [x.commitment]);
  const counters = { swapIn: 0, swapOut: 0, stalled: 0, oom: 0 };
  const alerts: Record<string, number> = {};
  let intervals = 0;
  for (const [i, sample] of samples.entries()) {
    for (const warning of memoryAlerts(samples.slice(Math.max(0, i - 3), i + 1))) {
      alerts[warning.title] = (alerts[warning.title] ?? 0) + 1;
    }
    const prior = samples[i - 1];
    if (!prior || prior.slot + 1 !== sample.slot || prior.boot === null || prior.boot !== sample.boot) continue;
    const fields = Object.keys(counters) as (keyof typeof counters)[];
    if (!fields.every(k => {
      const value = sample[k], before = prior[k];
      return value !== null && before !== null && value >= before;
    })) continue;
    intervals++;
    for (const k of fields) counters[k] += Number(sample[k]) - Number(prior[k]);
  }
  console.log(JSON.stringify({
    expected, observed: samples.length, comparableIntervals: intervals,
    first: samples.length ? date(samples[0].slot) : null,
    last: samples.length ? date(samples[samples.length - 1].slot) : null,
    ramReadings: ram.length, minimumAvailablePercent: ram.length ? Math.min(...ram) : null,
    below25: ram.filter(x => x < 25).length, atOrBelow15: ram.filter(x => x <= 15).length,
    maximumCommitmentPercent: commitment.length ? Math.max(...commitment) : null,
    counterChanges: counters, sustainedWarningWindows: alerts,
  }, null, 2));
}

report().catch(() => {
  console.error("Unable to read production memory history. Check read-only access and sample format.");
  process.exitCode = 1;
});
