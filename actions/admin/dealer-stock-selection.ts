"use server";

import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth";
import { db } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import { getDealerStockSyncAvailability } from "@/lib/deployment/dealer-stock-sync";
import { notifyReceivedDraftListings } from "@/lib/email/draft-listing-notifications";
import { captureException } from "@/lib/monitoring";
import { MAX_STOCK_DRAFT_SELECTION } from "@/lib/dealer-stock-sync/selection";
import { selectionSchema, saveStockSelection } from "@/lib/dealer-stock-sync/save-selection";

export async function reviewDealerStockSelection(input: unknown) {
  const admin = await requireRole("ADMIN");
  const availability = getDealerStockSyncAvailability();
  if (!availability.enabled) return { error: availability.reason ?? "Stock review is unavailable." };
  const limited = await checkRateLimit(`dealer-stock-sync:${admin.id}`, { windowMs: 60_000, maxRequests: 20, policy: "dealer-stock-sync" });
  if (!limited.allowed) return { error: "Too many stock review requests. Try again shortly." };
  const parsed = selectionSchema.safeParse(input);
  if (!parsed.success) return { error: "Choose valid listings from the current review." };
  if (parsed.data.operation === "draft" && parsed.data.actionIndexes.length > MAX_STOCK_DRAFT_SELECTION) {
    return { error: `Send up to ${MAX_STOCK_DRAFT_SELECTION} listings to dealer drafts at a time. Select a smaller batch.` };
  }
  try {
    const save = () => db.$transaction(tx => saveStockSelection(tx, admin.id, parsed.data),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
    const result = await save().catch(async error => {
      // The binding lock serializes writers; Postgres can still reject a serializable
      // transaction that started before the previous admin request committed.
      if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2034" ||
        (error.code === "P2010" && error.meta?.code === "40001"))) return save();
      throw error;
    });
    if (!result.data) return result;
    let warning: string | undefined;
    if (result.data.operation === "draft") {
      try { await notifyReceivedDraftListings(result.data); }
      catch {
        warning = "Drafts were saved, but the notification could not be sent.";
        await captureException({ source: "SERVER", error: new Error("Stock draft notification delivery failed"), action: "stock-draft-notification", tags: { deliveryKey: result.data.deliveryKey } }).catch(() => undefined);
      }
    }
    for (const path of ["/admin/stock-reviews", `/admin/dealers/${result.data.dealerId}/stock-sync`, "/account/listings", "/dealer/dashboard"]) revalidatePath(path);
    return { data: result.data, ...(warning ? { warning } : {}) };
  } catch {
    return { error: "The selected stock review changes could not be saved. Refresh and try again." };
  }
}
