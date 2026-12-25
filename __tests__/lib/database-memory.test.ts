import { describe, expect, it, vi } from "vitest";
import { memoryAlerts, recordMemory, type MemorySample } from "@/lib/monitoring/database-memory";

const { evaluate } = vi.hoisted(() => ({ evaluate: vi.fn() }));
vi.mock("@upstash/redis", () => ({ Redis: { fromEnv: () => ({ eval: evaluate }) } }));

function sample(slot: number, ram = 24): MemorySample {
  return { slot, ram, commitment: 131, swapIn: 0, swapOut: 0, stalled: 0, oom: 2, boot: 1 };
}
const windowSamples = [0, 1, 2, 3].map(slot => sample(slot));

describe("database memory pressure", () => {
  it("requires four consecutive low readings, ignores commitment alone and avoids duplicate RAM alerts", () => {
    expect(memoryAlerts(windowSamples)).toMatchObject([{ severity: "MEDIUM" }]);
    for (const last of [sample(3, 25), sample(3, 15), sample(4), sample(2), { ...sample(3), ram: null }]) {
      expect(memoryAlerts([...windowSamples.slice(0, 3), last])).toEqual([]);
    }
    expect(memoryAlerts(windowSamples.slice(1))).toEqual([]);
    expect(memoryAlerts(windowSamples.map(x => ({ ...x, ram: 50 })))).toEqual([]);
  });

  it("uses interval deltas and rejects single spikes and resets", () => {
    const busy = windowSamples.map(x => ({ ...x, ram: 50, swapOut: x.slot * 256, stalled: x.slot * 3 }));
    expect(memoryAlerts(busy).map(x => x.severity)).toEqual(["MEDIUM", "HIGH"]);
    expect(memoryAlerts(busy.map(x => x.slot >= 2 ? { ...x, boot: 2, oom: 0 } : x))).toEqual([]);
    expect(memoryAlerts(busy.map(x => x.slot === 2 ? { ...x, swapOut: 0, stalled: 0 } : x))).toEqual([]);
    expect(memoryAlerts(busy.map(x => x.slot === 2 ? { ...x, swapOut: null, stalled: null } : x))).toEqual([]);
  });

  it("keeps pending OOM increases distinct from the sample baseline", async () => {
    evaluate.mockResolvedValueOnce(["v1|" + JSON.stringify(sample(3)), "oom:1:3", "oom:1:4"]);
    expect(await recordMemory(sample(3))).toMatchObject([
      { severity: "CRITICAL", oomId: "oom:1:3" }, { severity: "CRITICAL", oomId: "oom:1:4" },
    ]);
  });

  it("handles retry, stale and corrupt cache responses", async () => {
    evaluate.mockResolvedValueOnce(windowSamples.map(x => "v1|" + JSON.stringify(x)));
    expect(await recordMemory(sample(3))).toMatchObject([{ severity: "MEDIUM" }]);
    evaluate.mockResolvedValueOnce([]);
    expect(await recordMemory(sample(2))).toEqual([]);
    evaluate.mockResolvedValueOnce(["invalid"]);
    await expect(recordMemory(sample(4))).rejects.toThrow();
  });
});
