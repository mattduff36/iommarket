import { DEALER_PRO_PHOTO_LIMIT } from "../../lib/listings/photo-limits";
import type { ReviewedActionEvidence } from "../../lib/dealer-stock-sync/types";
import { identityFor, vehicleContentHash } from "./identity";
import { sortedStockSet, stableStockContentSignature, stableStockSourceUrl } from "../../lib/dealer-stock-sync/stock-content-signature";
import { buildTitle, hasSourceTransmissionConflict, resolveCategorySlug } from "./map-listing";
import type { CanonicalVehicle, ReconciledVehicle } from "./types";

/**
 * Server scrape reports only. The installed desktop pipeline must not import this module.
 * Evidence is keyed with the same non-composite identity as inventoryFromReconciled.
 */
export function liveReviewEvidence(input: {
  reconciled: ReconciledVehicle[];
  capturedAt: string;
}): Record<string, ReviewedActionEvidence> {
  const capturedAt = validCapturedAt(input.capturedAt);
  if (!capturedAt) return {};
  const evidence: Record<string, ReviewedActionEvidence> = {};
  for (const item of input.reconciled) {
    const identity = identityFor(item.vehicle);
    if (!identity || identity.kind === "composite" || Object.hasOwn(evidence, identity.key)) continue;
    evidence[identity.key] = evidenceFor(item.vehicle, capturedAt);
  }
  return evidence;
}

function evidenceFor(vehicle: CanonicalVehicle, capturedAt: string): ReviewedActionEvidence {
  const displayTitle = buildTitle(vehicle).trim() || "Vehicle requiring review";
  return {
    condition: vehicle.condition,
    displayTitle,
    fuel: textOrNull(vehicle.fuel),
    transmission: textOrNull(vehicle.transmission),
    flags: vehicle.availability === "sold" ? ["sold-exclude-from-live-import"] :
      hasSourceTransmissionConflict(vehicle) ? ["source-transmission-conflict"] : [],
    pricePence: vehicle.isPoa ? null : integerOrNull(vehicle.pricePence),
    mileage: integerOrNull(vehicle.mileage, true),
    year: integerOrNull(vehicle.year),
    categorySlug: resolveCategorySlug(vehicle),
    sourceUrl: safeHttps(vehicle.detailUrl),
    safePhotoUrls: safePhotoUrls(vehicle.imageUrls),
    availability: vehicle.availability,
    provenance: [...vehicle.provenance.sourceKeys],
    sourceHash: vehicleContentHash(vehicle),
    sourceSignature: { version: 1, digest: vehicleSourceSignature(vehicle) },
    capturedAt,
    coverageWarning: null,
    capacityWarning: null,
  };
}

function vehicleSourceSignature(vehicle: CanonicalVehicle) {
  return stableStockContentSignature({
    sourceVehicleId: vehicle.sourceVehicleId, registration: vehicle.registration, vin: vehicle.vin, stockReference: vehicle.stockReference,
    condition: vehicle.condition ?? null,
    make: vehicle.make, model: vehicle.model, derivative: vehicle.derivative, year: vehicle.year,
    firstRegistrationDate: vehicle.firstRegistrationDate, mileage: vehicle.mileage, pricePence: vehicle.pricePence, isPoa: vehicle.isPoa,
    fuel: vehicle.fuel, transmission: vehicle.transmission, bodyType: vehicle.bodyType, colour: vehicle.colour,
    doors: vehicle.doors, seats: vehicle.seats, engineSize: vehicle.engineSize, enginePower: vehicle.enginePower,
    vehicleType: vehicle.vehicleType, categorySlug: resolveCategorySlug(vehicle), description: vehicle.description, locationName: vehicle.locationName,
    detailUrl: vehicle.detailUrl ? stableStockSourceUrl(vehicle.detailUrl) : null,
    imageUrls: sortedStockSet(vehicle.imageUrls.map(stableStockSourceUrl)), availability: vehicle.availability,
  });
}

function validCapturedAt(value: string) {
  if (!value.trim()) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

function textOrNull(value: string | null) {
  const text = value?.trim();
  return text ? text : null;
}

function integerOrNull(value: number | null, nonnegative = false) {
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  if (nonnegative && value < 0) return null;
  return value;
}

function safeHttps(url: string | null) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
    return url;
  } catch {
    return null;
  }
}

function safePhotoUrls(urls: string[]) {
  const safe: string[] = [];
  for (const url of urls) {
    if (safe.includes(url)) continue;
    const parsed = safeHttps(url);
    if (parsed) safe.push(parsed);
  }
  return safe.slice(0, DEALER_PRO_PHOTO_LIMIT);
}
