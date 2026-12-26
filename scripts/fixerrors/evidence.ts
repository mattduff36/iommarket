import { clientDiagnosticsSchema } from "@/lib/monitoring/client-diagnostics";
import { diagnosticTarget, safeRequestDiagnostic } from "@/lib/monitoring/request-diagnostics";
import { safeResourceDiagnostic } from "@/lib/monitoring/resource-diagnostics";
import { safeMediaFacts } from "@/lib/media/request-diagnostics";

/** Export a closed set of diagnostic facts, never arbitrary tags or extra data. */
export function safeEventEvidence(row: Record<string, unknown>): Record<string, string | number | boolean> {
  const evidence: Record<string, string | number | boolean> = {};
  if (row.component === "database-health") {
    const prefix = "missing or invalid: ";
    const gap = row.databaseGap;
    if (typeof gap === "string" && gap.startsWith(prefix)
      && gap.slice(prefix.length).split(", ").includes("supavisor_connections_active")) {
      evidence.databaseGap = "pooler-clients-missing";
    }
    const percent = row.databasePercent;
    if (typeof percent === "number" && Number.isInteger(percent) && percent >= 0 && percent <= 1000) evidence.databasePercent = percent;
  }
  const media = safeMediaFacts(row.media);
  if (media) for (const [key, value] of Object.entries(media)) {
    if (value !== undefined) evidence[`media${key[0].toUpperCase()}${key.slice(1)}`] = value;
  }
  for (const key of ["inboxId", "attemptId"] as const) {
    const pattern = key === "attemptId" ? /^(?:attempt_)?c[a-z0-9]{20,40}$/ : /^c[a-z0-9]{20,40}$/;
    if (typeof row[key] === "string" && row[key].trim() === row[key] && pattern.test(row[key])) evidence[key] = row[key];
  }
  const categories: Record<string, string[]> = {
    rejectStage: ["hmac", "envelope"], envReason: ["json", "event", "client", "time", "data", "ccy", "shape", "other"],
    ccyState: ["missing", "blank", "wrongtype", "unsupported"],
    processingState: ["FAILED", "QUARANTINED"],
    imageProbePhase: ["origin", "homepage", "listing-photo", "redirect", "provider", "image-body"],
    imageProbeReason: ["ok", "invalid-origin", "http-status", "missing-body", "homepage-too-large", "photo-not-found",
      "unsafe-redirect", "invalid-redirect", "redirect-limit", "invalid-content-type", "invalid-image-body",
      "request-failed", "body-read-failed", "timeout"],
    errorCode: ["UNKNOWN_PRODUCT", "INVALID_REFERENCE", "MISSING_REFERENCE", "AMBIGUOUS_DEALER", "AMOUNT_MISMATCH", "CHARGE_COLLISION", "MISSING_DEALER", "WEBHOOK_PROCESS", "STAGING_RELAY_FAILED"],
  };
  for (const [key, allowed] of Object.entries(categories)) if (allowed.includes(String(row[key]))) evidence[key] = String(row[key]);
  for (const key of ["imageAvailable", "rateLimitAvailable"] as const) {
    if (typeof row[key] === "boolean") evidence[key] = row[key];
  }
  const probeStatus = row.imageProbeHttpStatus;
  if (typeof probeStatus === "number" && Number.isInteger(probeStatus) && probeStatus >= 100 && probeStatus <= 599) {
    evidence.imageProbeHttpStatus = probeStatus;
  }
  for (const key of ["attemptNumber", "receiptAgeMs"] as const) {
    const value = Number(row[key]);
    if (row[key] != null && Number.isSafeInteger(value) && value >= 0 && value <= 31_536_000_000) evidence[key] = value;
  }
  const diagnostics = row.diagnostics && typeof row.diagnostics === "object"
    ? row.diagnostics as Record<string, unknown> : {};
  for (const [key, field] of Object.entries(clientDiagnosticsSchema.shape)) {
    const parsed = field.safeParse(diagnostics[key]);
    if (parsed.success && parsed.data !== undefined) evidence[key] = parsed.data;
  }
  const facts = row.operationFacts && typeof row.operationFacts === "object" ? row.operationFacts as Record<string, unknown> : {};
  const stages = ["auth-profile-persist", "invoice-check-open", "invoice-read-entries", "invoice-create-request", "invoice-freeze-lines", "invoice-workflow-event", "invoice-create-outbox", "storage-upload", "profile-save", "storage-cleanup", "map-worker", "map-initialisation", "map-style-or-network"];
  stages.push("maintenance-database", "maintenance-unmute", "maintenance-media", "maintenance-outbox",
    "maintenance-digest", "maintenance-canary", "maintenance-health", "maintenance-retention");
  if (stages.includes(String(facts.stage ?? row.stage))) evidence.stage = String(facts.stage ?? row.stage);
  if (typeof facts.operationRef === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(facts.operationRef)) {
    evidence.operationRef = facts.operationRef;
  }
  if (typeof facts.databaseCode === "string" && /^P\d{4}$/.test(facts.databaseCode)) evidence.databaseCode = facts.databaseCode;
  if (typeof facts.durationMs === "number" && Number.isFinite(facts.durationMs) && facts.durationMs >= 0) evidence.durationMs = Math.min(facts.durationMs, 300_000);
  for (const key of ["sameIdentityFound", "retryAttempted"] as const) if (typeof facts[key] === "boolean") evidence[key] = facts[key];
  if (row.missingBucket === "true" || row.missingBucket === "false") evidence.missingBucket = row.missingBucket === "true";
  for (const key of ["requestId", "displayedSupportReference"] as const) {
    const value = row[key];
    if (typeof value === "string" && /^[A-Za-z0-9:_-]{8,160}$/.test(value)) evidence[key] = value;
  }
  for (const key of ["serverRelease", "clientRelease"] as const) if (typeof row[key] === "string" && /^[a-f0-9]{40}$/i.test(row[key])) evidence[key] = row[key];
  if (typeof row.ingestRelease === "string" && /^[a-f0-9]{40}$/i.test(row.ingestRelease)) evidence.ingestRelease = row.ingestRelease;
  if (row.clientStackProvided === "true" || row.clientStackProvided === "false") evidence.clientStackProvided = row.clientStackProvided === "true";
  const resource = safeResourceDiagnostic(row.resource);
  if (resource) {
    for (const [key, value] of Object.entries(resource)) {
      if (value !== undefined) evidence[`resource${key[0].toUpperCase()}${key.slice(1)}`] = value;
    }
  }
  const triggeringRequest = safeRequestDiagnostic(row.triggeringRequest);
  if (triggeringRequest) {
    for (const [key, value] of Object.entries(triggeringRequest)) {
      if (value !== null && value !== undefined) evidence[`triggeringRequest${key[0].toUpperCase()}${key.slice(1)}`] = value;
    }
  }
  if (typeof row.filename === "string") evidence.scriptLocation = diagnosticTarget(row.filename, "https://itrader.im") ?? "unavailable";
  for (const key of ["line", "col"] as const) {
    const value = Number(row[key]);
    if (row[key] != null && Number.isInteger(value) && value >= 0 && value <= 10_000_000) evidence[key] = value;
  }
  const agent = typeof row.userAgent === "string" ? row.userAgent.slice(0, 500) : "";
  evidence.browserFamily = /Edg\//.test(agent) ? "Edge" : /Firefox\//.test(agent) ? "Firefox"
    : /Chrome\/|CriOS\//.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : "unknown";
  return evidence;
}
