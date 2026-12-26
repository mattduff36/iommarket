type ErrorFacts = {
  operationRef?: string;
  stage: string; durationMs?: number; databaseCode?: string;
  sameIdentityFound?: boolean; retryAttempted?: boolean;
};
const facts = new WeakMap<object, ErrorFacts>();

export function elapsedMs(start: number) {
  return Math.max(0, Math.min(300_000, Date.now() - start));
}

/** Keep Next's original error and capture path. Never issue a second alert here. */
export async function observeMaintenanceStage<T>(operationRef: string, stage: string, work: () => Promise<T>) {
  const start = Date.now();
  try {
    return await work();
  } catch (error) {
    try {
      rememberErrorFacts(error, { ...readErrorFacts(error), operationRef, stage, durationMs: elapsedMs(start) });
    } catch { /* A throwing cause accessor cannot replace the original failure. */ }
    throw error;
  }
}

/** Operation-owned facts only. No user IDs, addresses, queries or credentials. */
export function rememberErrorFacts(error: unknown, value: ErrorFacts): void {
  if (error && typeof error === "object") facts.set(error, { ...value });
}

export function readErrorFacts(error: unknown): ErrorFacts | undefined {
  if (!error || typeof error !== "object") return undefined;
  const own = facts.get(error);
  if (own) return { ...own };
  const cause = "cause" in error ? error.cause : null;
  return cause && typeof cause === "object" ? facts.get(cause) : undefined;
}
