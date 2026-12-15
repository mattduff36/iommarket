import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { editGrantEnd } from "@/lib/dealers/billing/edit-grant";
import { grantEndAfterDay, grantLastDay } from "@/lib/dealers/billing/grant-dates";

const previous = new Date("2027-03-15T00:00:00.000Z");
const now = new Date("2026-12-08T10:00:00.000Z");
function fixture() {
  const form = new FormData();
  form.set("expectedEnd", previous.toISOString());
  form.set("lastDay", "2027-02-28");
  const tx = {
    dealerBillingOffer: { findFirst: vi.fn().mockResolvedValue(null) },
    subscription: {
      count: vi.fn().mockResolvedValue(0),
      findMany: vi.fn().mockResolvedValue([{ id: "grant", paymentProvider: "ADMIN", grantEndsAt: previous }]),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    adminAuditLog: { create: vi.fn() },
  };
  return { tx, form, submit: () => editGrantEnd(tx as unknown as Prisma.TransactionClient, "dealer", "admin", form, now) };
}

describe("manual grant dates for dealer invitations", () => {
  it.each([
    ["2027-02-28", "2027-03-01T00:00:00.000Z"],
    ["2027-03-28", "2027-03-28T23:00:00.000Z"],
    ["2027-10-31", "2027-11-01T00:00:00.000Z"],
  ])("includes the whole of %s in Isle of Man time", (day, expected) => {
    expect(grantEndAfterDay(day).toISOString()).toBe(expected);
    expect(grantLastDay(new Date(expected))).toBe(day);
  });

  it("accepts a shorter manual grant, synchronises both end dates and audits the administrator", async () => {
    const { submit, tx } = fixture();
    await submit();
    const end = new Date("2027-03-01T00:00:00Z");
    expect(tx.subscription.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ dealerId: "dealer", id: "grant", paymentProvider: "ADMIN", source: "ADMIN_GRANT", grantEndsAt: previous }),
      data: { currentPeriodEnd: end, grantEndsAt: end },
    });
    expect(tx.adminAuditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      adminId: "admin", entityId: "grant", details: { dealerId: "dealer", previousEndsAt: previous.toISOString(), endsAt: end.toISOString() },
    }) });
  });

  it.each(["INVITED", "ARRANGED", "ACTIVE", "FAILED"])("protects %s billing terms", async status => {
    const { submit, tx } = fixture();
    tx.dealerBillingOffer.findFirst.mockResolvedValue({ status });
    await expect(submit()).rejects.toThrow(/current billing invitation or arrangement|Only extend a dated invitation/);
    expect(tx.subscription.updateMany).not.toHaveBeenCalled();
  });

  it("rejects a stale date, a paid account, an invalid calendar date and a concurrent write", async () => {
    const { submit, form, tx } = fixture();
    form.set("expectedEnd", "old");
    await expect(submit()).rejects.toThrow(/grant changed/);
    form.set("expectedEnd", previous.toISOString());
    tx.subscription.count.mockResolvedValueOnce(1);
    await expect(submit()).rejects.toThrow(/paid subscription/);
    form.set("lastDay", "2027-02-29");
    await expect(submit()).rejects.toThrow(/valid last day/);
    expect(tx.subscription.updateMany).not.toHaveBeenCalled();
    form.set("lastDay", "2027-04-10");
    tx.subscription.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(submit()).rejects.toThrow(/grant changed/);
    expect(tx.adminAuditLog.create).not.toHaveBeenCalled();
  });
});
