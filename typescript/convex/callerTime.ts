/**
 * The time a query uses, passed in by its caller. Convex caches query results,
 * so a query must not read the clock itself
 * (`@convex-dev/no-time-or-random-in-queries`): a cached result could carry an
 * old timestamp or judge a lease against an old "now".
 */
export function callerTime(now: number): number {
  if (!Number.isFinite(now) || now <= 0) throw new Error("now must be a positive epoch time.");
  return now;
}
