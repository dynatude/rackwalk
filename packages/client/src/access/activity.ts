// The User activity reports of the Rackwalk_Client (access-and-audit design choice 6; Req 1.12).
//
// The Auth_Service ends a Session that sends no User activity report within the
// Session_Idle_Timeout (Req 1.7), so the Rackwalk_Client reports keyboard and pointer input,
// including walking in the Hall_View, which is keyboard input. A report is
// `POST /api/session/activity` with no body; the Auth_Service takes the time at which it receives
// the report. Other traffic, such as the State_Sync socket, is not a report.
//
// The pure `nextReport(state, event)` decides when to report:
// - an input while a report is scheduled changes nothing: the scheduled report covers it;
// - an input with no report sent yet, or none in the last 60 seconds, sends a report at once;
// - any other input schedules one report at the time of the last report plus 60 seconds;
// - a timer at or after the scheduled time sends the scheduled report; an early timer is set
//   again for the scheduled time, and a timer with nothing scheduled does nothing.
// So every input is followed by a report within 60 seconds, and no two reports are closer than
// 60 seconds, as long as the event times do not decrease. The shell reads a monotonic clock
// (`performance.now`) for that reason.
//
// The shell `startActivityReporter` listens at the document, in the capture phase and passive, for
// `keydown`, `pointerdown`, `pointermove`, and `wheel`, so a handler of the Hall_View that stops
// propagation does not hide the input. While a report is scheduled, an input returns at once with
// no allocation, which is the common case for `pointermove`. The report goes through
// `BackendClient.post`, so a 401 reaches the transport's ended-Session handling
// (`onSessionEnded`, design choice 17); the reporter then stops. A report that fails otherwise is
// logged by HTTP status only and not retried: the next input after the 60 seconds reports again.
import { ACCESS_ROUTES } from "@rackwalk/contract";
import {
  type BackendClient,
  BackendHttpError,
  type TransportLogger,
} from "../transport/backend-client.js";

// ---------------------------------------------------------------------------------------------
// The pure schedule
// ---------------------------------------------------------------------------------------------

/** The shortest time between two User activity reports, and the longest from input to report. */
export const ACTIVITY_REPORT_INTERVAL_MS = 60_000;

/** The document events that count as User activity (design choice 6). */
export const ACTIVITY_EVENT_TYPES = ["keydown", "pointerdown", "pointermove", "wheel"] as const;

/** The schedule's state. Times are in the clock of the events, in milliseconds. */
export interface ActivityState {
  /** When the last report was sent, or null before the first one. */
  readonly lastReportAt: number | null;
  /** When the scheduled report is due, or null where none is scheduled. */
  readonly scheduledAt: number | null;
}

/** An input of the User, or the firing of the timer that the schedule asked for. */
export type ActivityEvent =
  | { readonly kind: "input"; readonly at: number }
  | { readonly kind: "timer"; readonly at: number };

/** What the shell does after one event. */
export interface ActivityStep {
  readonly state: ActivityState;
  /** Send one report now. */
  readonly sendNow: boolean;
  /** Set the timer to fire at this time, replacing any timer; null leaves the timer alone. */
  readonly schedule: number | null;
}

/** The state before the first event of a Session. */
export const INITIAL_ACTIVITY_STATE: ActivityState = Object.freeze({
  lastReportAt: null,
  scheduledAt: null,
});

/** The next step of the activity-report schedule (file header). Pure. */
export function nextReport(state: ActivityState, event: ActivityEvent): ActivityStep {
  if (event.kind === "timer") {
    if (state.scheduledAt === null) {
      return { state, sendNow: false, schedule: null };
    }
    if (event.at < state.scheduledAt) {
      return { state, sendNow: false, schedule: state.scheduledAt };
    }
    return { state: { lastReportAt: event.at, scheduledAt: null }, sendNow: true, schedule: null };
  }
  if (state.scheduledAt !== null) {
    return { state, sendNow: false, schedule: null };
  }
  if (state.lastReportAt === null || event.at - state.lastReportAt >= ACTIVITY_REPORT_INTERVAL_MS) {
    return { state: { lastReportAt: event.at, scheduledAt: null }, sendNow: true, schedule: null };
  }
  const scheduledAt = state.lastReportAt + ACTIVITY_REPORT_INTERVAL_MS;
  return {
    state: { lastReportAt: state.lastReportAt, scheduledAt },
    sendNow: false,
    schedule: scheduledAt,
  };
}

// ---------------------------------------------------------------------------------------------
// The shell
// ---------------------------------------------------------------------------------------------

/** The listener options of the activity listeners. */
const LISTENER_OPTIONS = Object.freeze({ capture: true, passive: true });

/** The part of the document that the reporter listens at; the browser's `document` satisfies it. */
export interface ActivityEventTarget {
  addEventListener(
    type: string,
    listener: () => void,
    options: { capture: boolean; passive: boolean },
  ): void;
  removeEventListener(type: string, listener: () => void, options: { capture: boolean }): void;
}

/** The timer functions that the reporter uses; the browser's globals satisfy them. */
export interface ActivityTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface ActivityReporterDeps {
  /** Where input is heard, such as `document`. */
  readonly target: ActivityEventTarget;
  /** The transport; a 401 from `post` ends the Session through `onSessionEnded`. */
  readonly client: Pick<BackendClient, "post" | "onSessionEnded">;
  readonly timers: ActivityTimers;
  /** A clock that does not go back, in milliseconds; `performance.now` unless a test injects one. */
  readonly now?: () => number;
  readonly logger?: TransportLogger;
}

export interface ActivityReporter {
  /** Removes the listeners and the timer. No report is sent after this. */
  stop(): void;
}

/** Starts reporting User activity to the Auth_Service (file header). */
export function startActivityReporter(deps: ActivityReporterDeps): ActivityReporter {
  const { target, client, timers, logger } = deps;
  const now = deps.now ?? (() => performance.now());
  let state: ActivityState = INITIAL_ACTIVITY_STATE;
  let timerHandle: unknown;
  let stopped = false;
  let removeSessionEnded: () => void = () => {};

  function send(): void {
    client.post(ACCESS_ROUTES.activity).catch((error: unknown) => {
      // A 401 has already ended the Session in the transport, which stops this reporter.
      if (error instanceof BackendHttpError) {
        if (error.status !== 401) {
          logger?.warn("A User activity report failed.", { status: error.status });
        }
      } else {
        logger?.warn("A User activity report could not reach Rackwalk.");
      }
    });
  }

  function clearTimer(): void {
    if (timerHandle !== undefined) {
      timers.clearTimeout(timerHandle);
      timerHandle = undefined;
    }
  }

  function apply(event: ActivityEvent): void {
    const step = nextReport(state, event);
    state = step.state;
    if (step.schedule !== null) {
      clearTimer();
      timerHandle = timers.setTimeout(onTimer, Math.max(0, step.schedule - now()));
    } else if (state.scheduledAt === null) {
      clearTimer();
    }
    if (step.sendNow) {
      send();
    }
  }

  function onTimer(): void {
    timerHandle = undefined;
    if (!stopped) {
      apply({ kind: "timer", at: now() });
    }
  }

  function onInput(): void {
    // While a report is scheduled, `nextReport` leaves everything unchanged for an input, so the
    // listener returns before it allocates the event.
    if (stopped || state.scheduledAt !== null) {
      return;
    }
    apply({ kind: "input", at: now() });
  }

  for (const type of ACTIVITY_EVENT_TYPES) {
    target.addEventListener(type, onInput, LISTENER_OPTIONS);
  }

  function stop(): void {
    if (stopped) {
      return;
    }
    stopped = true;
    for (const type of ACTIVITY_EVENT_TYPES) {
      target.removeEventListener(type, onInput, LISTENER_OPTIONS);
    }
    clearTimer();
    removeSessionEnded();
  }

  // `onSessionEnded` calls `stop` at once where the Session has already ended.
  removeSessionEnded = client.onSessionEnded(stop);

  return { stop };
}
