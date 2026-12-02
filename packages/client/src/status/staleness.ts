// Staleness and the estimated server time (hall-view design.md, design choice 19; Requirement 6,
// criteria 4 and 8).
//
// The Cloud_Connection_Status carries no stale flag: it gives the time of the last successful
// refresh in server epoch milliseconds and the Refresh_Interval in milliseconds (`connection.ts`),
// so staleness changes with the passage of time. The wire carries no server send time either, so
// the client estimates server time from the HTTP `Date` header of each Data_Hall list and
// Layout-and-state response: `offset = Date header - client receive time`, and
// `serverNow = Date.now() + offset` with the most recent offset.
//
// Every function here is pure. The caller reads `Date.now()` and the header and keeps the offset.
import type { CloudConnectionStatus } from "@rackwalk/contract";

/** The Staleness_Threshold is this many Refresh_Intervals. */
export const STALENESS_INTERVALS = 3;

/** The Staleness_Threshold of the status, in milliseconds: three Refresh_Intervals. */
export function stalenessThreshold(status: Pick<CloudConnectionStatus, "refreshInterval">): number {
  return STALENESS_INTERVALS * status.refreshInterval;
}

/**
 * Whether the Stale_Indicator shows for the Cloud_Connection at the given server time (Req 6.4,
 * 6.8). False before the first successful refresh, which the client shows as "awaiting first
 * refresh" instead; otherwise true exactly when the last successful refresh is more than the
 * Staleness_Threshold before `serverNow`.
 */
export function isStale(
  status: Pick<CloudConnectionStatus, "lastSuccessfulRefresh" | "refreshInterval">,
  serverNow: number,
): boolean {
  if (status.lastSuccessfulRefresh === null) {
    return false;
  }
  return serverNow - status.lastSuccessfulRefresh > stalenessThreshold(status);
}

/** The Activity_Values are stale after this many Activity_Intervals (hall-polish Req 26.18). */
export const ACTIVITY_STALENESS_INTERVALS = 3;

/**
 * Whether the Activity_Values of the Cloud_Connection are stale at the given server time
 * (hall-polish Req 26.18): the last successful activity read is more than 3 Activity_Intervals
 * before `serverNow`. False while the activity reads are off (an interval of 0 or none given) and
 * before the first read, whose missing values already draw as empty outlines.
 */
export function isActivityStale(
  status: Pick<CloudConnectionStatus, "lastActivityRead" | "activityIntervalSeconds">,
  serverNow: number,
): boolean {
  const interval = status.activityIntervalSeconds ?? 0;
  const last = status.lastActivityRead;
  if (!(interval > 0) || typeof last !== "number") return false;
  return serverNow - last > ACTIVITY_STALENESS_INTERVALS * interval * 1000;
}

/**
 * The clock offset that one response gives: the server time of its HTTP `Date` header minus the
 * client time at which the response arrived, in milliseconds. Undefined when the header is
 * missing or does not parse as a date, so that the caller keeps its previous offset.
 */
export function clockOffset(
  dateHeader: string | null | undefined,
  receivedAt: number,
): number | undefined {
  if (dateHeader === null || dateHeader === undefined || dateHeader.trim() === "") {
    return undefined;
  }
  const serverTime = Date.parse(dateHeader);
  if (!Number.isFinite(serverTime) || !Number.isFinite(receivedAt)) {
    return undefined;
  }
  return serverTime - receivedAt;
}

/**
 * The offset to keep after a response: the response's offset when its `Date` header gives one,
 * and otherwise the previous offset (undefined while no response has given one).
 */
export function nextClockOffset(
  previous: number | undefined,
  dateHeader: string | null | undefined,
  receivedAt: number,
): number | undefined {
  return clockOffset(dateHeader, receivedAt) ?? previous;
}

/**
 * The estimated server time at the client time `clientNow`. Without an offset the client clock is
 * the best estimate.
 */
export function estimatedServerNow(clientNow: number, offset: number | undefined): number {
  return clientNow + (offset ?? 0);
}
