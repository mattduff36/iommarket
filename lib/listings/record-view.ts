import { db } from "@/lib/db";

interface VisitInput {
  listingId: string;
  viewerId?: string;
  viewerHash: string;
  viewerHashVersion: number;
  contactSellerKind?: "Dealer" | "Private";
  phoneOffered?: boolean;
  contactDealerId?: string;
}

/** Avoids a write transaction on repeat visits. The second lookup under lock
 * prevents simultaneous first loads from each creating a visit. */
export async function recordListingView(input: VisitInput) {
  const where = {
    listingId: input.listingId, viewerHash: input.viewerHash,
    createdAt: { gt: new Date(Date.now() - 86_400_000) },
  };
  const select = { id: true, contactSellerKind: true, phoneOffered: true };
  const recent = await db.listingView.findFirst({ where, select });
  async function reuse(visit: { id: string; contactSellerKind: string | null; phoneOffered: boolean }) {
    if (visit.contactSellerKind && input.contactSellerKind && input.phoneOffered && !visit.phoneOffered) {
      await db.listingView.updateMany({ where: { id: visit.id, phoneOffered: false }, data: { phoneOffered: true } });
    }
    return visit;
  }
  if (recent) return reuse(recent);
  const visit = await db.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.viewerHash}))`;
    const concurrent = await tx.listingView.findFirst({ where, select });
    if (concurrent) return concurrent;
    // Stock reviews rely on updatedAt to identify seller edits.
    const changed = await tx.$executeRaw`
      UPDATE "Listing" SET "viewCount" = "viewCount" + 1 WHERE "id" = ${input.listingId}
    `;
    if (changed !== 1) throw new Error("Listing unavailable while recording a view.");
    return tx.listingView.create({ data: input, select });
  });
  return reuse(visit);
}
