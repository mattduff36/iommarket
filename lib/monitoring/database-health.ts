import { recordCollectionCheck } from "./database-health-streak";
import { elapsedMs } from "./error-context";
import { acknowledgeOom, memoryMetrics, memorySample, recordMemory, type MemorySample, type Warning } from "./database-memory";
import { captureBusinessEvent } from "./capture";

const projectUrl = "https://snlqivvogfqesxpbjiei.supabase.co";
// Micro compute permits 200 shared pooler clients across the production project.
const sharedPoolerClientLimit = 200;
const poolerClientsMetric = "supavisor_connections_active";
const rules = [
  { title: "Database available RAM is low", value: "node_memory_MemAvailable_bytes", limit: "node_memory_MemTotal_bytes", threshold: 0.15, severity: "HIGH", message: "Available RAM is at or below 15%. Check active workloads and swap activity." },
  { title: "Database connection capacity is low", value: "connection_stats_connection_count", limit: "max_connections_connection_count", threshold: 0.8, severity: "HIGH", message: "Postgres is using at least 80% of its connection slots. Check active sessions and application pool usage." },
] as const;

const unavailable = { severity: "LOW" as const, title: "Database metrics are unavailable", message: "Some database monitoring readings are missing. The next scheduled check will try again." };

function readMetrics(metrics: string, now: Date) {
  const totals = new Map<string, number>();
  const wanted = new Set<string>(["pg_up", poolerClientsMetric, ...Object.values(memoryMetrics), ...rules.flatMap(rule => [rule.value, rule.limit])]);
  const ambiguous = new Set<string>();
  for (const line of metrics.split("\n")) {
    const match = /^(\w+)(?:\{.*\})?\s+([^\s]+)\s*$/.exec(line);
    if (!match || !wanted.has(match[1])) continue;
    const name = match[1];
    // Only connection counters are additive across labelled series.
    if (name !== poolerClientsMetric && name !== "connection_stats_connection_count" && totals.has(name)) {
      ambiguous.add(name);
    }
    const value = Number(match[2]);
    if (name === poolerClientsMetric && (!Number.isSafeInteger(value) || value < 0)) ambiguous.add(name);
    if (Number.isFinite(value) && value >= 0) totals.set(match[1], (totals.get(match[1]) ?? 0) + value);
  }
  for (const name of ambiguous) totals.delete(name);
  const warnings: Warning[] = [];
  const missing = [...wanted].filter(name => !totals.has(name) || ((name === memoryMetrics.limit || rules.some(rule => rule.limit === name)) && totals.get(name) === 0));
  if (totals.get("pg_up") === 0) warnings.push({ severity: "CRITICAL", title: "Database metrics cannot reach Postgres", message: "Supabase reports its database probe failed. Check database availability immediately." });
  for (const rule of rules) {
    const value = totals.get(rule.value);
    const limit = totals.get(rule.limit);
    if (value === undefined || !limit) {
      continue;
    }
    const ratio = value / limit;
    const breached = rule.value === "node_memory_MemAvailable_bytes" ? ratio <= rule.threshold : ratio >= rule.threshold;
    if (breached) warnings.push({ severity: rule.severity, title: rule.title, message: rule.message, percent: Math.round(100 * ratio) });
  }
  const poolerClients = totals.get(poolerClientsMetric);
  const poolerWarning: Warning | undefined = poolerClients !== undefined && poolerClients >= sharedPoolerClientLimit * 0.8
    ? {
      severity: "HIGH", title: "Shared database pooler is nearing its client limit",
      message: "At least 160 of 200 Supabase shared pooler clients are connected. Compare traffic and application pool usage.",
      percent: Math.round(100 * poolerClients / sharedPoolerClientLimit),
    } : undefined;
  if (poolerWarning) warnings.push(poolerWarning);
  if (missing.length) warnings.push({ ...unavailable, gapReason: "missing or invalid: " + missing.join(", ") });
  return { warnings, memory: memorySample(totals, now), up: totals.get("pg_up") === 1, poolerWarning };
}

async function collectMetrics(key: string, now: Date) {
  const signal = AbortSignal.timeout(8000);
  const request = () => fetch(projectUrl + "/customer/v1/privileged/metrics", {
    headers: { authorization: "Basic " + Buffer.from("service_role:" + key).toString("base64") },
    cache: "no-store", redirect: "error", signal,
  });
  const response = await request();
  if (!response.ok) return { warnings: [{ ...unavailable, gapReason: "HTTP " + response.status }], memory: undefined };
  let first: string;
  try {
    first = await response.text();
  } catch {
    return { warnings: [{ ...unavailable, gapReason: signal.aborted ? "timeout" : "reading response" }], memory: undefined };
  }
  const result = readMetrics(first, now);
  if (!result.up || !result.warnings.some(w => w.gapReason === "missing or invalid: " + poolerClientsMetric)) return result;
  // Fill just this field. A failed follow-up must never erase the original pressure warnings.
  try {
    const retry = await request();
    if (retry.ok) {
      const check = readMetrics(await retry.text(), now);
      if (!check.up) {
        result.warnings.push(...check.warnings.filter(w => w.severity === "CRITICAL"));
      }
      if (check.up && !check.warnings.some(w => w.gapReason)) {
        const warnings = result.warnings.filter(w => !w.gapReason);
        if (check.poolerWarning) warnings.push(check.poolerWarning);
        return { warnings, memory: result.memory };
      }
    }
  } catch {
    // Keep the specific gap and its existing alert escalation.
  }
  return result;
}

export function databaseWarnings(metrics: string): Warning[] {
  return readMetrics(metrics, new Date()).warnings;
}

export async function runDatabaseHealthCheck(now: Date, operationRef = crypto.randomUUID()) {
  if (process.env.VERCEL_ENV !== "production") return { status: "skipped" };
  const started = Date.now();
  let warnings: Warning[];
  let memory: MemorySample | undefined;
  let reason = "configuration";
  try {
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!key || process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "") !== projectUrl) throw new Error("Missing production metrics configuration");
    reason = "network request";
    ({ warnings, memory } = await collectMetrics(key, now));
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") reason = "timeout";
    warnings = [{ ...unavailable, gapReason: reason }];
  }
  const extra = { operationFacts: { operationRef, stage: "maintenance-database", durationMs: elapsedMs(started) } };
  async function deliver(warning: Warning) {
    if (warning.gapReason) return;
    const captured = await captureBusinessEvent({
      source: "BUSINESS", severity: warning.severity, title: warning.title, message: warning.message,
      component: "database-health", action: "databaseHealthCheck", extra,
      dedupeKey: warning.oomId ? "database-health:" + warning.oomId : ["database-health", warning.title, now.toISOString().slice(0, warning.severity === "LOW" ? 10 : 13)].join(":"),
      tags: warning.percent === undefined ? {} : { measuredPercent: warning.percent },
    });
    if (warning.oomId && captured) await acknowledgeOom(warning.oomId);
  }
  for (const warning of warnings) await deliver(warning);
  if (memory) {
    try {
      const pressure = await recordMemory(memory);
      warnings.push(...pressure);
      for (const warning of pressure) await deliver(warning);
    } catch {
      console.error("Database memory history unavailable");
      warnings.push({ ...unavailable, gapReason: "memory history unavailable" });
    }
  }
  const gap = warnings.find(warning => warning.gapReason);
  if (gap) console.warn("Database metrics collection gap", now.toISOString(), gap.gapReason);
  const start = await recordCollectionCheck(now, Boolean(gap));
  if (gap && start !== null) {
    const sustained = Math.floor(now.getTime() / 300_000) - start >= 12;
    await captureBusinessEvent({
      source: "BUSINESS", severity: sustained ? "HIGH" : "LOW",
      title: sustained ? "Database monitoring has been incomplete for an hour" : gap.title,
      message: sustained ? "Database readings have been incomplete for at least an hour. Check the production metrics endpoint and its required measurements." : gap.message,
      component: "database-health", action: "databaseHealthCheck", extra,
      dedupeKey: sustained ? "database-health:sustained-gap:" + start : "database-health:brief-gap:" + now.toISOString().slice(0, 10), tags: { reason: gap.gapReason! },
    });
  }
  return { status: warnings.length ? "degraded" : "healthy", warnings, memory };
}
