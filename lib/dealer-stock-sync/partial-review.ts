import { z } from "zod";
import type { InventoryVehicle, PlanAction } from "./types";

const price = z.number().int().positive().safe();
const observation = z.object({
  title: z.string().min(1).max(200),
  previous: price.nullable(),
  current: price,
}).strict();

export const partialReview = z.object({
  code: z.enum(["marker", "card", "duplicate", "link", "overlap", "total", "changed", "fetch", "normalize", "truncated", "legacy", "unknown"]),
  page: z.number().int().min(1).max(20),
  attempts: z.number().int().min(1).max(4).optional(),
  vehicleId: z.string().regex(/^[0-9]{1,20}$/).optional(),
  rows: z.array(observation).max(2000),
}).strict();

export type PartialReview = z.infer<typeof partialReview>;

// Only scalar observations cross into a failed report. Never retain plan actions or identity patches.
export function partialRows(actions: PlanAction[], inventory: InventoryVehicle[]) {
  const seen = new Map(inventory.map(row => [row.sourceIdentityKey, row]));
  const rows: PartialReview["rows"] = [];
  for (const action of actions) {
    if (action.kind !== "create" && action.kind !== "update") continue;
    const vehicle = seen.get(action.sourceIdentityKey);
    if (!vehicle?.importable || vehicle.isPoa || vehicle.availability !== "available") continue;
    const change = action.kind === "update" ? action.changes.find(c => c.field === "price") : null;
    if (action.kind === "update" && (change?.before == null || change.after !== vehicle.pricePence ||
      change.before === change.after)) continue;
    const parsed = observation.safeParse({
      title: vehicle.title?.trim().slice(0, 200),
      previous: change?.before ?? null,
      current: vehicle.pricePence,
    });
    if (parsed.success) rows.push(parsed.data);
  }
  return rows;
}
