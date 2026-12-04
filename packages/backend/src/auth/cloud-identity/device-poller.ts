// The DevicePoller (keyless-connections design.md, design choice 2; Req 2.3, 2.4, 3.6).
//
// On a `device` step the Cloud_Identity routes keep the flow state with the pending Cloud_Sign_In
// and hand the pending identifier to the DevicePoller, which asks the flow's `poll` once per
// interval whether the User approved the sign-in at the provider. The backend polls, not the
// browser, so the device code and the client secret never leave the backend.
//
// Each `poll` answer goes through `nextPoll`, a pure function: another `device` step waits again,
// with the interval that the flow answered where it is longer (the flow adds 5 seconds after a
// `SlowDownException`), and every other step ends the polling and goes to the injected
// `applyStep`, the same step handling as the routes. The polling stops without a step at the
// approval's `expiresAt` or at the 10 minutes of the pending store, whichever comes first, when
// the store no longer finds the pending Cloud_Sign_In (dropped, taken, or its Session ended), at
// `stop`, at `endSession`, and at `stopAll`. No poll starts at or after that deadline.
//
// The poller logs nothing: the flow state holds secrets, and the pending identifier is a bearer
// value of the Session.
import type { Clock, Timers } from "../../adapters/runtime.js";
import {
  type CloudSignInContext,
  type CloudSignInFlow,
  type CloudSignInStep,
  PENDING_CLOUD_SIGN_IN_TTL_MS,
  type PendingCloudSignIn,
  type PendingCloudSignInStore,
} from "./flow.js";
import type { SessionKey } from "./vault.js";

// ---------------------------------------------------------------------------------------------
// The pure polling rule
// ---------------------------------------------------------------------------------------------

/** Where the polling of one pending Cloud_Sign_In stands. */
export interface DevicePollState {
  /** The current wait between two polls, in milliseconds. */
  readonly intervalMs: number;
  /**
   * The time from which no poll starts, in epoch milliseconds: the earlier of the approval's
   * `expiresAt` and the end of the pending Cloud_Sign_In's 10 minutes.
   */
  readonly deadline: number;
}

/** One answer of `poll`, with the time at which it arrived. */
export interface DevicePollAnswer {
  readonly step: CloudSignInStep;
  /** When the answer arrived, in epoch milliseconds. */
  readonly at: number;
}

/** What the poller does next. */
export type NextPoll =
  /** Poll again after `delayMs`, from `state`. */
  | { readonly kind: "wait"; readonly delayMs: number; readonly state: DevicePollState }
  /** The polling ends with `step`, which goes to `applyStep`. */
  | { readonly kind: "end"; readonly step: Exclude<CloudSignInStep, { kind: "device" }> }
  /** The polling ends without a step: the deadline comes before the next poll. */
  | { readonly kind: "expired" };

/** The first poll of a `device` step: it too waits the interval, unless the deadline is nearer. */
export function firstPoll(
  device: { readonly intervalMs: number; readonly expiresAt: number },
  createdAt: number,
  now: number,
): Extract<NextPoll, { kind: "wait" | "expired" }> {
  const state: DevicePollState = {
    intervalMs: Math.max(0, device.intervalMs),
    deadline: Math.min(device.expiresAt, createdAt + PENDING_CLOUD_SIGN_IN_TTL_MS),
  };
  return now + state.intervalMs < state.deadline
    ? { kind: "wait", delayMs: state.intervalMs, state }
    : { kind: "expired" };
}

/**
 * The step after one `poll` answer. A `device` answer waits again, with the longer of the current
 * interval and the answered one, and never past the deadline: where the approval's new
 * `expiresAt` is earlier, the deadline moves to it. Any other answer ends the polling with it.
 */
export function nextPoll(state: DevicePollState, answer: DevicePollAnswer): NextPoll {
  const { step } = answer;
  if (step.kind !== "device") return { kind: "end", step };
  const next: DevicePollState = {
    intervalMs: Math.max(state.intervalMs, step.intervalMs),
    deadline: Math.min(state.deadline, step.expiresAt),
  };
  return answer.at + next.intervalMs < next.deadline
    ? { kind: "wait", delayMs: next.intervalMs, state: next }
    : { kind: "expired" };
}

// ---------------------------------------------------------------------------------------------
// The poller
// ---------------------------------------------------------------------------------------------

/** The failed step that a `poll` which throws ends with; the error itself is not shown. */
export const DEVICE_POLL_FAILED_REASON =
  "The sign-in at the provider could not be completed. Start the sign-in again.";

/** What the poller needs to call `poll` for a pending Cloud_Sign_In. */
export interface DevicePollTarget {
  readonly flow: CloudSignInFlow;
  readonly ctx: CloudSignInContext;
}

export interface DevicePollerOptions {
  readonly clock: Clock;
  readonly timers: Timers;
  /** The store that holds the pending Cloud_Sign_Ins and their `device` steps. */
  readonly pendingSignIns: PendingCloudSignInStore;
  /**
   * The flow and the context of a pending Cloud_Sign_In of the Session, or none where the Session,
   * the Cloud_Connection, the draft, or the flow is gone, which stops the polling.
   */
  readonly prepare: (
    sessionKey: SessionKey,
    pending: PendingCloudSignIn,
  ) => DevicePollTarget | undefined | Promise<DevicePollTarget | undefined>;
  /** Applies a step that ends the polling, as the routes apply steps, without an HTTP reply. */
  readonly applyStep: (
    sessionKey: SessionKey,
    pending: PendingCloudSignIn,
    step: Exclude<CloudSignInStep, { kind: "device" }>,
  ) => void | Promise<void>;
  /** Receives an error of `prepare` or `applyStep`, which the poller otherwise drops. */
  readonly onError?: (error: unknown) => void;
}

interface Polling {
  readonly sessionKey: SessionKey;
  state: DevicePollState;
  cancel: (() => void) | undefined;
}

/** Polls each pending Cloud_Sign_In in the `device` stage on the injected timers. */
export class DevicePoller {
  readonly #options: DevicePollerOptions;
  /** By pending identifier. Each `start` puts a new object, so an older poll sees it is stale. */
  readonly #polling = new Map<string, Polling>();

  constructor(options: DevicePollerOptions) {
    this.#options = options;
  }

  /** The number of pending Cloud_Sign_Ins being polled. */
  get size(): number {
    return this.#polling.size;
  }

  /** Whether the pending Cloud_Sign_In `pendingId` is being polled. */
  isPolling(pendingId: string): boolean {
    return this.#polling.has(pendingId);
  }

  /**
   * Starts polling the Session's pending Cloud_Sign_In `pendingId`, from the `device` step that the
   * store keeps for it; a polling of it that runs already starts over. Returns false, and polls
   * nothing, where the store finds no such pending Cloud_Sign_In in the `device` stage or its
   * deadline has come.
   */
  start(sessionKey: SessionKey, pendingId: string): boolean {
    this.stop(pendingId);
    const pending = this.#options.pendingSignIns.find(sessionKey, pendingId);
    if (pending?.device === undefined) return false;
    const first = firstPoll(pending.device, pending.createdAt, this.#options.clock.now());
    if (first.kind === "expired") return false;
    const polling: Polling = { sessionKey, state: first.state, cancel: undefined };
    this.#polling.set(pendingId, polling);
    this.#schedule(pendingId, polling, first.delayMs);
    return true;
  }

  /** Stops polling the pending Cloud_Sign_In `pendingId`; an answer still on its way is ignored. */
  stop(pendingId: string): void {
    const polling = this.#polling.get(pendingId);
    if (polling === undefined) return;
    polling.cancel?.();
    this.#polling.delete(pendingId);
  }

  /** Stops polling every pending Cloud_Sign_In of an ended Session. */
  endSession(sessionKey: SessionKey): void {
    for (const [pendingId, polling] of this.#polling) {
      if (polling.sessionKey === sessionKey) this.stop(pendingId);
    }
  }

  /** Stops every polling, at shutdown. */
  stopAll(): void {
    for (const pendingId of [...this.#polling.keys()]) this.stop(pendingId);
  }

  #isCurrent(pendingId: string, polling: Polling): boolean {
    return this.#polling.get(pendingId) === polling;
  }

  #schedule(pendingId: string, polling: Polling, delayMs: number): void {
    polling.cancel = this.#options.timers.setTimeout(() => {
      polling.cancel = undefined;
      void this.#pollOnce(pendingId, polling);
    }, delayMs);
  }

  async #pollOnce(pendingId: string, polling: Polling): Promise<void> {
    const { clock, pendingSignIns } = this.#options;
    try {
      if (!this.#isCurrent(pendingId, polling)) return;
      if (clock.now() >= polling.state.deadline) {
        this.stop(pendingId);
        return;
      }
      const pending = pendingSignIns.find(polling.sessionKey, pendingId);
      if (pending?.device === undefined) {
        this.stop(pendingId);
        return;
      }
      const target = await this.#options.prepare(polling.sessionKey, pending);
      if (!this.#isCurrent(pendingId, polling)) return;
      if (target?.flow.poll === undefined) {
        this.stop(pendingId);
        return;
      }
      let step: CloudSignInStep;
      try {
        step = await target.flow.poll(target.ctx, pending.flowState);
      } catch {
        step = { kind: "failed", reason: DEVICE_POLL_FAILED_REASON };
      }
      if (!this.#isCurrent(pendingId, polling)) return;
      // The store may have dropped the pending Cloud_Sign_In while the provider answered.
      const current = pendingSignIns.find(polling.sessionKey, pendingId);
      if (current === undefined) {
        this.stop(pendingId);
        return;
      }
      const next = nextPoll(polling.state, { step, at: clock.now() });
      if (next.kind === "wait" && step.kind === "device") {
        pendingSignIns.update(polling.sessionKey, pendingId, step.flowState, {
          userCode: step.userCode,
          intervalMs: next.state.intervalMs,
          expiresAt: step.expiresAt,
        });
        polling.state = next.state;
        this.#schedule(pendingId, polling, next.delayMs);
        return;
      }
      this.stop(pendingId);
      if (next.kind === "end") {
        await this.#options.applyStep(polling.sessionKey, current, next.step);
      }
    } catch (error) {
      if (this.#isCurrent(pendingId, polling)) this.stop(pendingId);
      this.#options.onError?.(error);
    }
  }
}
