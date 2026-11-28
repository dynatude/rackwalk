import type { ConnectionId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  CLOUD_SIGN_IN_CLIENT_TEXTS,
  type CloudSignInOutcome,
  cloudSignInStartPath,
  type DisconnectFetch,
  disconnectCloudIdentity,
  POPUP_CLOSED_GRACE_MS,
  POPUP_POLL_INTERVAL_MS,
  type PopupTimers,
  type SessionMessage,
  startCloudSignIn,
} from "./cloud-sign-in.js";

const BASE = "https://rackwalk.example.com";
const CONNECTION = "aws prod" as ConnectionId;

/** Fake timers advanced by hand. */
function fakeTimers() {
  let now = 0;
  let next = 1;
  const tasks = new Map<number, { at: number; every?: number; run: () => void }>();
  const timers: PopupTimers = {
    setInterval: (run, ms) => {
      const id = next++;
      tasks.set(id, { at: now + ms, every: ms, run });
      return id;
    },
    clearInterval: (handle) => tasks.delete(handle as number),
    setTimeout: (run, ms) => {
      const id = next++;
      tasks.set(id, { at: now + ms, run });
      return id;
    },
    clearTimeout: (handle) => tasks.delete(handle as number),
  };
  function advance(ms: number): void {
    const end = now + ms;
    for (;;) {
      const due = [...tasks.entries()]
        .filter(([, task]) => task.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (due === undefined) break;
      const [id, task] = due;
      now = task.at;
      if (task.every === undefined) tasks.delete(id);
      else task.at += task.every;
      task.run();
    }
    now = end;
  }
  return { timers, advance, pending: () => tasks.size };
}

function fakeMessages() {
  const listeners = new Set<(message: SessionMessage) => void>();
  return {
    source: {
      subscribe(listener: (message: SessionMessage) => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    emit: (message: SessionMessage) => {
      for (const listener of [...listeners]) listener(message);
    },
    count: () => listeners.size,
  };
}

function setup(popup: { closed: boolean } | null) {
  const clock = fakeTimers();
  const messages = fakeMessages();
  const outcomes: CloudSignInOutcome[] = [];
  const opened: { url: string; target: string }[] = [];
  const attempt = startCloudSignIn(CONNECTION, {
    baseUrl: BASE,
    open: (url, target) => {
      opened.push({ url, target });
      return popup;
    },
    timers: clock.timers,
    messages: messages.source,
    onOutcome: (outcome) => outcomes.push(outcome),
  });
  return { attempt, clock, messages, outcomes, opened };
}

describe("startCloudSignIn", () => {
  it("opens the start route of the Cloud_Connection in a popup", () => {
    const { opened } = setup({ closed: false });
    expect(cloudSignInStartPath(CONNECTION)).toBe("/auth/cloud/aws%20prod/start");
    expect(opened).toEqual([
      { url: `${BASE}/auth/cloud/aws%20prod/start`, target: "rackwalk-cloud-sign-in-aws%20prod" },
    ]);
  });

  it("reports the result message of its Cloud_Connection and ignores others", () => {
    const { attempt, clock, messages, outcomes } = setup({ closed: false });
    messages.emit({ type: "cloud-identities", identities: [] });
    messages.emit({
      type: "cloud-sign-in-result",
      connectionId: "other" as ConnectionId,
      outcome: "connected",
    });
    expect(outcomes).toEqual([]);
    messages.emit({
      type: "cloud-sign-in-result",
      connectionId: CONNECTION,
      outcome: "failed",
      reason: "The user cancelled.",
    });
    expect(outcomes).toEqual([
      { kind: "failed", connectionId: CONNECTION, reason: "The user cancelled." },
    ]);
    expect(attempt.settled).toBe(true);
    expect(messages.count()).toBe(0);
    expect(clock.pending()).toBe(0);
  });

  it("reports a closed window after the grace period when no result arrives", () => {
    const popup = { closed: false };
    const { clock, outcomes } = setup(popup);
    clock.advance(POPUP_POLL_INTERVAL_MS * 3);
    popup.closed = true;
    clock.advance(POPUP_POLL_INTERVAL_MS);
    clock.advance(POPUP_CLOSED_GRACE_MS - 1);
    expect(outcomes).toEqual([]);
    clock.advance(1);
    expect(outcomes).toEqual([
      {
        kind: "window-closed",
        connectionId: CONNECTION,
        reason: CLOUD_SIGN_IN_CLIENT_TEXTS.windowClosed,
      },
    ]);
    expect(clock.pending()).toBe(0);
  });

  it("reports a result that arrives within the grace period after the window closed", () => {
    const popup = { closed: true };
    const { clock, messages, outcomes } = setup(popup);
    clock.advance(POPUP_POLL_INTERVAL_MS + 1_000);
    messages.emit({ type: "cloud-sign-in-result", connectionId: CONNECTION, outcome: "connected" });
    clock.advance(POPUP_CLOSED_GRACE_MS * 2);
    expect(outcomes).toEqual([{ kind: "connected", connectionId: CONNECTION }]);
  });

  it("reports a blocked popup with the start URL at once", () => {
    const { attempt, clock, messages, outcomes } = setup(null);
    expect(outcomes).toEqual([
      {
        kind: "blocked",
        connectionId: CONNECTION,
        startUrl: `${BASE}/auth/cloud/aws%20prod/start`,
      },
    ]);
    expect(attempt.settled).toBe(true);
    expect(messages.count()).toBe(0);
    expect(clock.pending()).toBe(0);
  });

  it("cancels once and reports nothing afterwards", () => {
    const { attempt, messages, outcomes } = setup({ closed: false });
    attempt.cancel();
    attempt.cancel();
    messages.emit({ type: "cloud-sign-in-result", connectionId: CONNECTION, outcome: "connected" });
    expect(outcomes).toEqual([{ kind: "cancelled", connectionId: CONNECTION }]);
  });
});

describe("disconnectCloudIdentity", () => {
  function fetchAnswering(status: number | Error) {
    const calls: { url: string; init: Parameters<DisconnectFetch>[1] }[] = [];
    const fetch: DisconnectFetch = async (url, init) => {
      calls.push({ url, init });
      if (status instanceof Error) throw status;
      return { ok: status >= 200 && status < 300, status };
    };
    return { fetch, calls };
  }

  it("sends a same-origin DELETE to the Cloud_Identity route", async () => {
    const { fetch, calls } = fetchAnswering(204);
    expect(await disconnectCloudIdentity(CONNECTION, { baseUrl: BASE, fetch })).toEqual({
      kind: "disconnected",
    });
    expect(calls).toEqual([
      {
        url: `${BASE}/api/cloud-identities/aws%20prod`,
        init: {
          method: "DELETE",
          credentials: "same-origin",
          headers: { Accept: "application/json" },
        },
      },
    ]);
  });

  it("tells an ended Session, a refusal, and an unreachable backend apart", async () => {
    expect(
      await disconnectCloudIdentity(CONNECTION, { baseUrl: BASE, ...fetchAnswering(401) }),
    ).toEqual({ kind: "session-ended" });
    expect(
      await disconnectCloudIdentity(CONNECTION, { baseUrl: BASE, ...fetchAnswering(500) }),
    ).toEqual({ kind: "failed", status: 500, reason: CLOUD_SIGN_IN_CLIENT_TEXTS.disconnectFailed });
    expect(
      await disconnectCloudIdentity(CONNECTION, {
        baseUrl: BASE,
        ...fetchAnswering(new TypeError("offline")),
      }),
    ).toEqual({
      kind: "failed",
      status: null,
      reason: CLOUD_SIGN_IN_CLIENT_TEXTS.disconnectUnreachable,
    });
  });
});
