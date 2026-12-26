import { vehicleLookupPublicError } from "@/lib/services/vehicle-lookup-public-error";
import { captureWithoutMasking } from "@/lib/forms/public-error";
import { NextRequest, NextResponse } from "next/server";
import { getVehicleCheckResult } from "@/lib/services/vehicle-check-aggregator";
import { isVehicleLookupError } from "@/lib/services/vehicle-check-error";
import { checkRateLimit, makeRateLimitKey } from "@/lib/rate-limit";
import { toRateLimitDenial } from "@/lib/rate-limit-result";
import { vehicleCheckSchema } from "@/lib/validations/vehicle-check";
import { isManxRegistration } from "@/lib/utils/registration";
import { captureBusinessEvent, reportHandledException } from "@/lib/monitoring";
import { isLookupRef } from "@/lib/monitoring/request-diagnostics";
import { normalizeVehicleCheckCatalogue } from "@/lib/vehicle-catalogue/identity";

const MAX_BODY_BYTES = 8_000;

function getRequesterKey(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for");
  const ip = forwarded?.split(",")[0]?.trim() ?? request.headers.get("x-real-ip");
  const userAgent = request.headers.get("user-agent") ?? "unknown";
  return `${ip ?? "unknown"}:${userAgent}`;
}


export async function POST(request: NextRequest) {
  const ref = request.headers.get("x-lookup-ref");
  const operationRef = isLookupRef(ref) ? ref : crypto.randomUUID();
  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Payload too large" }, { status: 413 });
  }

  const rateDenial = toRateLimitDenial(
    await checkRateLimit(
      makeRateLimitKey("vehicle-check", getRequesterKey(request)),
      { windowMs: 60_000, maxRequests: 10, policy: "vehicle-check" },
    ),
    "Rate limit exceeded",
  );
  if (rateDenial) {
    return NextResponse.json(
      { error: rateDenial.message },
      { status: rateDenial.status, headers: { "Retry-After": String(rateDenial.retryAfterSeconds) } },
    );
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = vehicleCheckSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const lookupStarted = Date.now();
  try {
    const lookupResult = await getVehicleCheckResult(parsed.data.registration);
    let result = lookupResult;
    try {
      result = await normalizeVehicleCheckCatalogue(lookupResult);
    } catch (normalizationError) {
      await captureWithoutMasking(() => reportHandledException({
        error: normalizationError,
        action: "vehicleCheckCatalogueNormalization",
        route: "/api/vehicle-check",
        requestPath: "/api/vehicle-check",
        requestMethod: "POST",
        requestId: operationRef,
      }));
    }
    return NextResponse.json({ success: true, result });
  } catch (error) {
    const jsonError = vehicleLookupPublicError(error);
    if (isVehicleLookupError(error) && error.code === "LOOKUP_TIMEOUT") {
      const registry = isManxRegistration(parsed.data.registration) ? "Isle of Man" : "UK";
      await captureWithoutMasking(() => captureBusinessEvent({
        source: "SERVER", severity: "MEDIUM", action: "vehicleCheck",
        route: "/api/vehicle-check", requestMethod: "POST",
        message: `Vehicle check timed out during the ${registry} lookup`,
        extra: { operationFacts: { operationRef, durationMs: Math.min(300_000, Math.max(0, Date.now() - lookupStarted)) } },
      }));
    } else if (jsonError.status >= 500) {
      await captureWithoutMasking(() => reportHandledException({
        error,
        action: "vehicleCheck",
        requestId: operationRef,
        route: "/api/vehicle-check",
        requestPath: "/api/vehicle-check",
        requestMethod: "POST",
      }));
    }
    return NextResponse.json(
      { error: jsonError.message },
      { status: jsonError.status }
    );
  }
}
