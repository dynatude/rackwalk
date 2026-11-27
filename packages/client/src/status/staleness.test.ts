import type { CloudConnectionStatus } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  clockOffset,
  estimatedServerNow,
  isStale,
  nextClockOffset,
  stalenessThreshold,
} from "./staleness.js";

function status(
  lastSuccessfulRefresh: number | null,
  refreshInterval = 30_000,
): CloudConnectionStatus {
  return { lastSuccessfulRefresh, refreshInterval, readRequestsFailing: false, unavailable: false };
}

describe("isStale", () => {
  it("is false before the first successful refresh, whatever the time", () => {
    expect(isStale(status(null), 0)).toBe(false);
    expect(isStale(status(null), Number.MAX_SAFE_INTEGER)).toBe(false);
  });

  it("turns true only once the age exceeds three Refresh_Intervals (milliseconds)", () => {
    const s = status(1_000_000, 30_000);
    expect(stalenessThreshold(s)).toBe(90_000);
    expect(isStale(s, 1_000_000)).toBe(false);
    expect(isStale(s, 1_090_000)).toBe(false);
    expect(isStale(s, 1_090_001)).toBe(true);
  });

  it("clears with a newer status at the same server time", () => {
    const now = 2_000_000;
    expect(isStale(status(now - 20_000, 5_000), now)).toBe(true);
    expect(isStale(status(now - 10_000, 5_000), now)).toBe(false);
  });
});

describe("clockOffset", () => {
  it("is the Date header's server time minus the receive time", () => {
    const header = "Wed, 25 Nov 2026 10:00:00 GMT";
    const server = Date.UTC(2026, 10, 25, 10, 0, 0);
    expect(clockOffset(header, server - 4_000)).toBe(4_000);
    expect(clockOffset(header, server + 2_500)).toBe(-2_500);
  });

  it("is undefined for a missing, empty, or unparseable header", () => {
    expect(clockOffset(undefined, 0)).toBeUndefined();
    expect(clockOffset(null, 0)).toBeUndefined();
    expect(clockOffset("  ", 0)).toBeUndefined();
    expect(clockOffset("not a date", 0)).toBeUndefined();
  });
});

describe("nextClockOffset and estimatedServerNow", () => {
  it("keeps the most recent offset and the previous one when a header gives none", () => {
    const server = Date.UTC(2026, 10, 25, 10, 0, 0);
    const first = nextClockOffset(undefined, "Wed, 25 Nov 2026 10:00:00 GMT", server - 1_000);
    expect(first).toBe(1_000);
    const second = nextClockOffset(first, "Wed, 25 Nov 2026 10:00:10 GMT", server);
    expect(second).toBe(10_000);
    expect(nextClockOffset(second, "garbage", server)).toBe(10_000);
    expect(nextClockOffset(undefined, undefined, server)).toBeUndefined();
  });

  it("adds the offset to the client time, or uses the client time without one", () => {
    expect(estimatedServerNow(5_000, 1_500)).toBe(6_500);
    expect(estimatedServerNow(5_000, -1_500)).toBe(3_500);
    expect(estimatedServerNow(5_000, undefined)).toBe(5_000);
  });
});
