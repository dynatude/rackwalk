// Unit tests of the DevicePoller (keyless-connections design choice 2; Req 2.3, 2.4, 3.6): a
// dropped pending Cloud_Sign_In and the end of the Session stop the polling, and an answer that
// is no `device` step ends it through `applyStep`.
import type { ConnectionId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { FakeTime } from "../../../test/support/fake-runtime.js";
import type { SessionKey } from "../session-store.js";
import { DevicePoller } from "./device-poller.js";
import {
  type CloudSignInContext,
  type CloudSignInFlow,
  type CloudSignInStep,
  PENDING_CLOUD_SIGN_IN_TTL_MS,
  PendingCloudSignInStore,
} from "./flow.js";

const SESSION_A = "session-a" as SessionKey;
const SESSION_B = "session-b" as SessionKey;
const CONNECTION = "aws-1" as ConnectionId;
const INTERVAL_MS = 5_000;

type EndStep = Exclude<CloudSignInStep, { kind: "device" }>;

/** Lets the promises of a fired poll settle. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function setup() {
  const time = new FakeTime(1_000_000);
  const store = new PendingCloudSignInStore({ clock: time });
  const pendingAnswer = (): CloudSignInStep => ({
    kind: "device",
    url: "https://device.example/approve",
    userCode: "ABCD-EFGH",
    intervalMs: INTERVAL_MS,
    expiresAt: time.now() + PENDING_CLOUD_SIGN_IN_TTL_MS,
    flowState: { deviceCode: "device-code" },
  });
  const state = {
    polls: 0,
    answer: (): CloudSignInStep | Promise<CloudSignInStep> => pendingAnswer(),
  };
  // Only `poll` is used by the poller; the context is passed through untouched.
  const flow = {
    poll: async () => {
      state.polls += 1;
      return state.answer();
    },
  } as unknown as CloudSignInFlow;
  const applied: EndStep[] = [];
  const poller = new DevicePoller({
    clock: time,
    timers: time,
    pendingSignIns: store,
    prepare: () => ({ flow, ctx: {} as CloudSignInContext }),
    applyStep: (_session, _pending, step) => {
      applied.push(step);
    },
  });

  function open(session: SessionKey): string {
    const pending = store.open(session, CONNECTION);
    store.update(
      session,
      pending.id,
      { deviceCode: "device-code" },
      {
        userCode: "ABCD-EFGH",
        intervalMs: INTERVAL_MS,
        expiresAt: time.now() + PENDING_CLOUD_SIGN_IN_TTL_MS,
      },
    );
    return pending.id;
  }

  return { time, store, poller, applied, open, state };
}

describe("DevicePoller", () => {
  it("polls once per interval while the provider answers pending", async () => {
    const { time, poller, open, state } = setup();
    const id = open(SESSION_A);
    expect(poller.start(SESSION_A, id)).toBe(true);
    time.advance(INTERVAL_MS - 1);
    await settle();
    expect(state.polls).toBe(0);
    for (let i = 0; i < 3; i += 1) {
      time.advance(INTERVAL_MS);
      await settle();
    }
    expect(state.polls).toBe(3);
    expect(poller.isPolling(id)).toBe(true);
  });

  it("ends through applyStep when the provider answers another step", async () => {
    const { time, poller, applied, open, state } = setup();
    const id = open(SESSION_A);
    poller.start(SESSION_A, id);
    time.advance(INTERVAL_MS);
    await settle();
    const cancelled = {
      kind: "failed",
      reason: "The sign-in at AWS IAM Identity Center was cancelled.",
    } as const;
    state.answer = () => cancelled;
    time.advance(INTERVAL_MS);
    await settle();
    expect(applied).toEqual([cancelled]);
    expect(poller.isPolling(id)).toBe(false);
    expect(time.pendingTimers()).toBe(0);
  });

  it("stops when the store drops the pending Cloud_Sign_In", async () => {
    const { time, store, poller, applied, open, state } = setup();
    const id = open(SESSION_A);
    poller.start(SESSION_A, id);
    time.advance(INTERVAL_MS);
    await settle();
    expect(state.polls).toBe(1);

    store.take(SESSION_A, id);
    time.advance(INTERVAL_MS);
    await settle();
    time.advance(INTERVAL_MS * 10);
    await settle();
    expect(state.polls).toBe(1);
    expect(poller.isPolling(id)).toBe(false);
    expect(time.pendingTimers()).toBe(0);
    expect(applied).toEqual([]);
  });

  it("stops at the 10 minutes of the pending store", async () => {
    const { time, poller, open, state } = setup();
    const id = open(SESSION_A);
    poller.start(SESSION_A, id);
    for (let t = 0; t < PENDING_CLOUD_SIGN_IN_TTL_MS * 2; t += INTERVAL_MS) {
      time.advance(INTERVAL_MS);
      await settle();
    }
    expect(state.polls).toBe(PENDING_CLOUD_SIGN_IN_TTL_MS / INTERVAL_MS - 1);
    expect(poller.isPolling(id)).toBe(false);
    expect(time.pendingTimers()).toBe(0);
  });

  it("stops every polling of a Session at the end of the Session and keeps the others", async () => {
    const { time, poller, applied, open, state } = setup();
    const a1 = open(SESSION_A);
    const a2 = open(SESSION_A);
    const b = open(SESSION_B);
    poller.start(SESSION_A, a1);
    poller.start(SESSION_A, a2);
    poller.start(SESSION_B, b);

    poller.endSession(SESSION_A);
    expect(poller.isPolling(a1)).toBe(false);
    expect(poller.isPolling(a2)).toBe(false);
    expect(poller.isPolling(b)).toBe(true);

    time.advance(INTERVAL_MS);
    await settle();
    expect(state.polls).toBe(1);
    expect(applied).toEqual([]);
  });

  it("ignores an answer that arrives after the end of the Session", async () => {
    const { time, poller, applied, open, state } = setup();
    let release: (step: CloudSignInStep) => void = () => {};
    state.answer = () =>
      new Promise<CloudSignInStep>((resolve) => {
        release = resolve;
      });
    const id = open(SESSION_A);
    poller.start(SESSION_A, id);
    time.advance(INTERVAL_MS);
    await settle();
    expect(state.polls).toBe(1);

    poller.endSession(SESSION_A);
    release({ kind: "failed", reason: "late" });
    await settle();
    expect(applied).toEqual([]);
    expect(time.pendingTimers()).toBe(0);
  });
});
