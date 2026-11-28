// Feature: access-and-audit, Property 4: Session deadline is the earlier of the two limits, moved
// only by activity.
// For all Sessions, Session limits, and sequences of activity reports, `sessionDeadline` equals the
// minimum of the last activity time plus the Session_Idle_Timeout and the start time plus the
// Session_Max_Lifetime; recording an activity report moves the idle part forward and never moves
// the maximum-lifetime part; and a lookup at a time at or after the deadline finds no Session.
//
// **Validates: Requirements 1.7, 1.14**
//
// The test drives the real SessionStore on the fake clock of `test/support/fake-runtime.ts` and
// replays each generated timeline against a reference model (the last activity time and the two
// limits):
// - before each report, a lookup at the report's time finds the Session exactly when the time is
//   before the reference deadline, and `sessionDeadline` of the found Session equals the reference;
// - a request that is not an activity report (`recordRequest`) moves neither part of the deadline;
// - an activity report before the deadline moves `lastActivityAt` to its time and leaves
//   `startedAt + maxLifetime` where it was; a report at or after the deadline is refused and the
//   Session is gone;
// - after the last report, the Session is found one millisecond before the deadline and not at
//   it, whether the end comes from a lookup, a direct sweep, or one tick of the sweeper;
// - the Session ends exactly once, with a `session-timeout` Audit_Entry whose cause is the limit
//   that the reference says came first (the maximum lifetime wins a tie).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbSessionTimeline, type SessionTimeline } from "../../test/support/arb/access.js";
import { FakeTime } from "../../test/support/fake-runtime.js";
import type { AuditEntryId, AuditEvent } from "../audit/audit-entry.js";
import type { AuditWriteResult } from "../audit/audit-log.js";
import { SecretText } from "../config/secrets.js";
import {
  SESSION_SWEEP_INTERVAL_MS,
  type SessionKey,
  type SessionLimits,
  SessionStore,
  sessionDeadline,
} from "./session-store.js";

/** How the test makes the Session end after the last activity report. */
type EndPath = "lookup" | "sweep" | "sweeper";

const arbEndPath: fc.Arbitrary<EndPath> = fc.constantFrom("lookup", "sweep", "sweeper");

/** The reference model: the Session's deadline from its last activity and its start. */
function referenceDeadline(lastActivityAt: number, startedAt: number, limits: SessionLimits) {
  const idle = lastActivityAt + limits.idleTimeout;
  const max = startedAt + limits.maxLifetime;
  return {
    deadline: Math.min(idle, max),
    cause: idle < max ? ("idle-timeout" as const) : ("max-lifetime" as const),
  };
}

/** A SessionStore on fake time with recording collaborators. */
function storeOn(timeline: SessionTimeline) {
  const time = new FakeTime(timeline.startedAt);
  const events: AuditEvent[] = [];
  const endedCloudIdentities: SessionKey[] = [];
  const closedSockets: SessionKey[] = [];
  let nextId = 0;
  const store = new SessionStore({
    limits: timeline.limits,
    clock: time,
    timers: time,
    audit: {
      write(event: AuditEvent): Promise<AuditWriteResult> {
        events.push(event);
        nextId += 1;
        return Promise.resolve({ ok: true, id: `entry-${nextId}` as AuditEntryId });
      },
    },
    cloudIdentities: {
      endSession(key: SessionKey): Promise<void> {
        endedCloudIdentities.push(key);
        return Promise.resolve();
      },
    },
    sockets: {
      closeAll(key: SessionKey): void {
        closedSockets.push(key);
      },
    },
  });
  return { time, store, events, endedCloudIdentities, closedSockets };
}

describe("Feature: access-and-audit, Property 4: Session deadline is the earlier of the two limits, moved only by activity", () => {
  it("the store's deadline follows the reference, moves only with activity, and ends the Session at it", async () => {
    await fc.assert(
      fc.asyncProperty(arbSessionTimeline, arbEndPath, async (timeline, endPath) => {
        const { limits, startedAt, activityReports } = timeline;
        const { time, store, events, endedCloudIdentities, closedSockets } = storeOn(timeline);
        const maxLifetimeDeadline = startedAt + limits.maxLifetime;

        const { cookieValue, session } = store.start({
          identity: { issuer: "https://login.example.com", subject: "u-1", displayName: "Ana" },
          groups: ["rackwalk-users"],
          role: "Member",
          idToken: new SecretText("id-token"),
          ip: "10.0.0.1",
          now: time.now(),
        });
        const key = session.key;
        expect(session.startedAt).toBe(startedAt);
        expect(session.lastActivityAt).toBe(startedAt);

        let lastActivityAt = startedAt;
        let open = true;

        for (const [index, at] of activityReports.entries()) {
          time.advanceTo(at);
          const now = time.now();
          const reference = referenceDeadline(lastActivityAt, startedAt, limits);

          if (now >= reference.deadline) {
            // A report at or after the deadline finds no Session and revives nothing.
            expect(store.recordActivity(key, now)).toBe(false);
            expect(store.lookup(cookieValue, now)).toBeUndefined();
            expect(store.size).toBe(0);
            open = false;
            break;
          }

          // Before the deadline: found, with the reference deadline.
          const before = store.lookup(cookieValue, now);
          expect(before).toBeDefined();
          if (before === undefined) return;
          expect(before.startedAt).toBe(startedAt);
          expect(before.lastActivityAt).toBe(lastActivityAt);
          expect(sessionDeadline(before, limits)).toBe(reference.deadline);

          // A request that is not an activity report moves neither part of the deadline.
          store.recordRequest(key, `10.0.1.${index}`);
          const afterRequest = store.lookup(cookieValue, now);
          expect(afterRequest?.lastActivityAt).toBe(lastActivityAt);
          expect(afterRequest?.startedAt).toBe(startedAt);
          expect(afterRequest?.lastRequestIp).toBe(`10.0.1.${index}`);

          // The activity report moves the idle part only.
          expect(store.recordActivity(key, now)).toBe(true);
          lastActivityAt = Math.max(lastActivityAt, now);
          const after = store.lookup(cookieValue, now);
          expect(after).toBeDefined();
          if (after === undefined) return;
          expect(after.lastActivityAt).toBe(lastActivityAt);
          expect(after.lastActivityAt + limits.idleTimeout).toBeGreaterThanOrEqual(
            before.lastActivityAt + limits.idleTimeout,
          );
          expect(after.startedAt + limits.maxLifetime).toBe(maxLifetimeDeadline);
          const moved = referenceDeadline(lastActivityAt, startedAt, limits);
          expect(sessionDeadline(after, limits)).toBe(moved.deadline);
          expect(moved.deadline).toBeGreaterThanOrEqual(reference.deadline);
          expect(moved.deadline).toBeLessThanOrEqual(maxLifetimeDeadline);
        }

        const final = referenceDeadline(lastActivityAt, startedAt, limits);

        if (open) {
          // One millisecond before the deadline the Session is open; at the deadline it is not.
          time.advanceTo(final.deadline - 1);
          expect(store.lookup(cookieValue, time.now())?.key).toBe(key);
          switch (endPath) {
            case "lookup":
              time.advanceTo(final.deadline);
              expect(store.lookup(cookieValue, time.now())).toBeUndefined();
              break;
            case "sweep":
              await store.sweep(final.deadline - 1);
              expect(store.size).toBe(1);
              time.advanceTo(final.deadline);
              await store.sweep(time.now());
              break;
            case "sweeper": {
              const stop = store.startSweeper();
              time.advance(SESSION_SWEEP_INTERVAL_MS);
              stop();
              break;
            }
          }
          expect(store.size).toBe(0);
          expect(store.lookup(cookieValue, time.now())).toBeUndefined();
        }

        // Let the end finish: `end` returns the running end's promise, or resolves at once once
        // the record is gone, so it never starts a second end here.
        await store.end(key, "sign-out", time.now());

        // Exactly one end, a timeout with the cause of the limit that came first.
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ type: "session-timeout", cause: final.cause });
        expect(endedCloudIdentities).toStrictEqual([key]);
        expect(closedSockets).toStrictEqual([key]);
        expect(store.lookup(cookieValue, time.now())).toBeUndefined();
      }),
      { numRuns: 200 },
    );
  });

  it("the timelines end by either limit, and some reports arrive after the deadline", () => {
    const timelines = fc.sample(arbSessionTimeline, { numRuns: 1_000, seed: 4_004 });
    const outcomes = timelines.map(({ limits, startedAt, activityReports }) => {
      let last = startedAt;
      for (const at of activityReports) {
        if (at >= referenceDeadline(last, startedAt, limits).deadline) {
          return { late: true, cause: referenceDeadline(last, startedAt, limits).cause };
        }
        last = at;
      }
      return { late: false, cause: referenceDeadline(last, startedAt, limits).cause };
    });
    expect(outcomes.some(({ cause }) => cause === "idle-timeout")).toBe(true);
    expect(outcomes.some(({ cause }) => cause === "max-lifetime")).toBe(true);
    expect(outcomes.some(({ late }) => late)).toBe(true);
    expect(outcomes.some(({ late }) => !late)).toBe(true);
  });
});
