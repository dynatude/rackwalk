// Unit tests of the read gate (tasks.md, task 13.5; Req 6.2) on a fake clock and fake timers.
// Task 13.8 adds the broader tests of the pause and its resumption.
import type {
  AdapterResult,
  AuthResult,
  CapabilitySet,
  CloudAdapter,
  CloudSignInDescriptor,
  ItemKey,
  RawInventory,
  ReadResult,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { FakeTime } from "../../test/support/fake-runtime.js";
import { DEFAULT_RATE_LIMIT_PAUSE_MS, gateReads, pauseLengthOf } from "./read-gate.js";

const START = 1_000_000;

const INVENTORY: RawInventory = {
  order: { basis: "sequence", value: 1 },
  regions: [],
  availabilityZones: [],
  entities: [],
  components: [],
  links: [],
  fallbackResources: [],
  incompleteReads: [],
};

const OK: AdapterResult<RawInventory> = { outcome: "ok", value: INVENTORY };

function rateLimited(retryPeriod?: number): AdapterResult<never> {
  return {
    outcome: "rate-limited",
    problem: "Too many requests",
    ...(retryPeriod !== undefined ? { retryPeriod } : {}),
  };
}

/**
 * A Cloud_Adapter that answers each read with the next scripted answer, else success, and counts
 * the requests that reach it. `operate` stands for an Operation, which vm-operations adds.
 */
class ScriptedAdapter implements CloudAdapter {
  readonly capabilitySet: CapabilitySet = [];
  readonly cloudSignIn: CloudSignInDescriptor = { method: "provider", displayName: "Scripted" };
  readonly inventoryAnswers: AdapterResult<RawInventory>[] = [];
  readonly authAnswers: AuthResult[] = [];
  inventoryRequests = 0;
  readOneRequests = 0;
  authRequests = 0;
  readonly #operationResult = "operation-done";

  retrieveInventory(): Promise<AdapterResult<RawInventory>> {
    this.inventoryRequests += 1;
    return Promise.resolve(this.inventoryAnswers.shift() ?? OK);
  }

  readOne(key: ItemKey): Promise<AdapterResult<ReadResult>> {
    this.readOneRequests += 1;
    return Promise.resolve({
      outcome: "ok",
      value: { result: "not-found", key, order: { basis: "sequence", value: 1 } },
    });
  }

  authenticate(): Promise<AuthResult> {
    this.authRequests += 1;
    return Promise.resolve(this.authAnswers.shift() ?? { outcome: "ok" });
  }

  operate(): Promise<string> {
    return Promise.resolve(this.#operationResult);
  }
}

/** Lets every settled promise run its continuations. */
function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** Tracks whether a promise has settled, and with what. */
function track<T>(promise: Promise<T>): { settled: () => boolean; value: () => T | undefined } {
  let done = false;
  let result: T | undefined;
  void promise.then((value) => {
    done = true;
    result = value;
  });
  return { settled: () => done, value: () => result };
}

function setup() {
  const time = new FakeTime(START);
  const inner = new ScriptedAdapter();
  const { adapter, gate } = gateReads(inner, { clock: time, timers: time });
  return { time, inner, adapter, gate };
}

describe("gateReads", () => {
  it("passes reads through while no rate-limit response has come", async () => {
    const { inner, adapter, gate } = setup();
    expect(await adapter.retrieveInventory()).toEqual(OK);
    expect(inner.inventoryRequests).toBe(1);
    expect(gate.pausedUntil()).toBeUndefined();
  });

  it("returns the rate-limit response unchanged and holds later reads for the retry period (Req 6.2)", async () => {
    const { time, inner, adapter, gate } = setup();
    inner.inventoryAnswers.push(rateLimited(5_000));

    expect(await adapter.retrieveInventory()).toEqual(rateLimited(5_000));
    expect(inner.inventoryRequests).toBe(1);
    expect(gate.pausedUntil()).toBe(START + 5_000);

    const held = track(adapter.retrieveInventory());
    const heldOne = track(adapter.readOne("c:item" as ItemKey));
    await flush();
    expect(held.settled()).toBe(false);
    expect(heldOne.settled()).toBe(false);
    expect(gate.heldReads()).toBe(2);
    expect(inner.inventoryRequests).toBe(1);
    expect(inner.readOneRequests).toBe(0);

    time.advance(4_999);
    await flush();
    expect(held.settled()).toBe(false);

    time.advance(1);
    await flush();
    expect(held.value()).toEqual(OK);
    expect(heldOne.value()?.outcome).toBe("ok");
    expect(inner.inventoryRequests).toBe(2);
    expect(inner.readOneRequests).toBe(1);
    expect(gate.pausedUntil()).toBeUndefined();
    expect(gate.heldReads()).toBe(0);
  });

  it("pauses for 10 seconds where the provider indicates no retry period (Req 6.2)", async () => {
    const { time, inner, adapter, gate } = setup();
    inner.inventoryAnswers.push(rateLimited());
    await adapter.retrieveInventory();
    expect(gate.pausedUntil()).toBe(START + DEFAULT_RATE_LIMIT_PAUSE_MS);

    const held = track(adapter.retrieveInventory());
    time.advance(DEFAULT_RATE_LIMIT_PAUSE_MS - 1);
    await flush();
    expect(held.settled()).toBe(false);
    time.advance(1);
    await flush();
    expect(held.settled()).toBe(true);
  });

  it("extends a pause with a later end and never shortens it", async () => {
    const { time, inner, adapter, gate } = setup();
    inner.inventoryAnswers.push(rateLimited(5_000), rateLimited(1_000), rateLimited(20_000));
    const first = adapter.retrieveInventory();
    const second = adapter.retrieveInventory();
    await Promise.all([first, second]);
    expect(gate.pausedUntil()).toBe(START + 5_000);

    time.advance(5_000);
    const third = track(adapter.retrieveInventory());
    await flush();
    expect(third.value()).toEqual(rateLimited(20_000));
    expect(gate.pausedUntil()).toBe(START + 25_000);
  });

  it("does not hold authenticate, but a rate-limited authentication pauses the reads", async () => {
    const { time, inner, adapter, gate } = setup();
    inner.authAnswers.push(rateLimited(3_000));
    expect(await adapter.authenticate()).toEqual(rateLimited(3_000));
    expect(gate.pausedUntil()).toBe(START + 3_000);

    expect(await adapter.authenticate()).toEqual({ outcome: "ok" });
    expect(inner.authRequests).toBe(2);

    const held = track(adapter.retrieveInventory());
    await flush();
    expect(held.settled()).toBe(false);
    time.advance(3_000);
    await flush();
    expect(held.settled()).toBe(true);
  });

  it("passes every other member through, also while the reads are paused", async () => {
    const { inner, adapter } = setup();
    inner.inventoryAnswers.push(rateLimited());
    await adapter.retrieveInventory();

    expect(adapter.capabilitySet).toBe(inner.capabilitySet);
    expect(adapter.cloudSignIn).toBe(inner.cloudSignIn);
    // An adapter without Change_Events stays without them.
    expect("subscribeChangeEvents" in adapter).toBe(false);
    // An Operation is never held back, and a method reaches the adapter's private state.
    expect(await adapter.operate()).toBe("operation-done");
    expect(adapter.operate).toBe(adapter.operate);
  });
});

describe("pauseLengthOf", () => {
  it("takes a period of 0 or more and 10 seconds for none or one that is not a number of 0 or more", () => {
    expect(pauseLengthOf(2_500)).toBe(2_500);
    expect(pauseLengthOf(0)).toBe(0);
    expect(pauseLengthOf(undefined)).toBe(DEFAULT_RATE_LIMIT_PAUSE_MS);
    expect(pauseLengthOf(-1)).toBe(DEFAULT_RATE_LIMIT_PAUSE_MS);
    expect(pauseLengthOf(Number.NaN)).toBe(DEFAULT_RATE_LIMIT_PAUSE_MS);
  });
});
