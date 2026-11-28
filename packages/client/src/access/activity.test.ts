import { ACCESS_ROUTES } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  createBackendClient,
  type FetchInit,
  type ResponseLike,
} from "../transport/backend-client.js";
import {
  ACTIVITY_EVENT_TYPES,
  ACTIVITY_REPORT_INTERVAL_MS,
  type ActivityEventTarget,
  type ActivityTimers,
  INITIAL_ACTIVITY_STATE,
  nextReport,
  startActivityReporter,
} from "./activity.js";

const BASE = "https://rackwalk.example.com";
const MINUTE = ACTIVITY_REPORT_INTERVAL_MS;

describe("nextReport", () => {
  it("sends the first report at the first input", () => {
    const step = nextReport(INITIAL_ACTIVITY_STATE, { kind: "input", at: 1_000 });
    expect(step).toEqual({
      state: { lastReportAt: 1_000, scheduledAt: null },
      sendNow: true,
      schedule: null,
    });
  });

  it("schedules one report at the last report plus 60 seconds for an input within the minute", () => {
    const state = { lastReportAt: 1_000, scheduledAt: null };
    const step = nextReport(state, { kind: "input", at: 20_000 });
    expect(step).toEqual({
      state: { lastReportAt: 1_000, scheduledAt: 1_000 + MINUTE },
      sendNow: false,
      schedule: 1_000 + MINUTE,
    });
  });

  it("leaves a scheduled report alone at a further input", () => {
    const state = { lastReportAt: 1_000, scheduledAt: 1_000 + MINUTE };
    const step = nextReport(state, { kind: "input", at: 30_000 });
    expect(step).toEqual({ state, sendNow: false, schedule: null });
  });

  it("sends at once for an input 60 seconds or more after the last report", () => {
    const state = { lastReportAt: 1_000, scheduledAt: null };
    const step = nextReport(state, { kind: "input", at: 1_000 + MINUTE });
    expect(step.sendNow).toBe(true);
    expect(step.state).toEqual({ lastReportAt: 1_000 + MINUTE, scheduledAt: null });
  });

  it("sends the scheduled report when its timer fires, and sets an early timer again", () => {
    const state = { lastReportAt: 0, scheduledAt: MINUTE };
    expect(nextReport(state, { kind: "timer", at: MINUTE - 5 })).toEqual({
      state,
      sendNow: false,
      schedule: MINUTE,
    });
    expect(nextReport(state, { kind: "timer", at: MINUTE + 3 })).toEqual({
      state: { lastReportAt: MINUTE + 3, scheduledAt: null },
      sendNow: true,
      schedule: null,
    });
  });

  it("ignores a timer when nothing is scheduled", () => {
    const state = { lastReportAt: 0, scheduledAt: null };
    expect(nextReport(state, { kind: "timer", at: MINUTE })).toEqual({
      state,
      sendNow: false,
      schedule: null,
    });
  });
});

// ---------------------------------------------------------------------------------------------
// The shell
// ---------------------------------------------------------------------------------------------

/** A fake document that dispatches by event type. */
function fakeTarget() {
  const listeners = new Map<string, Set<() => void>>();
  const target: ActivityEventTarget = {
    addEventListener(type, listener, options) {
      expect(options).toEqual({ capture: true, passive: true });
      let set = listeners.get(type);
      if (set === undefined) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
  };
  return {
    target,
    dispatch(type: string) {
      for (const listener of [...(listeners.get(type) ?? [])]) listener();
    },
    count: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
  };
}

/** A clock and one-shot timers advanced by hand. */
function fakeClock() {
  let time = 0;
  let next = 1;
  const tasks = new Map<number, { at: number; run: () => void }>();
  const timers: ActivityTimers = {
    setTimeout(run, ms) {
      const id = next++;
      tasks.set(id, { at: time + ms, run });
      return id;
    },
    clearTimeout(handle) {
      tasks.delete(handle as number);
    },
  };
  function advance(ms: number): void {
    const end = time + ms;
    for (;;) {
      const due = [...tasks.entries()]
        .filter(([, task]) => task.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (due === undefined) break;
      tasks.delete(due[0]);
      time = due[1].at;
      due[1].run();
    }
    time = end;
  }
  return { timers, advance, now: () => time, pending: () => tasks.size };
}

/** A fetch that records the requests and answers each with `status`. */
function fakeFetch(status: () => number) {
  const requests: { url: string; init: FetchInit | undefined }[] = [];
  const fetch = async (url: string, init?: FetchInit): Promise<ResponseLike> => {
    requests.push({ url, init });
    const code = status();
    return {
      ok: code >= 200 && code < 300,
      status: code,
      headers: { get: () => null },
      json: async () => undefined,
      text: async () => "",
    };
  };
  return { fetch, requests };
}

function setup(status: () => number = () => 204) {
  const doc = fakeTarget();
  const clock = fakeClock();
  const http = fakeFetch(status);
  const warnings: string[] = [];
  const logger = { warn: (message: string) => warnings.push(message) };
  const client = createBackendClient({
    baseUrl: BASE,
    fetch: http.fetch,
    WebSocket: class {} as never,
    logger,
  });
  const reporter = startActivityReporter({
    target: doc.target,
    client,
    timers: clock.timers,
    now: clock.now,
    logger,
  });
  return { doc, clock, http, client, reporter, warnings };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("startActivityReporter", () => {
  it("listens for every activity event type at the target", () => {
    const { doc } = setup();
    expect(doc.count()).toBe(ACTIVITY_EVENT_TYPES.length);
  });

  it("posts one report with no body at once at the first input", async () => {
    const { doc, http } = setup();
    doc.dispatch("keydown");
    await flush();
    expect(http.requests).toHaveLength(1);
    const [request] = http.requests;
    expect(request?.url).toBe(new URL(ACCESS_ROUTES.activity, BASE).toString());
    expect(request?.init?.method).toBe("POST");
    expect(request?.init?.body).toBeUndefined();
    expect(request?.init?.credentials).toBe("same-origin");
  });

  it("sends one report 60 seconds after the last for a burst of input within the minute", async () => {
    const { doc, clock, http } = setup();
    doc.dispatch("pointerdown");
    for (let i = 0; i < 50; i++) {
      clock.advance(500);
      doc.dispatch("pointermove");
    }
    clock.advance(1_000);
    doc.dispatch("wheel");
    await flush();
    expect(http.requests).toHaveLength(1);
    expect(clock.pending()).toBe(1);
    clock.advance(MINUTE - clock.now() - 1);
    await flush();
    expect(http.requests).toHaveLength(1);
    clock.advance(1);
    await flush();
    expect(http.requests).toHaveLength(2);
    expect(clock.pending()).toBe(0);
  });

  it("sends nothing without input", async () => {
    const { clock, http } = setup();
    clock.advance(10 * MINUTE);
    await flush();
    expect(http.requests).toHaveLength(0);
  });

  it("stops listening and drops the scheduled report at stop", async () => {
    const { doc, clock, http, reporter } = setup();
    doc.dispatch("keydown");
    clock.advance(1_000);
    doc.dispatch("keydown");
    reporter.stop();
    expect(doc.count()).toBe(0);
    expect(clock.pending()).toBe(0);
    clock.advance(MINUTE);
    doc.dispatch("keydown");
    await flush();
    expect(http.requests).toHaveLength(1);
  });

  it("ends the Session in the transport at a 401 and stops reporting", async () => {
    const { doc, clock, http, client, warnings } = setup(() => 401);
    let ended = 0;
    client.onSessionEnded(() => {
      ended++;
    });
    doc.dispatch("keydown");
    await flush();
    expect(ended).toBe(1);
    expect(doc.count()).toBe(0);
    expect(warnings).toEqual([]);
    clock.advance(2 * MINUTE);
    doc.dispatch("keydown");
    await flush();
    expect(http.requests).toHaveLength(1);
  });

  it("logs another failed report by status and keeps reporting", async () => {
    let status = 503;
    const { doc, clock, http, warnings } = setup(() => status);
    doc.dispatch("keydown");
    await flush();
    expect(warnings).toEqual(["A User activity report failed."]);
    status = 204;
    clock.advance(MINUTE);
    doc.dispatch("keydown");
    await flush();
    expect(http.requests).toHaveLength(2);
  });
});
