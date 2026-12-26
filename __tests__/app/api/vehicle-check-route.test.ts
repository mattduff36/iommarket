/* @vitest-environment node */

import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const getVehicleCheckResult = vi.fn();
const normalizeVehicleCheckCatalogue = vi.fn();
const reportHandledException = vi.fn();
const captureBusinessEvent = vi.fn();

vi.mock("@/lib/services/vehicle-check-aggregator", () => ({
  getVehicleCheckResult,
}));
vi.mock("@/lib/vehicle-catalogue/identity", () => ({
  normalizeVehicleCheckCatalogue,
}));
vi.mock("@/lib/monitoring", () => ({
  reportHandledException, captureBusinessEvent,
}));

describe("POST /api/vehicle-check", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    normalizeVehicleCheckCatalogue.mockImplementation(async (result) => result);
    reportHandledException.mockResolvedValue(undefined);
  });

  function buildRequest(
    body: string,
    headers: Record<string, string> = {}
  ): NextRequest {
    return new NextRequest("http://localhost:4000/api/vehicle-check", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-real-ip": headers["x-real-ip"] ?? "127.0.0.1",
        "user-agent": headers["user-agent"] ?? crypto.randomUUID(),
        ...headers,
      },
    });
  }

  it("returns validation errors for unsupported registrations", async () => {
    const { POST } = await import("@/app/api/vehicle-check/route");
    const response = await POST(
      buildRequest(JSON.stringify({ registration: "bad input" }))
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: {
        registration: ["Enter a valid UK or Isle of Man registration"],
      },
    });
  });

  it("never requires a browser acknowledgement at the API boundary MD-VEH-002", async () => {
    getVehicleCheckResult.mockResolvedValue({
      normalizedRegistration: "AB12CDE",
      displayRegistration: "AB12 CDE",
      isManx: false,
      lookupTargetRegistration: "AB12CDE",
      vehicle: null,
      motHistory: null,
      mileage: null,
      auctionHistory: null,
      warnings: [],
      sourceNotes: [],
      checkedAt: new Date().toISOString(),
    });

    const { POST } = await import("@/app/api/vehicle-check/route");
    const response = await POST(
      buildRequest(JSON.stringify({ registration: "AB12 CDE" }))
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      result: {
        normalizedRegistration: "AB12CDE",
        displayRegistration: "AB12 CDE",
      },
    });
    expect(getVehicleCheckResult).toHaveBeenCalledWith("AB12CDE");
  });

  it.each([["AB12 CDE", "UK"], ["MAN 123A", "Isle of Man"]])("records the lookup path on timeout for %s while keeping the registration private", async (registration, registry) => {
    const { VehicleLookupError } = await import("@/lib/services/vehicle-check-error");
    const { POST } = await import("@/app/api/vehicle-check/route");
    getVehicleCheckResult.mockRejectedValue(new VehicleLookupError("private provider detail", { code: "LOOKUP_TIMEOUT", status: 504 }));
    captureBusinessEvent.mockRejectedValueOnce(new Error("monitoring offline"));
    const operationRef = crypto.randomUUID();
    const response = await POST(buildRequest(JSON.stringify({ registration }), { "x-lookup-ref": operationRef }));
    expect(response.status).toBe(504);
    expect(captureBusinessEvent).toHaveBeenCalledWith({
      source: "SERVER", severity: "MEDIUM", action: "vehicleCheck", route: "/api/vehicle-check",
      requestMethod: "POST", message: `Vehicle check timed out during the ${registry} lookup`,
      extra: { operationFacts: { durationMs: expect.any(Number), operationRef } },
    });
  });
  it("maps service errors to JSON responses", async () => {
    getVehicleCheckResult.mockRejectedValue(new Error("lookup exploded"));

    const { POST } = await import("@/app/api/vehicle-check/route");
    const response = await POST(
      buildRequest(JSON.stringify({ registration: "AB12 CDE" }))
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: "Vehicle lookup is temporarily unavailable. Try again shortly or enter the details manually.",
    });
  });

  it("returns raw lookup data and reports catalogue database failures", async () => {
    const rawResult = {
      normalizedRegistration: "AB12CDE",
      displayRegistration: "AB12 CDE",
      isManx: false,
      lookupTargetRegistration: "AB12CDE",
      vehicle: { make: "RAW MAKE", model: "RAW MODEL" },
      motHistory: null,
      mileage: null,
      auctionHistory: null,
      warnings: [],
      sourceNotes: [],
      checkedAt: new Date().toISOString(),
    };
    getVehicleCheckResult.mockResolvedValue(rawResult);
    normalizeVehicleCheckCatalogue.mockRejectedValue(
      new Error("Prisma connection details must not leak"),
    );

    const { POST } = await import("@/app/api/vehicle-check/route");
    const response = await POST(
      buildRequest(JSON.stringify({ registration: "AB12 CDE" })),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      result: rawResult,
    });
    expect(reportHandledException).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "vehicleCheckCatalogueNormalization",
        requestMethod: "POST",
      }),
    );
  });

  it("rejects invalid JSON", async () => {
    const { POST } = await import("@/app/api/vehicle-check/route");
    const response = await POST(buildRequest("{", { "user-agent": "invalid-json" }));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Invalid JSON",
    });
  });
});
