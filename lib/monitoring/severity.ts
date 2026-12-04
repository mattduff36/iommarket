import type { MonitoringSeverity, MonitoringSource } from "./types";

const RANK: Record<MonitoringSeverity, number> = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  CRITICAL: 4,
};

export function severityRank(value: MonitoringSeverity): number {
  return RANK[value];
}

export function maxSeverity(
  a: MonitoringSeverity,
  b: MonitoringSeverity
): MonitoringSeverity {
  return RANK[a] >= RANK[b] ? a : b;
}

export function severitiesBelow(minimum: MonitoringSeverity): MonitoringSeverity[] {
  return (Object.keys(RANK) as MonitoringSeverity[]).filter(
    (severity) => RANK[severity] < RANK[minimum],
  );
}

export function defaultSeverityForSource(
  source: MonitoringSource
): MonitoringSeverity {
  switch (source) {
    case "WEBHOOK":
      return "HIGH";
    case "BUSINESS":
      return "MEDIUM";
    case "CLIENT":
      return "MEDIUM";
    case "SERVER":
    default:
      return "HIGH";
  }
}

export function coerceSeverity(
  severity: MonitoringSeverity | undefined,
  source: MonitoringSource
): MonitoringSeverity {
  return severity ?? defaultSeverityForSource(source);
}

export function capClientIngestSeverity(
  severity: MonitoringSeverity | undefined,
): MonitoringSeverity | undefined {
  if (!severity) return undefined;
  return RANK[severity] > RANK.MEDIUM ? "MEDIUM" : severity;
}

/** Supavisor exposes capacity refusals through pg and wrapped Prisma errors. */
export function exceptionSeverity(source: MonitoringSource, message: string, severity?: MonitoringSeverity): MonitoringSeverity {
  if (source !== "CLIENT" && /\bEMAXCONN\b/i.test(message) && /max client connections reached/i.test(message)) {
    return "CRITICAL";
  }
  return coerceSeverity(severity, source);
}
