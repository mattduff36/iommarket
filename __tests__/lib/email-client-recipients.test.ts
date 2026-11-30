import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFromEmail, sendResendEmail } from "@/lib/email/client";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("sendResendEmail recipients", () => {
  beforeEach(() => {
    process.env.RESEND_API_KEY = "re_test";
    process.env.RESEND_FROM_EMAIL = "iTrader <notify@itrader.im>";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ id: "email_1" })),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("drops example.com recipients before calling Resend", async () => {
    await sendResendEmail({
      to: ["seed@example.com", "buyer@itrader.im"],
      subject: "Listing enquiry",
      text: "Hello",
    });

    const fetchMock = vi.mocked(fetch);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.to).toEqual(["buyer@itrader.im"]);
  });

  it("defaults to the verified iTrader sender when no sender env is set", () => {
    delete process.env.RESEND_FROM_EMAIL;

    expect(getFromEmail()).toBe("iTrader <no-reply@itrader.im>");
  });

  it("does not call Resend when every recipient is example.com", async () => {
    await sendResendEmail({
      to: "preview@example.com",
      subject: "Seed",
      text: "Hello",
    });

    expect(fetch).not.toHaveBeenCalled();
  });

  it("still throws when a real recipient is rejected", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse(
        {
          message: "Recipient address was rejected.",
          name: "validation_error",
          statusCode: 403,
        },
        403,
      ),
    );

    await expect(
      sendResendEmail({
        to: "ops@itrader.im",
        subject: "Alert",
        text: "Hello",
      }),
    ).rejects.toThrow("Recipient address was rejected.");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, "", "   "])("retries a lost response with a safe key when supplied key is %s", async (idempotencyKey) => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("fetch failed"));
    await sendResendEmail({ to: "ops@itrader.im", subject: "Alert", text: "Hello", idempotencyKey });
    const calls = vi.mocked(fetch).mock.calls;
    expect(calls).toHaveLength(2);
    const firstKey = new Headers(calls[0][1]?.headers).get("Idempotency-Key");
    expect(firstKey).toBeTruthy();
    expect(new Headers(calls[1][1]?.headers).get("Idempotency-Key")).toBe(firstKey);
    expect(calls[1][1]?.body).toBe(calls[0][1]?.body);
  });

  it("recovers a temporary burst limit with the same provider delivery key", async () => {
    const response = jsonResponse({ name: "rate_limit_exceeded", message: "Too many requests" }, 429);
    response.headers.set("retry-after", "1");
    vi.mocked(fetch).mockResolvedValueOnce(response);
    await sendResendEmail({ to: "ops@itrader.im", subject: "Listing", text: "Hello" });
    const calls = vi.mocked(fetch).mock.calls;
    expect(calls).toHaveLength(2);
    const key = new Headers(calls[0][1]?.headers).get("Idempotency-Key");
    expect(key).toBeTruthy();
    expect(new Headers(calls[1][1]?.headers).get("Idempotency-Key")).toBe(key);
    expect(calls[1][1]?.body).toEqual(calls[0][1]?.body);
  });

  it.each([
    ["daily_quota_exceeded", "1"], ["monthly_quota_exceeded", "1"],
    ["rate_limit_exceeded", "10"], ["rate_limit_exceeded", "unrecognised"],
  ])("leaves %s with retry-after %s visible without an early retry", async (name, delay) => {
    const response = jsonResponse({ name, message: "Provider limit" }, 429);
    response.headers.set("retry-after", delay);
    vi.mocked(fetch).mockResolvedValueOnce(response);
    await expect(sendResendEmail({ to: "ops@itrader.im", subject: "Alert", text: "Hello" }))
      .rejects.toThrow("Provider limit");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("preserves caller keys and reports persistent transport failure after two attempts", async () => {
    vi.mocked(fetch).mockRejectedValue(new TypeError("fetch failed"));
    await expect(sendResendEmail({ to: "ops@itrader.im", subject: "Alert", text: "Hello", idempotencyKey: "event-1" }))
      .rejects.toThrow("Unable to fetch data");
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const call of vi.mocked(fetch).mock.calls) {
      expect(new Headers(call[1]?.headers).get("Idempotency-Key")).toBe("event-1");
    }
  });
});
