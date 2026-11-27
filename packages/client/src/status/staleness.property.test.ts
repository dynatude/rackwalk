// Feature: hall-view, Property 25: Staleness is a pure function of the status and the current
// server time. For all Cloud_Connection_Status values and server times, `isStale` returns false
// when the last successful refresh is null, and otherwise returns true exactly when the current
// server time is more than the Staleness_Threshold (three Refresh_Intervals) after the last
// successful refresh, so the Stale_Indicator appears and clears with the passage of time and with
// each received status.
//
// **Validates: Requirements 6.4, 6.8**
//
// The Refresh_Interval is in milliseconds on the wire (`connection.ts`), from 5 to 300 seconds.
// The cases check:
//
// - `stalenessThreshold` is three Refresh_Intervals, and `isStale` matches the oracle
//   `serverNow - last > threshold` with the server time drawn mostly within a few milliseconds of
//   the threshold, so both sides of the boundary are reached;
// - the Stale_Indicator appears with the passage of time and clears with a newer status: stale at
//   a time stays stale at every later time, and not stale for a status stays not stale for every
//   newer status at the same time;
// - the estimated server time: `clockOffset` of an HTTP `Date` header is its time minus the
//   receive time, `nextClockOffset` keeps the offset of the last header that gives one, and
//   `estimatedServerNow` adds the offset to the client time;
// - `bannerModel` lists a Stale_Indicator, with the time of the last successful refresh, exactly
//   for the Cloud_Connections for which `isStale` holds at the given server time, and gives none
//   of them a refresh notice.
import type {
  CloudConnectionStatus,
  ConnectionId,
  DataHallId,
  DataHallSummary,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fromDataHallListResponse } from "../state/data-hall-list.js";
import { bannerModel } from "./banners.js";
import {
  clockOffset,
  estimatedServerNow,
  isStale,
  nextClockOffset,
  STALENESS_INTERVALS,
  stalenessThreshold,
} from "./staleness.js";

const NUM_RUNS = 200;

/** Epoch milliseconds up to the start of 2100. */
const MAX_EPOCH = 4_102_444_800_000;

/** A Refresh_Interval in milliseconds: 5 to 300 seconds. */
const arbRefreshInterval = fc.integer({ min: 5, max: 300 }).map((s) => s * 1_000);

const arbEpoch = fc.integer({ min: 0, max: MAX_EPOCH });

/** A distance from the Staleness_Threshold: mostly at the boundary, sometimes far from it. */
const arbDelta = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: -3, max: 3 }) },
  { weight: 1, arbitrary: fc.integer({ min: -2_000_000, max: 2_000_000 }) },
);

function status(
  lastSuccessfulRefresh: number | null,
  refreshInterval: number,
  extra: Partial<CloudConnectionStatus> = {},
): CloudConnectionStatus {
  return {
    lastSuccessfulRefresh,
    refreshInterval,
    readRequestsFailing: false,
    unavailable: false,
    ...extra,
  };
}

/** A status with a last refresh, and a server time near its Staleness_Threshold. */
const arbRefreshedCase = fc
  .tuple(arbRefreshInterval, arbEpoch, arbDelta)
  .map(([refreshInterval, last, delta]) => ({
    status: status(last, refreshInterval),
    serverNow: last + STALENESS_INTERVALS * refreshInterval + delta,
  }));

describe("Property 25: staleness is a pure function of the status and the server time", () => {
  it("is never stale before the first successful refresh", () => {
    fc.assert(
      fc.property(arbRefreshInterval, fc.integer(), (refreshInterval, serverNow) => {
        expect(isStale(status(null, refreshInterval), serverNow)).toBe(false);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("is stale exactly when the age exceeds three Refresh_Intervals", () => {
    let stale = 0;
    let fresh = 0;
    fc.assert(
      fc.property(arbRefreshedCase, ({ status: s, serverNow }) => {
        const threshold = stalenessThreshold(s);
        expect(threshold).toBe(3 * s.refreshInterval);
        const last = s.lastSuccessfulRefresh ?? 0;
        const expected = serverNow - last > threshold;
        expect(isStale(s, serverNow)).toBe(expected);
        if (expected) stale += 1;
        else fresh += 1;
      }),
      { numRuns: NUM_RUNS },
    );
    expect(stale).toBeGreaterThan(0);
    expect(fresh).toBeGreaterThan(0);
  });

  it("appears with the passage of time and clears with a newer status", () => {
    fc.assert(
      fc.property(
        arbRefreshedCase,
        fc.nat({ max: 1_000_000 }),
        fc.nat({ max: 1_000_000 }),
        ({ status: s, serverNow }, later, newer) => {
          const last = s.lastSuccessfulRefresh ?? 0;
          if (isStale(s, serverNow)) {
            expect(isStale(s, serverNow + later)).toBe(true);
          }
          const newerStatus = status(last + newer, s.refreshInterval);
          if (!isStale(s, serverNow)) {
            expect(isStale(newerStatus, serverNow)).toBe(false);
          }
          // A status received at the server time is never stale then.
          expect(isStale(status(serverNow, s.refreshInterval), serverNow)).toBe(false);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});

/** An HTTP `Date` header (IMF-fixdate), which has whole-second resolution. */
const arbDateHeader = fc
  .integer({ min: 0, max: MAX_EPOCH / 1_000 })
  .map((s) => ({ time: s * 1_000, header: new Date(s * 1_000).toUTCString() }));

/** A header that gives no offset: missing, blank, or not a date. */
const arbNoDateHeader = fc.oneof(
  fc.constant(undefined),
  fc.constant(null),
  fc.stringMatching(/^\s*$/),
  fc.string().filter((s) => !Number.isFinite(Date.parse(s))),
);

describe("Property 25: the estimated server time", () => {
  it("takes the offset from the Date header and adds it to the client time", () => {
    fc.assert(
      fc.property(arbDateHeader, arbEpoch, fc.integer(), ({ time, header }, receivedAt, prev) => {
        const offset = clockOffset(header, receivedAt);
        expect(offset).toBe(time - receivedAt);
        expect(nextClockOffset(prev, header, receivedAt)).toBe(offset);
        expect(nextClockOffset(undefined, header, receivedAt)).toBe(offset);
        // At the receive time, the estimate is the header's server time.
        expect(estimatedServerNow(receivedAt, offset)).toBe(time);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("keeps the previous offset when a header gives none", () => {
    fc.assert(
      fc.property(
        arbNoDateHeader,
        arbEpoch,
        fc.option(fc.integer(), { nil: undefined }),
        arbEpoch,
        (header, receivedAt, prev, clientNow) => {
          expect(clockOffset(header, receivedAt)).toBeUndefined();
          expect(nextClockOffset(prev, header, receivedAt)).toBe(prev);
          expect(estimatedServerNow(clientNow, prev)).toBe(clientNow + (prev ?? 0));
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("holds the offset of the last header that gives one", () => {
    const arbResponse = fc.record({
      header: fc.oneof(
        arbDateHeader.map((h) => h.header),
        arbNoDateHeader,
      ),
      receivedAt: arbEpoch,
    });
    fc.assert(
      fc.property(fc.array(arbResponse, { maxLength: 8 }), (responses) => {
        let offset: number | undefined;
        let expected: number | undefined;
        for (const { header, receivedAt } of responses) {
          offset = nextClockOffset(offset, header, receivedAt);
          if (typeof header === "string" && Number.isFinite(Date.parse(header))) {
            expected = Date.parse(header) - receivedAt;
          }
        }
        expect(offset).toBe(expected);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});

const CONNECTIONS = ["conn-a", "conn-b", "conn-c", "conn-d"] as ConnectionId[];

const arbConnectionStatus = fc.record({
  refreshInterval: arbRefreshInterval,
  /** The age of the last refresh relative to the threshold, or null before the first one. */
  delta: fc.option(arbDelta, { nil: null }),
  readRequestsFailing: fc.boolean(),
  unavailable: fc.boolean(),
  listed: fc.nat({ max: 2 }),
});

describe("Property 25: bannerModel shows the Stale_Indicator exactly where isStale holds", () => {
  it("lists a Stale_Indicator for each stale Cloud_Connection and for no other", () => {
    let staleSeen = 0;
    let freshSeen = 0;
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.constantFrom(...CONNECTIONS), { maxLength: CONNECTIONS.length }),
        fc.array(arbConnectionStatus, { minLength: CONNECTIONS.length }),
        arbEpoch,
        (ids, specs, serverNow) => {
          const statuses = new Map<ConnectionId, CloudConnectionStatus>();
          const dataHalls: DataHallSummary[] = [];
          ids.forEach((id, i) => {
            const spec = specs[i];
            if (spec === undefined) return;
            const last =
              spec.delta === null
                ? null
                : serverNow - STALENESS_INTERVALS * spec.refreshInterval - spec.delta;
            statuses.set(
              id,
              status(last, spec.refreshInterval, {
                readRequestsFailing: spec.readRequestsFailing,
                unavailable: spec.unavailable,
              }),
            );
            for (let r = 0; r < spec.listed; r += 1) {
              dataHalls.push({
                id: `${id}:r${r}` as DataHallId,
                regionName: `r${r}`,
                connectionId: id,
                connectionName: `name of ${id}`,
                health: "Healthy",
              });
            }
          });
          const list = fromDataHallListResponse({ dataHalls, extensions: [] });

          const model = bannerModel(list, statuses, serverNow);

          const expected = [...statuses]
            .filter(([, s]) => isStale(s, serverNow))
            .map(([id]) => id)
            .sort();
          const shown = model.staleIndicators.map((item) => item.connectionId);
          expect([...shown].sort()).toEqual(expected);
          for (const item of model.staleIndicators) {
            const s = statuses.get(item.connectionId);
            expect(s?.lastSuccessfulRefresh).not.toBeNull();
            expect(item.lastRefresh).toEqual({ kind: "at", time: s?.lastSuccessfulRefresh });
          }
          for (const notice of model.refreshNotices) {
            expect(shown).not.toContain(notice.connectionId);
          }
          staleSeen += expected.length;
          freshSeen += statuses.size - expected.length;
        },
      ),
      { numRuns: NUM_RUNS },
    );
    expect(staleSeen).toBeGreaterThan(0);
    expect(freshSeen).toBeGreaterThan(0);
  });
});
