import { describe, expect, it } from "vitest";
import {
  ADMIN_OWNED_LISTING_ERROR,
  canUseSellerControls,
  isAdminSellerBlocked,
} from "@/lib/listings/seller-access";

describe("admin seller access", () => {
  it("only offers seller actions to the non-admin owner", () => {
    expect(canUseSellerControls(null, "owner")).toBe(false);
    expect(canUseSellerControls({ id: "admin", role: "ADMIN" }, "owner")).toBe(false);
    expect(canUseSellerControls({ id: "owner", role: "ADMIN" }, "owner")).toBe(false);
    expect(canUseSellerControls({ id: "other", role: "USER" }, "owner")).toBe(false);
    expect(canUseSellerControls({ id: "owner", role: "DEALER" }, "owner")).toBe(true);
  });

  it("blocks every admin from personal selling and leaves other roles unchanged", () => {
    expect(isAdminSellerBlocked("ADMIN")).toBe(true);
    expect(isAdminSellerBlocked("USER")).toBe(false);
    expect(isAdminSellerBlocked("DEALER")).toBe(false);
    expect(isAdminSellerBlocked(null)).toBe(false);
    expect(ADMIN_OWNED_LISTING_ERROR).toMatch(/cannot create or manage/i);
  });
});
