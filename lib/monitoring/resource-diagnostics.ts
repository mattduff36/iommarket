import { diagnosticTarget } from "./request-diagnostics";
import { COOKIE_CONSENT_STORAGE_KEY, isAnalyticsAllowed, isMarketingAllowed, parseCookieConsent } from "@/lib/consent/cookie-consent";
import { isListingPhotoDeliveryWidth } from "@/lib/images/delivery-widths";
import { MEDIA_DENIAL_SOURCES, MEDIA_RATE_LIMIT_TIMING, type MediaDenialSource } from "@/lib/media/denial-sources";

const ELEMENT_KINDS = ["img", "script", "link", "video", "audio", "source", "other", "window"] as const;
const LINK_RELS = ["stylesheet", "preload", "modulepreload", "prefetch", "icon", "manifest"] as const;
const LINK_AS = ["audio", "document", "embed", "fetch", "font", "image", "object", "script", "style", "track", "video", "worker"] as const;
const MANAGED_SCRIPTS = [
  { id: "itrader-google-analytics", url: "https://www.googletagmanager.com/gtag/js", owner: "site-analytics" },
  { id: "itrader-ga4", url: "https://www.googletagmanager.com/gtag/js", owner: "marketing-google" },
  { id: "itrader-meta-pixel", url: "https://connect.facebook.net/en_US/fbevents.js", owner: "marketing-meta" },
] as const;
const MAX_TIMING_AGE_MS = 1_000;
const MAX_DURATION_MS = 300_000;
const MAX_RESOURCE_BYTES = 1_073_741_824;
const MAX_TRACKED_RESOURCES = 100;
const PHOTO_SOURCES = ["listing", "revision", "upload"] as const;
const PHOTO_FRAMES = ["card", "gallery", "thumb", "admin", "preview", "social"] as const;
const PHOTO_MODES = ["fill", "fit", "blur", "social"] as const;

export interface ResourceDiagnostic {
  elementKind: typeof ELEMENT_KINDS[number];
  target?: string;
  linkRel?: typeof LINK_RELS[number];
  linkAs?: typeof LINK_AS[number];
  scriptOwner?: typeof MANAGED_SCRIPTS[number]["owner"];
  scriptConsent?: "allowed" | "denied" | "unavailable";
  mediaErrorCode?: number;
  responseStatus?: number;
  mediaDenialSource?: MediaDenialSource;
  decorativePhoto?: true;
  photoSource?: typeof PHOTO_SOURCES[number];
  photoFrame?: typeof PHOTO_FRAMES[number];
  photoMode?: typeof PHOTO_MODES[number];
  photoWidth?: number;
  photoObservation?: import("./failure-observation").PhotoObservation;
  denialTrace?: string;
  durationMs?: number;
  transferSize?: number;
  decodedBodySize?: number;
}

interface ResourceBrowser {
  location: { origin: string };
  performance?: { now: () => number; getEntriesByName: (name: string, type?: string) => unknown };
}

function read(value: unknown, key: string): unknown {
  try { return value && (typeof value === "object" || typeof value === "function") ? Reflect.get(value, key) : undefined; }
  catch { return undefined; } // Browser getters may be unavailable; diagnostics must not throw.
}

function boundedNumber(value: unknown, max: number, integer = false): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max
    && (!integer || Number.isSafeInteger(value));
}

function resourceKind(target: unknown, browser: ResourceBrowser): ResourceDiagnostic["elementKind"] {
  if (target === browser || target && read(target, "window") === target) return "window";
  const tag = read(target, "tagName");
  return ELEMENT_KINDS.find(kind => kind !== "window" && typeof tag === "string" && kind === tag.toLowerCase()) ?? "other";
}

/** Closed wire/storage/export shape. Never accept raw URLs or arbitrary DOM/error properties. */
export function safeResourceDiagnostic(value: unknown): ResourceDiagnostic | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const elementKind = ELEMENT_KINDS.find(kind => kind === read(value, "elementKind"));
  if (!elementKind) return undefined;
  const result: ResourceDiagnostic = { elementKind };
  const target = read(value, "target");
  if (elementKind !== "window" && elementKind !== "other" && typeof target === "string" && target.length <= 180
    && diagnosticTarget(target, "https://itrader.im") === target) result.target = target;
  if (elementKind === "link") {
    const rel = LINK_RELS.find(item => item === read(value, "linkRel"));
    const as = LINK_AS.find(item => item === read(value, "linkAs"));
    if (rel) result.linkRel = rel;
    if (as) result.linkAs = as;
  }
  const code = read(value, "mediaErrorCode");
  if ((elementKind === "audio" || elementKind === "video") && boundedNumber(code, 4, true) && code >= 1) result.mediaErrorCode = code;
  if (!result.target) return result;
  if (elementKind === "script" && result.target === "provider:external") {
    const script = MANAGED_SCRIPTS.find(item => item.owner === read(value, "scriptOwner"));
    if (script) {
      result.scriptOwner = script.owner;
      const consent = read(value, "scriptConsent");
      if (consent === "allowed" || consent === "denied" || consent === "unavailable") result.scriptConsent = consent;
    }
  }
  const status = read(value, "responseStatus");
  // 0 is an opaque/unavailable status, never evidence of an HTTP failure.
  if (status === 0 || boundedNumber(status, 599, true) && status >= 100) result.responseStatus = status;
  if (result.target === "/api/media/listing-photo") {
    if (elementKind === "img") {
      const source = PHOTO_SOURCES.find(item => item === read(value, "photoSource"));
      const frame = PHOTO_FRAMES.find(item => item === read(value, "photoFrame"));
      const mode = PHOTO_MODES.find(item => item === read(value, "photoMode"));
      const width = read(value, "photoWidth");
      if (source) result.photoSource = source;
      if (frame) result.photoFrame = frame;
      if (mode) result.photoMode = mode;
      if (typeof width === "number" && isListingPhotoDeliveryWidth(width)) result.photoWidth = width;
    }
    if (elementKind === "img" && read(value, "decorativePhoto") === true) result.decorativePhoto = true;
    const observation = read(value, "photoObservation");
    if (elementKind === "img" && (observation === "visible-retry-loaded" || observation === "visible-thumbnail-loaded"
      || observation === "no-visible-retry-observed" || observation === "photo-observation-interrupted")) {
      result.photoObservation = observation;
    }
    if (status === 429) {
      const trace = read(value, "denialTrace");
      if (typeof trace === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(trace)) result.denialTrace = trace;
      const source = MEDIA_DENIAL_SOURCES.find(item => item === read(value, "mediaDenialSource"));
      if (source) result.mediaDenialSource = source;
    }
  }
  const duration = read(value, "durationMs");
  if (boundedNumber(duration, MAX_DURATION_MS)) result.durationMs = duration;
  for (const key of ["transferSize", "decodedBodySize"] as const) {
    const size = read(value, key);
    if (boundedNumber(size, MAX_RESOURCE_BYTES, true)) result[key] = size;
  }
  return result;
}

function selectedSource(target: unknown, kind: ResourceDiagnostic["elementKind"], origin: string): string | undefined {
  if (kind === "other" || kind === "window") return undefined;
  const current = read(target, "currentSrc");
  const fallback = read(target, kind === "link" ? "href" : "src");
  const source = typeof current === "string" && current ? current : fallback;
  if (typeof source !== "string" || !source || source.length > 16_000) return undefined;
  try {
    const url = new URL(source, origin);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch { return undefined; }
}

function responsivePreloadTarget(target: unknown, origin: string): string | undefined {
  if (read(target, "rel") !== "preload" || read(target, "as") !== "image") return undefined;
  const srcSet = read(target, "imageSrcset");
  if (typeof srcSet !== "string" || !srcSet || srcSet.length > 16_000) return undefined;
  const candidates = srcSet.split(",");
  const routes = candidates.map(candidate => {
    const url = /^([^\s,]+)\s+[1-9]\d*w$/.exec(candidate.trim())?.[1];
    return url && /^https?:\/\/|^\/(?!\/)/.test(url) ? diagnosticTarget(url, origin) : undefined;
  });
  const route = routes[0];
  // The link exposes a choice of URLs, so only report a route shared by every candidate.
  return route && routes.every(candidateRoute => candidateRoute === route) ? route : undefined;
}

function monotonicNow(performance: unknown): number | undefined {
  const now = read(performance, "now");
  try {
    const value: unknown = typeof now === "function" ? now.call(performance) : undefined;
    return boundedNumber(value, Number.MAX_SAFE_INTEGER) ? value : undefined;
  } catch { return undefined; }
}

function matchingTiming(
  performance: unknown, source: string, kind: ResourceDiagnostic["elementKind"], startedAfter: number, eventAt: number,
): Partial<ResourceDiagnostic> {
  const getEntries = read(performance, "getEntriesByName");
  try {
    const entries: unknown = typeof getEntries === "function" ? getEntries.call(performance, source, "resource") : undefined;
    if (!Array.isArray(entries) || entries.length > 100) return {};
    const matches = entries.filter(entry => {
      const start = read(entry, "startTime"), end = read(entry, "responseEnd"), duration = read(entry, "duration");
      return read(entry, "name") === source && read(entry, "entryType") === "resource"
        && read(entry, "initiatorType") === kind && boundedNumber(start, eventAt) && start > startedAfter
        && boundedNumber(end, eventAt) && end > 0 && end >= start && eventAt - end <= MAX_TIMING_AGE_MS
        && boundedNumber(duration, MAX_DURATION_MS);
    });
    // Multiple plausible requests cannot be correlated safely to one element error.
    if (matches.length !== 1) return {};
    const entry = matches[0];
    const serverTiming = read(entry, "serverTiming");
    const marker = Array.isArray(serverTiming) && serverTiming.length <= 30
      ? serverTiming.find(item => read(item, "name") === MEDIA_RATE_LIMIT_TIMING) : undefined;
    return {
      responseStatus: read(entry, "responseStatus") as number | undefined,
      denialTrace: Array.isArray(serverTiming) && serverTiming.length <= 30
        ? read(serverTiming.find(item => read(item, "name") === "itrader-media-trace"), "description") as string | undefined
        : undefined,
      mediaDenialSource: MEDIA_DENIAL_SOURCES.find(item => item === read(marker, "description")),
      durationMs: read(entry, "duration") as number | undefined,
      transferSize: read(entry, "transferSize") as number | undefined,
      decodedBodySize: read(entry, "decodedBodySize") as number | undefined,
    };
  } catch { return {}; }
}

function scriptConsent(owner: NonNullable<ResourceDiagnostic["scriptOwner"]>) {
  try {
    const state = parseCookieConsent(localStorage.getItem(COOKIE_CONSENT_STORAGE_KEY));
    if (!state) return "unavailable";
    const allowed = owner === "site-analytics" ? isAnalyticsAllowed(state) : isMarketingAllowed(state);
    return allowed ? "allowed" : "denied";
  } catch { return "unavailable"; }
}

/** Reads existing browser timing only. Load observations prevent reusing an earlier request's entry. */
export function createResourceDiagnostics(browser: ResourceBrowser): (event: Event) => ResourceDiagnostic {
  const performance = read(browser, "performance");
  const installedAt = monotonicNow(performance);
  const origin = read(read(browser, "location"), "origin");
  const completed = new Map<string, number>();
  let blockedUntil = 0;
  return (event) => {
    const target = read(event, "target");
    const elementKind = resourceKind(target, browser);
    const source = selectedSource(target, elementKind, typeof origin === "string" ? origin : "");
    const safeTarget = typeof origin !== "string" ? undefined : source ? diagnosticTarget(source, origin)
      : elementKind === "link" ? responsivePreloadTarget(target, origin) : undefined;
    const scriptOwner = elementKind === "script" && safeTarget === "provider:external"
      ? MANAGED_SCRIPTS.find(item => item.id === read(target, "id") && item.url === source?.split(/[?#]/, 1)[0])?.owner
      : undefined;
    // The selected URL is already normalised by selectedSource. Never export IDs or raw query strings.
    const rendition = elementKind === "img" && safeTarget === "/api/media/listing-photo" && source
      && read(event, "type") !== "load" ? new URL(source).searchParams : undefined;
    const facts = {
      scriptConsent: scriptOwner && read(event, "type") !== "load" ? scriptConsent(scriptOwner) : undefined,
      ...(rendition?.get("imageId") && {
        photoSource: rendition.get("source") ?? "listing", photoFrame: rendition.get("frame"),
        photoMode: rendition.get("mode"), photoWidth: Number(rendition.get("w")),
      }),
      elementKind, target: safeTarget, scriptOwner, linkRel: read(target, "rel"), linkAs: read(target, "as"),
      mediaErrorCode: read(read(target, "error"), "code"),
      decorativePhoto: read(read(target, "dataset"), "decorativePhoto") === "true",
    };
    const eventAt = read(event, "timeStamp"), now = monotonicNow(performance);
    if (!source || !safeTarget || installedAt === undefined || now === undefined
      || !boundedNumber(eventAt, now) || eventAt < installedAt || now - eventAt > MAX_TIMING_AGE_MS) {
      return safeResourceDiagnostic(facts) ?? { elementKind };
    }
    for (const [url, at] of completed) if (eventAt - at > MAX_TIMING_AGE_MS) completed.delete(url);
    const startedAfter = Math.max(installedAt, completed.get(source) ?? installedAt);
    const timing = read(event, "type") !== "load" && eventAt >= blockedUntil
      ? matchingTiming(performance, source, elementKind, startedAfter, eventAt) : {};
    if (!completed.has(source) && completed.size >= MAX_TRACKED_RESOURCES) {
      // Fail closed while busy: evicted recent entries must not become candidates again.
      completed.clear();
      blockedUntil = eventAt + MAX_TIMING_AGE_MS;
    }
    completed.set(source, eventAt);
    return safeResourceDiagnostic({ ...facts, ...timing }) ?? { elementKind };
  };
}
