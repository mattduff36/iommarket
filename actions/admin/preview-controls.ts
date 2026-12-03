"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireRole } from "@/lib/auth";
import { isStagingOnlyFeatureEnabled } from "@/lib/deployment/environment";
import { db } from "@/lib/db";
import { invalidateSettingsCache, SETTING_KEYS } from "@/lib/config/site-settings";

const sampleVisibilitySchema = z.object({
  kind: z.enum(["private", "dealer"]),
  visible: z.boolean(),
});

function revalidateMarketplaceSurfaces() {
  revalidatePath("/admin/listings");
  revalidatePath("/admin");
  revalidatePath("/admin/analytics");
  revalidatePath("/admin/users");
  revalidatePath("/admin/dealers");
  revalidatePath("/");
  revalidatePath("/search");
  revalidatePath("/dealers");
  revalidatePath("/categories");
  revalidatePath("/account");
  revalidatePath("/account/favourites");
  revalidatePath("/", "layout");
}

export async function setSampleListingVisibility(input: {
  kind: "private" | "dealer";
  visible: boolean;
}) {
  await requireRole("ADMIN");
  if (!isStagingOnlyFeatureEnabled()) return { error: "Preview controls are unavailable in this environment." };
  const parsed = sampleVisibilitySchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid sample visibility." };
  const key =
    parsed.data.kind === "private"
      ? SETTING_KEYS.SAMPLE_PRIVATE_LISTINGS_VISIBLE
      : SETTING_KEYS.SAMPLE_DEALER_LISTINGS_VISIBLE;
  await db.siteSetting.upsert({
    where: { key },
    update: { value: parsed.data.visible },
    create: { key, value: parsed.data.visible },
  });
  invalidateSettingsCache();
  revalidateMarketplaceSurfaces();
  return { data: { kind: parsed.data.kind, visible: parsed.data.visible } };
}
