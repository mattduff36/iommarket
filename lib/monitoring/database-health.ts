import { captureBusinessEvent } from "./capture";

const projectUrl = "https://snlqivvogfqesxpbjiei.supabase.co";
// Micro compute permits 200 shared pooler clients across the production project.
const sharedPoolerClientLimit = 200;
const poolerClientsMetric = "supavisor_connections_active";
const rules = [
  { title: "Database memory commitment is high", value: "node_memory_Committed_AS_bytes", limit: "node_memory_CommitLimit_bytes", threshold: 0.9, message: "Committed memory is at least 90% of the host commit limit. Check available RAM, swap activity and compute size." },
  { title: "Database available RAM is low", value: "node_memory_MemAvailable_bytes", limit: "node_memory_MemTotal_bytes", threshold: 0.15, message: "Available RAM is at or below 15%. Check active workloads and swap activity." },
  { title: "Database connection capacity is low", value: "connection_stats_connection_count", limit: "max_connections_connection_count", threshold: 0.8, message: "Postgres is using at least 80% of its connection slots. Check active sessions and application pool usage." },
] as const;

type Warning = { title: string; message: string; percent?: number };
const unavailable = { title: "Database metrics are unavailable", message: "Check the production Supabase metrics endpoint, its credentials and its required measurements." };

export function databaseWarnings(metrics: string): Warning[] {
  const totals = new Map<string, number>();
  const wanted = new Set<string>(["pg_up", poolerClientsMetric, ...rules.flatMap(rule => [rule.value, rule.limit])]);
  for (const line of metrics.split("\n")) {
    const match = /^(\w+)(?:\{.*\})?\s+([^\s]+)\s*$/.exec(line);
    if (!match || !wanted.has(match[1])) continue;
    const value = Number(match[2]);
    if (Number.isFinite(value) && value >= 0) totals.set(match[1], (totals.get(match[1]) ?? 0) + value);
  }
  const warnings: Warning[] = [];
  let incomplete = !totals.has("pg_up");
  if (totals.get("pg_up") === 0) warnings.push({ title: "Database metrics cannot reach Postgres", message: "Supabase reports its database probe failed. Check database availability immediately." });
  for (const rule of rules) {
    const value = totals.get(rule.value);
    const limit = totals.get(rule.limit);
    if (value === undefined || !limit) {
      incomplete = true;
      continue;
    }
    const ratio = value / limit;
    const breached = rule.value === "node_memory_MemAvailable_bytes" ? ratio <= rule.threshold : ratio >= rule.threshold;
    if (breached) warnings.push({ title: rule.title, message: rule.message, percent: Math.round(100 * ratio) });
  }
  const poolerClients = totals.get(poolerClientsMetric);
  if (poolerClients === undefined) {
    incomplete = true;
  } else if (poolerClients >= sharedPoolerClientLimit * 0.8) {
    warnings.push({
      title: "Shared database pooler is nearing its client limit",
      message: "At least 160 of 200 Supabase shared pooler clients are connected. Compare traffic and application pool usage.",
      percent: Math.round(100 * poolerClients / sharedPoolerClientLimit),
    });
  }
  if (incomplete) warnings.push(unavailable);
  return warnings;
}

export async function runDatabaseHealthCheck(now: Date) {
  if (process.env.VERCEL_ENV !== "production") return { status: "skipped" };
  let warnings: Warning[];
  try {
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!key || process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "") !== projectUrl) throw new Error("Missing production metrics configuration");
    const response = await fetch(projectUrl + "/customer/v1/privileged/metrics", {
      headers: { authorization: "Basic " + Buffer.from("service_role:" + key).toString("base64") },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error("Metrics request failed");
    warnings = databaseWarnings(await response.text());
  } catch {
    warnings = [unavailable];
  }
  for (const warning of warnings) {
    await captureBusinessEvent({
      source: "BUSINESS", severity: "HIGH", title: warning.title, message: warning.message,
      component: "database-health", action: "databaseHealthCheck",
      dedupeKey: ["database-health", warning.title, now.toISOString().slice(0, 13)].join(":"),
      tags: warning.percent === undefined ? {} : { measuredPercent: warning.percent },
    });
  }
  return { status: warnings.length ? "degraded" : "healthy", warnings };
}
