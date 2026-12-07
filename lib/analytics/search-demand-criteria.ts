import { VEHICLE_MAKES } from "@/lib/constants/vehicle-make-names";
import { MARKETPLACE_REGIONS } from "@/lib/constants/regions";
import { BODY_TYPE_OPTIONS, COLOUR_OPTIONS, DRIVE_TYPE_OPTIONS, TRANSMISSION_OPTIONS } from "@/lib/constants/search-filters";
import { FUEL_TYPE_FILTER_OPTIONS } from "@/lib/constants/fuel-types";
import { knownVehicleCategorySlug, scopeCategorySearchRecord } from "@/lib/search/category-filters";
import type { SearchParams } from "@/lib/search/search-url";

const descriptions = [...BODY_TYPE_OPTIONS, ...COLOUR_OPTIONS, ...TRANSMISSION_OPTIONS,
  ...FUEL_TYPE_FILTER_OPTIONS.map(f => f.label), "Hybrid", "Car", "Van", "Motorbike", "Motorhome", "Campervan", "4x4"]
  .sort((a,b) => b.length - a.length);

function vocabulary(models: readonly (readonly [string,string])[]) {
  const makes = new Set<string>(VEHICLE_MAKES);
  const modelNames = new Set<string>();
  const terms = new Map<string,string>();
  for (const [make,model] of models) {
    if (![make,model].every(v => /^[\p{L}\d][\p{L}\d .&+/-]{0,49}$/u.test(v))) continue;
    makes.add(make);
    modelNames.add(model);
    terms.set((make + " " + model).toLowerCase(), make + " " + model);
  }
  for (const name of [...makes,...modelNames,...descriptions]) terms.set(name.toLowerCase(),name);
  return { terms, makes: [...makes], models: [...modelNames] };
}

// Accept a complete catalogue phrase with optional vehicle descriptors at either end.
function safeSearchTerm(raw: string | undefined, terms: Map<string,string>): string | undefined {
  if (!raw?.trim()) return undefined;
  let rest = raw.trim().replace(/\s+/g," ").toLowerCase();
  const prefix: string[] = [], suffix: string[] = [];
  for (let i = 0; i < 5; i++) {
    const known = terms.get(rest);
    if (known) return [...prefix,known,...suffix].join(" ");
    const start = descriptions.find(d => rest.startsWith(d.toLowerCase() + " "));
    if (start) { prefix.push(start); rest = rest.slice(start.length + 1); continue; }
    const end = descriptions.find(d => rest.endsWith(" " + d.toLowerCase()));
    if (!end) break;
    suffix.unshift(end); rest = rest.slice(0,-end.length - 1);
  }
  return "Other search text";
}

const selections: Partial<Record<keyof SearchParams, readonly string[]>> = {
  category: ["car", "van", "motorbike", "motorhome"], region: MARKETPLACE_REGIONS.map(r => r.slug),
  condition: ["NEW", "USED"], location: ["Isle of Man", "UK"],
  colour: COLOUR_OPTIONS, doors: ["2","3","4","5"], seats: ["2","4","5","6","7","8","9"],
  fuelType: FUEL_TYPE_FILTER_OPTIONS.map(f => f.value), transmission: TRANSMISSION_OPTIONS,
  driveType: DRIVE_TYPE_OPTIONS, sellerType: ["dealer","private"], featured: ["true"], includeSold: ["true"],
};

export function searchDemandCriteria(params: SearchParams, catalogue: readonly (readonly [string,string])[]) {
  const criteria: Record<string,string> = {};
  const { makes, models, terms } = vocabulary(catalogue);
  const term = safeSearchTerm(params.q, terms);
  if (term) criteria.term = term;
  for (const [key, options] of Object.entries({ ...selections, make: makes, model: models })) {
    const value = params[key as keyof SearchParams];
    if (!value) continue;
    const match = options.find(o => o.toLowerCase() === value.toLowerCase());
    if (match) criteria[key] = match;
    else if (key === "model" || key === "make") criteria[key] = "Other " + key;
  }
  const scoped = scopeCategorySearchRecord(params, knownVehicleCategorySlug(params.category));
  for (const key of ["bodyType", "wheelbase", "roofHeight", "sleepingLayout", "mainLayout"] as const) {
    if (scoped[key]) criteria[key] = scoped[key];
  }
  for (const [key, value] of Object.entries(scoped)) {
    if (!value || !/^(min|max)(Price|Mileage|Year|EngineSize|EnginePower|BatteryRange|ChargingTime|Acceleration|FuelConsumption|Co2|Tax|InsuranceGroup|BootSpace|Payload|LoadLength|Gvw|Berths|BeltedSeats|OverallLength|Mtplm)$/.test(key)) continue;
    if (/^\d{1,6}(\.\d{1,2})?$/.test(value) && Number(value) <= 250000) criteria[key] = String(Number(value));
  }
  return criteria;
}
