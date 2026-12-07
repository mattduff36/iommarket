import { unstable_cache } from "next/cache";
import { db } from "@/lib/db";

// Fetch only admin-maintained catalogue entries. Search text and seller-entered listing attributes never enter this cache.
export const searchDemandModels = unstable_cache(async () => {
  const rows = await db.vehicleModel.findMany({
    where: { active: true, make: { active: true } },
    select: { name: true, make: { select: { name: true } } },
    orderBy: { id: "asc" }, take: 20000,
  });
  return rows.map(r => [r.make.name, r.name] as const);
}, ["search-demand-catalogue-v1"], { tags: ["vehicle-catalogue"], revalidate: 3600 });
