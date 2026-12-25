import { createHash } from "node:crypto";

// The installed Windows launcher requires a c-prefixed ID of 25–33 characters.
export function autoApplyId(scanId: string) {
  return "cauto" + createHash("sha256").update(scanId).digest("hex").slice(0, 28);
}

// A scoped worker rejects IDs outside its original command. Reserve one possible
// APPLY ID per opted-in SCRAPE. No job exists until the successful transaction.
export function automaticScan(payload: unknown) {
  return !!payload && typeof payload === "object" && "trigger" in payload && payload.trigger === "ondemand" &&
    "autoReview" in payload && payload.autoReview === true;
}

export function withAutoScope(ids: string[], scans: {id: string; payload: unknown}[]) {
  const result = new Set(ids);
  for (const scan of scans) {
    if (result.has(scan.id) && automaticScan(scan.payload)) result.add(autoApplyId(scan.id));
  }
  if (result.size > 100) throw new Error("Too many tasks for one worker run.");
  return [...result];
}

export function reservedApply(id: string, ids: string[]) {
  return id.startsWith("cauto") && ids.some(parent => autoApplyId(parent) === id);
}
