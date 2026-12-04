// Property 3: Device grant polling (keyless-connections design.md; Req 2.3, 2.4, 3.6).
//
// The DevicePoller runs on a fake clock against a fake flow that answers as the AWS device grant
// does: each `poll` is one `CreateToken`, which takes the next answer of the scenario. A pending
// answer returns the `device` step again, a slow-down answer returns it with 5 seconds more on the
// interval (the AWS flow adds them, the poller takes the longer interval), a token ends connected
// or at the choice of role, a denial ends failed as cancelled, an expiry ends failed with the
// message to start again, and an exhausted scenario keeps answering pending.
//
// **Validates: Requirements 2.3, 2.4, 3.6**
import type { ConnectionId } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbDeviceScenario,
  type DeviceAnswer,
  type DeviceScenario,
  PENDING_LIFE_SECONDS,
} from "../../../test/support/arb/keyless.js";
import { FakeTime } from "../../../test/support/fake-runtime.js";
import type { SessionKey } from "../session-store.js";
import { DevicePoller } from "./device-poller.js";
import {
  type CloudSignInContext,
  type CloudSignInFlow,
  type CloudSignInStep,
  PendingCloudSignInStore,
} from "./flow.js";
import type { VaultConnectedStep } from "./vault.js";

const SESSION = "session-a" as SessionKey;
const CONNECTION = "aws-1" as ConnectionId;
const START = 1_700_000_000_000;
const SLOW_DOWN_MS = 5_000;
const CANCELLED = "The sign-in at AWS IAM Identity Center was cancelled.";
const START_AGAIN = "The approval at AWS IAM Identity Center expired. Start the sign-in again.";

type EndStep = Exclude<CloudSignInStep, { kind: "device" }>;

interface FlowState {
  readonly intervalMs: number;
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function endStepFor(answer: DeviceAnswer, severalRoles: boolean): EndStep | undefined {
  switch (answer.kind) {
    case "token":
      return severalRoles
        ? {
            kind: "choose",
            choices: [
              { id: "111122223333/ReadOnly", label: "ReadOnly" },
              { id: "111122223333/Operator", label: "Operator" },
            ],
            flowState: { token: "access-token" },
          }
        : {
            kind: "connected",
            identityName: "ReadOnly in AWS account 111122223333",
            credentials: { accessToken: "token" } as unknown as VaultConnectedStep["credentials"],
            renewable: answer.refreshToken,
          };
    case "access-denied":
      return { kind: "failed", reason: CANCELLED };
    case "expired":
      return { kind: "failed", reason: START_AGAIN };
    default:
      return undefined;
  }
}

/** The polls that the scenario must see: their times, and the step that ends it, if any. */
function expected(scenario: DeviceScenario, severalRoles: boolean) {
  const deadline = START + Math.min(scenario.expiresInSeconds, PENDING_LIFE_SECONDS) * 1_000;
  const times: number[] = [];
  const intervals: number[] = [];
  let interval = scenario.intervalSeconds * 1_000;
  let t = START;
  for (let index = 0; ; index += 1) {
    t += interval;
    if (t >= deadline) return { times, intervals, deadline, end: undefined };
    times.push(t);
    intervals.push(interval);
    const answer = scenario.answers[index] ?? { kind: "pending" };
    const end = endStepFor(answer, severalRoles);
    if (end !== undefined) return { times, intervals, deadline, end };
    if (answer.kind === "slow-down") interval += SLOW_DOWN_MS;
  }
}

async function run(scenario: DeviceScenario, severalRoles: boolean) {
  const time = new FakeTime(START);
  const store = new PendingCloudSignInStore({ clock: time });
  const expiresAt = START + scenario.expiresInSeconds * 1_000;
  const deviceStep = (intervalMs: number): CloudSignInStep => ({
    kind: "device",
    url: "https://device.example/approve",
    userCode: "ABCD-EFGH",
    intervalMs,
    expiresAt,
    flowState: { intervalMs } satisfies FlowState,
  });

  const createTokenAt: number[] = [];
  let index = 0;
  const flow = {
    poll: async (_ctx: CloudSignInContext, flowState: unknown): Promise<CloudSignInStep> => {
      createTokenAt.push(time.now());
      const { intervalMs } = flowState as FlowState;
      const answer = scenario.answers[index] ?? { kind: "pending" };
      index += 1;
      const end = endStepFor(answer, severalRoles);
      if (end !== undefined) return end;
      return deviceStep(answer.kind === "slow-down" ? intervalMs + SLOW_DOWN_MS : intervalMs);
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

  const pending = store.open(SESSION, CONNECTION);
  const intervalMs = scenario.intervalSeconds * 1_000;
  store.update(SESSION, pending.id, { intervalMs } satisfies FlowState, {
    userCode: "ABCD-EFGH",
    intervalMs,
    expiresAt,
  });
  poller.start(SESSION, pending.id);

  // Every interval, expiry, and added wait is a whole number of seconds.
  for (let s = 0; s <= PENDING_LIFE_SECONDS + 1; s += 1) {
    time.advance(1_000);
    await settle();
  }
  return { createTokenAt, applied, poller, pendingId: pending.id, time };
}

describe("Property 3: Device grant polling", () => {
  it("waits the current interval, adds 5 s on slow-down, and ends as the answers say", async () => {
    await fc.assert(
      fc.asyncProperty(arbDeviceScenario, fc.boolean(), async (scenario, severalRoles) => {
        const want = expected(scenario, severalRoles);
        const { createTokenAt, applied, poller, pendingId, time } = await run(
          scenario,
          severalRoles,
        );

        // Each CreateToken comes at least the current interval after the previous one (or the
        // start), with 5 seconds more after each slow-down, and none at or after min(e, 600) s.
        let previous = START;
        createTokenAt.forEach((at, i) => {
          expect(at - previous).toBeGreaterThanOrEqual(want.intervals[i] ?? 0);
          expect(at).toBeLessThan(want.deadline);
          previous = at;
        });
        // Pending and slow-down answers continue the polling up to the deadline.
        expect(createTokenAt).toEqual(want.times);
        // A token ends connected or at the choice of role, a denial as cancelled, an expiry with
        // the message to start again, and the deadline without a step.
        expect(applied).toEqual(want.end === undefined ? [] : [want.end]);
        expect(poller.isPolling(pendingId)).toBe(false);
        expect(time.pendingTimers()).toBe(0);
      }),
      { numRuns: 100 },
    );
  }, 120_000);
});
