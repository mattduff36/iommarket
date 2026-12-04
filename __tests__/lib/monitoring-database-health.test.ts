/* @vitest-environment node */
import { expect, it } from "vitest";
import { databaseWarnings } from "@/lib/monitoring/database-health";

const sample = [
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
