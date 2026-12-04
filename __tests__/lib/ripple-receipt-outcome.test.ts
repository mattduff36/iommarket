import { beforeEach, describe, expect, it, vi } from "vitest";
const { findMany } = vi.hoisted(() => ({ findMany: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { paymentWebhookInbox: { findMany } } }));

import { currentRippleReceiptOutcomes } from "@/lib/payments/ripple-receipt-outcome";

const receipt = "c" + "a".repeat(24);
const missing = "c" + "b".repeat(24);
const failed = "c" + "d".repeat(24);
const event = { id: "one", source: "WEBHOOK", action: "processRippleInboxRecord", tags: { inboxId: receipt } };

describe("current Ripple receipt outcome on a monitoring event", () => {
  beforeEach(() => findMany.mockReset());

  it("skips arbitrary client tags, other actions, and malformed receipt IDs", async () => {
    const result = await currentRippleReceiptOutcomes([
      { ...event, source: "CLIENT" }, { ...event, action: null }, { ...event, tags: { inboxId: "bad-id" } },
    ]);
    expect(result.size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });

  it("shows current outcomes beside each earlier attempt and distinguishes missing receipts", async () => {
    findMany.mockResolvedValue([
      { id: receipt, status: "PROCESSED", attemptCount: 3, lastErrorCode: null },
      { id: failed, status: "FAILED", attemptCount: 20, lastErrorCode: "MISSING_REFERENCE" },
    ]);
    const outcomes = await currentRippleReceiptOutcomes([
      event, { ...event, id: "two" }, { ...event, id: "three", tags: { inboxId: missing } },
      { ...event, id: "four", tags: { inboxId: failed } },
    ]);
    expect(findMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: { in: [receipt, missing, failed] } },
      select: { id: true, status: true, attemptCount: true, lastErrorCode: true },
    });
    expect([...outcomes.values()]).toEqual([
      "PROCESSED · 3 attempts", "PROCESSED · 3 attempts", "Receipt unavailable", "FAILED · 20 attempts · MISSING_REFERENCE",
    ]);
  });
});
