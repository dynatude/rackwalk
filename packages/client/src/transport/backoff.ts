// The reconnection and retry backoff of the transport (design.md, "Reconnection order"; Error
// Handling, "Transport faults"; Requirement 6, criteria 6, 7, 12; Requirement 7, criterion 1).
//
// The delay before attempt `attempt` (0 for the first retry) is 500 ms times 2 to the power of
// the attempt, capped at 30,000 ms, so the schedule is 500, 1000, 2000, 4000, ... 30000. Full
// jitter multiplies the capped delay by a random factor in [0, 1), so no delay exceeds the cap.
// The caller resets the attempt counter to 0 on a successful open. The function is pure: the
// random factor is injected.

/** The delay of the first attempt, in milliseconds. */
export const BACKOFF_BASE_MS = 500;

/** The factor by which the delay grows with each attempt. */
export const BACKOFF_FACTOR = 2;

/** The longest delay, in milliseconds. */
export const BACKOFF_CAP_MS = 30_000;

/**
 * The delay in whole milliseconds before attempt `attempt`, with full jitter from `random`, which
 * returns a factor in [0, 1). A negative or non-finite attempt counts as 0, and a factor outside
 * [0, 1] is clamped into it, so the result always lies between 0 and `BACKOFF_CAP_MS`.
 */
export function nextBackoff(attempt: number, random: () => number): number {
  const n = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  const capped = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * BACKOFF_FACTOR ** n);
  const r = random();
  const factor = Number.isFinite(r) ? Math.min(Math.max(r, 0), 1) : 0;
  return Math.floor(capped * factor);
}
