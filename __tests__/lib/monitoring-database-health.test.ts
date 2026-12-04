/* @vitest-environment node */
import { expect, it } from "vitest";
import { databaseWarnings } from "@/lib/monitoring/database-health";

import { exceptionSeverity } from "@/lib/monitoring/severity";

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
  expect(databaseWarnings(breached).map(warning => warning.percent)).toEqual([90, 15, 80]);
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
