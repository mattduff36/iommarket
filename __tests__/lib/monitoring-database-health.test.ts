/* @vitest-environment node */
import { afterEach, expect, it, vi } from "vitest";
import { captureBusinessEvent } from "@/lib/monitoring/capture";
import { recordCollectionCheck } from "@/lib/monitoring/database-health-streak";
import { databaseWarnings, runDatabaseHealthCheck } from "@/lib/monitoring/database-health";

import { acknowledgeOom, recordMemory } from "@/lib/monitoring/database-memory";
import { exceptionSeverity } from "@/lib/monitoring/severity";

vi.mock("@/lib/monitoring/database-memory", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/monitoring/database-memory")>(), recordMemory: vi.fn(), acknowledgeOom: vi.fn(),
}));
vi.mock("@/lib/monitoring/capture", () => ({ captureBusinessEvent: vi.fn() }));
vi.mock("@/lib/monitoring/database-health-streak", () => ({ recordCollectionCheck: vi.fn() }));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const sample = [
  'supavisor_connections_active{mode="transaction"} 150', 'supavisor_connections_active{mode="session"} 9',
  "node_boot_time_seconds 1", "node_vmstat_pswpin 0", "node_vmstat_pswpout 0",
  "node_pressure_memory_stalled_seconds_total 0", "node_vmstat_oom_kill 0",
  "pg_up 1", "node_memory_Committed_AS_bytes 89", "node_memory_CommitLimit_bytes 100",
  "node_memory_MemAvailable_bytes 16", "node_memory_MemTotal_bytes 100",
  'connection_stats_connection_count{username="one"} 20',
  'connection_stats_connection_count{username="two"} 19', "max_connections_connection_count 50",
].join("\n");

it("accepts a healthy sample and detects each pressure threshold independently", () => {
  expect(databaseWarnings(sample)).toEqual([]);
  const breached = sample.replace("bytes 89", "bytes 90").replace("bytes 16", "bytes 15").replace("} 19", "} 20");
  expect(databaseWarnings(breached).map(warning => [warning.percent, warning.severity])).toEqual([[15, "HIGH"], [80, "HIGH"]]);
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

it("retains commitment information without creating an incident and preserves urgent alerts on storage failure", async () => {
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://snlqivvogfqesxpbjiei.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test");
  const healthy = sample.replace("bytes 89", "bytes 131").replace("bytes 16", "bytes 48");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(healthy))
    .mockResolvedValueOnce(new Response(healthy.replace("bytes 48", "bytes 15"))));
  vi.mocked(recordMemory).mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("unavailable"));
  vi.mocked(recordCollectionCheck).mockResolvedValue(null);
  expect(await runDatabaseHealthCheck(new Date())).toMatchObject({ status: "healthy", memory: { commitment: 131, ram: 48 } });
  expect(captureBusinessEvent).not.toHaveBeenCalled();
  expect(await runDatabaseHealthCheck(new Date())).toMatchObject({ status: "degraded" });
  expect(captureBusinessEvent).toHaveBeenCalledWith(expect.objectContaining({ severity: "HIGH", tags: { measuredPercent: 15 } }));
  expect(recordCollectionCheck).toHaveBeenLastCalledWith(expect.any(Date), true);
  vi.stubEnv("VERCEL_ENV", "preview");
  expect(await runDatabaseHealthCheck(new Date())).toEqual({ status: "skipped" });
  expect(recordMemory).toHaveBeenCalledTimes(2);
});

it("only removes a pending kill once capture succeeds and retries with the original key", async () => {
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://snlqivvogfqesxpbjiei.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test");
  vi.stubGlobal("fetch", vi.fn(async () => new Response(sample)));
  vi.mocked(recordMemory).mockResolvedValue([{ severity: "CRITICAL", title: "OOM", message: "OOM", oomId: "oom:1:3" }]);
  vi.mocked(captureBusinessEvent).mockResolvedValueOnce(null).mockResolvedValueOnce({
    eventId: "event", issueId: "issue", fingerprint: "test", createdIssue: true,
  });
  await runDatabaseHealthCheck(new Date(0));
  expect(acknowledgeOom).not.toHaveBeenCalled();
  await runDatabaseHealthCheck(new Date(3600000));
  expect(acknowledgeOom).toHaveBeenCalledWith("oom:1:3");
  expect(vi.mocked(captureBusinessEvent).mock.calls.map(([event]) => event.dedupeKey))
    .toEqual(["database-health:oom:1:3", "database-health:oom:1:3"]);
});

it("reports ambiguous host metrics as incomplete rather than summing them", () => {
  expect(databaseWarnings(sample + "\nnode_memory_MemAvailable_bytes 10")[0].gapReason).toContain("MemAvailable");
});

const withoutPooler = sample.split("\n").slice(2).join("\n");

function metricsRequests(first: string, retry?: string) {
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://snlqivvogfqesxpbjiei.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test");
  vi.mocked(recordMemory).mockResolvedValue([]);
  vi.mocked(recordCollectionCheck).mockResolvedValue(null);
  const request = vi.fn().mockResolvedValueOnce(new Response(first));
  if (retry === undefined) request.mockRejectedValueOnce(new Error("offline"));
  else request.mockResolvedValueOnce(new Response(retry));
  vi.stubGlobal("fetch", request);
  return request;
}

it("recovers only a missing pooler reading within the original request budget", async () => {
  const request = metricsRequests(withoutPooler.replace("bytes 16", "bytes 14"), sample.replace("} 9", "} 10"));
  const result = await runDatabaseHealthCheck(new Date(0));
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][1].signal).toBe(request.mock.calls[0][1].signal);
  expect(result.warnings?.map(w => w.percent)).toEqual([14, 80]);
  expect(recordMemory).toHaveBeenCalledTimes(1);
  expect(recordMemory).toHaveBeenCalledWith(expect.objectContaining({ ram: expect.closeTo(14) }));
  expect(recordCollectionCheck).toHaveBeenCalledWith(expect.any(Date), false);
});

it.each([undefined, withoutPooler, "pg_up 0", sample.replace("} 9", "} NaN")])("keeps an unresolved pooler gap on retry %#", async retry => {
  const request = metricsRequests(withoutPooler, retry);
  expect(await runDatabaseHealthCheck(new Date(0))).toMatchObject({ status: "degraded" });
  expect(request).toHaveBeenCalledTimes(2);
  expect(recordCollectionCheck).toHaveBeenCalledWith(expect.any(Date), true);
});

it.each([sample, "pg_up 1", withoutPooler.replace("pg_up 1", "pg_up 0")])("does not retry unrelated or failed database probes %#", async first => {
  const request = metricsRequests(first, sample);
  await runDatabaseHealthCheck(new Date(0));
  expect(request).toHaveBeenCalledTimes(1);
});

it("restores a normal client count without inventing a warning", async () => {
  metricsRequests(withoutPooler, sample);
  expect(await runDatabaseHealthCheck(new Date(0))).toMatchObject({ status: "healthy", warnings: [] });
});

it("keeps a failed second database probe visible", async () => {
  metricsRequests(withoutPooler, sample.replace("pg_up 1", "pg_up 0"));
  await runDatabaseHealthCheck(new Date(0));
  expect(captureBusinessEvent).toHaveBeenCalledWith(expect.objectContaining({ severity: "CRITICAL" }));
  expect(recordCollectionCheck).toHaveBeenCalledWith(expect.any(Date), true);
});
