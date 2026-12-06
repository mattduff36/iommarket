/* @vitest-environment node */
import { afterEach, expect, it, vi } from "vitest";
import { captureBusinessEvent } from "@/lib/monitoring/capture";
import { recordCollectionCheck } from "@/lib/monitoring/database-health-streak";
import { databaseWarnings, runDatabaseHealthCheck } from "@/lib/monitoring/database-health";

import { exceptionSeverity } from "@/lib/monitoring/severity";

vi.mock("@/lib/monitoring/capture", () => ({ captureBusinessEvent: vi.fn() }));
vi.mock("@/lib/monitoring/database-health-streak", () => ({ recordCollectionCheck: vi.fn() }));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const sample = [
  'supavisor_connections_active{mode="transaction"} 150', 'supavisor_connections_active{mode="session"} 9',
  "pg_up 1", "node_memory_Committed_AS_bytes 89", "node_memory_CommitLimit_bytes 100",
  "node_memory_MemAvailable_bytes 16", "node_memory_MemTotal_bytes 100",
  'connection_stats_connection_count{username="one"} 20',
  'connection_stats_connection_count{username="two"} 19', "max_connections_connection_count 50",
].join("\n");

it("accepts a healthy sample and detects each pressure threshold independently", () => {
  expect(databaseWarnings(sample)).toEqual([]);
  const breached = sample.replace("bytes 89", "bytes 90").replace("bytes 16", "bytes 15").replace("} 19", "} 20");
  expect(databaseWarnings(breached).map(warning => [warning.percent, warning.severity])).toEqual([[90, "LOW"], [15, "HIGH"], [80, "HIGH"]]);
});

it("reports missing metrics and exporter database failures", () => {
  expect(databaseWarnings("pg_up 0").map(warning => warning.title)).toEqual([
    "Database metrics cannot reach Postgres", "Database metrics are unavailable",
  ]);
});

it("warns at the combined pooler boundary independently of Postgres slots", () => {
  const warnings = databaseWarnings(sample.replace('session"} 9', 'session"} 10'));
  expect(warnings).toEqual([expect.objectContaining({ title: "Shared database pooler is nearing its client limit", percent: 80 })]);
  expect(databaseWarnings(sample.replaceAll("supavisor_connections_active", "another_metric"))[0].title).toBe("Database metrics are unavailable");
});

it("escalates an observed server refusal without promoting browser messages or other authentication failures", () => {
  const refusal = "Database error. Code: XX000. Message: (EMAXCONN) max client connections reached, limit: 200";
  expect(exceptionSeverity("SERVER", refusal, "HIGH")).toBe("CRITICAL");
  expect(exceptionSeverity("CLIENT", refusal)).toBe("MEDIUM");
  expect(exceptionSeverity("SERVER", "(EAUTHQUERY) authentication query failed")).toBe("HIGH");
});

it("groups brief gaps by day and alerts once per uninterrupted hour-long gap", async () => {
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://snlqivvogfqesxpbjiei.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test");
  vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })));
  const initial = new Date("2026-12-06T09:00:00Z").getTime();
  const slot = Math.floor(initial / 300_000);
  vi.mocked(recordCollectionCheck).mockResolvedValueOnce(null).mockResolvedValue(slot);
  for (const minutes of [0, 10, 55, 60, 65]) {
    await runDatabaseHealthCheck(new Date(initial + minutes * 60_000));
  }
  expect(vi.mocked(captureBusinessEvent).mock.calls.map(([event]) => [event.severity, event.dedupeKey])).toEqual([
    ["LOW", "database-health:brief-gap:2026-12-06"],
    ["LOW", "database-health:brief-gap:2026-12-06"],
    ["HIGH", "database-health:sustained-gap:" + slot],
    ["HIGH", "database-health:sustained-gap:" + slot],
  ]);
});
