// Operations integration test (vm-operations tasks.md, task 7.4; Req 1.1, 3.17, 5.4, 5.17, 5.18,
// 5.22, 5.25). The whole backend runs in-process through `createSignedInBackend`, with the
// Compute_Extension and the fixture Extension, on a fake clock with fake timers and a fake ticker,
// so the Operation_Delay, the State_Sync's grouping window, and the Operation_Timeout all run on
// fake time. A Member signs in through the real sign-in routes, connects a simulated
// Cloud_Identity, opens the State_Sync socket with the Data_Hall open, and requests Operations over
// real HTTP:
// - Power_On, Reboot, Fixture_Isolate on a Fixture_Interface Component, and Enter_Maintenance on a
//   Simulated_Adapter with an Operation_Delay of 2 seconds: each is in the hall data with its
//   pending value while active (Req 3.17, 5.17), completes after the Operation_Delay (Req 1.1),
//   succeeds from the refreshed state (Req 5.4) or, for the self-loop Reboot, from the completion
//   report (Req 5.18), and its terminal status reaches the Session's socket (Req 5.22);
// - an Operation on a Simulated_Adapter with Operation_Failure_Percentage 100 fails with
//   Provider_Error and leaves the target's state as it was (Req 1.1);
// - a restart on the same SQLite file loads a stored Submitted Operation, tracks it as In_Progress
//   with the Operation_Timeout counted from the restart, and brings it to Timed_Out without
//   submitting it again (Req 5.25).
// HTTP and the socket run on real time; the test waits on real events only, never a fixed sleep.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AUTH_PATHS,
  COMPUTE_KINDS,
  type Component,
  type ConnectionId,
  type DataHallId,
  type Entity,
  type HallChange,
  isCloudSignInResultMessage,
  isOpenDataHallsAck,
  isOperationUpdateMessage,
  type LayoutAndState,
  layoutAndStatePath,
  OPEN_DATA_HALLS_MESSAGE_TYPE,
  OPERATION_ROUTES,
  type OperationName,
  type SessionOperation,
  type SessionOperationsResponse,
  STATE_SYNC_PATH,
  type StateSyncServerMessage,
} from "@rackwalk/contract";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { BackendProblem } from "../src/backend.js";
import { dataHallId } from "../src/core/keys.js";
import { computeExtension } from "../src/extensions/compute.js";
import { SqliteStorage } from "../src/storage/sqlite-storage.js";
import type { OperationRecord } from "../src/storage/storage.js";
import { type FakeTicker, type FakeTime, fakeAdapterRuntime } from "./support/fake-runtime.js";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_INTERFACE_STATES,
  FIXTURE_KINDS,
  FIXTURE_OPERATIONS,
  fixtureExtension,
} from "./support/fixture-extension.js";
import {
  createSignedInBackend,
  type SignedInBackend,
  type SignedInUser,
} from "./support/signed-in-backend.js";

/** The fake clock's time at startup: 2026-12-02T09:00:00Z. */
const START = Date.UTC(2026, 11, 2, 9, 0, 0);
const ALPHA = "alpha" as ConnectionId;
const BETA = "beta" as ConnectionId;
const MODULES = [computeExtension, fixtureExtension];
const DELAY_MS = 2_000;

const POWER_ON = "Power_On" as OperationName;
const REBOOT = "Reboot" as OperationName;
const RESUME = "Resume" as OperationName;
const ENTER_MAINTENANCE = "Enter_Maintenance" as OperationName;

const SIMULATED = {
  regionCount: 1,
  availabilityZonesPerRegion: 1,
  hostsPerAvailabilityZone: 2,
  // About one VM in ten starts Stopped, so 40 VMs hold a Stopped one for the seeds below.
  vmsPerAvailabilityZone: 40,
};

function config(
  connections: readonly { id: ConnectionId; simulated: Record<string, unknown> }[],
  extra: Record<string, unknown> = {},
) {
  return {
    // The longest Refresh_Interval, so no full refresh interleaves with the steps below.
    refreshIntervalSeconds: 300,
    storage: { sqlitePath: ":memory:" },
    extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } },
    cloudConnections: connections.map(({ id, simulated }) => ({
      id,
      name: id,
      adapterType: "simulated",
      simulated: { ...SIMULATED, ...simulated },
    })),
    ...extra,
  };
}

// ---------------------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------------------

interface Run {
  readonly signed: SignedInBackend;
  readonly url: string;
  readonly time: FakeTime;
  readonly ticker: FakeTicker;
  readonly problems: BackendProblem[];
}

const runs: SignedInBackend[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const run of runs.splice(0)) await run.backend.stop();
});

async function started(
  cfg: unknown,
  start = START,
  options: { baseDirectory?: string } = {},
): Promise<Run> {
  const { time, ticker } = fakeAdapterRuntime(start);
  const problems: BackendProblem[] = [];
  const signed = await createSignedInBackend(cfg, MODULES, time, {
    listen: { host: "127.0.0.1", port: 0 },
    timers: time,
    ticker,
    env: {},
    onProblem: (problem) => problems.push(problem),
    ...options,
  });
  runs.push(signed);
  const { url } = await signed.start();
  return { signed, url, time, ticker, problems };
}

/** Waits, on real time, until the condition holds; fails after `timeoutMs`. */
async function until(
  condition: () => boolean | Promise<boolean>,
  what: string,
  timeoutMs = 10_000,
): Promise<void> {
  const begin = Date.now();
  while (!(await condition())) {
    if (Date.now() - begin > timeoutMs) throw new Error(`Timed out waiting until ${what}.`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

async function flush(): Promise<void> {
  for (let round = 0; round < 5; round += 1) {
    await new Promise<void>((done) => setImmediate(done));
  }
}

/** Moves the fake clock in steps of at most one second, delivering Change_Events at each step. */
async function advance(run: Run, ms: number): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += 1_000) {
    run.time.advance(Math.min(1_000, ms - elapsed));
    run.ticker.tick();
    await flush();
  }
}

/** What one User's State_Sync socket received. */
interface Received {
  readonly socket: WebSocket;
  readonly updates: SessionOperation[];
  readonly changes: HallChange[];
  readonly acks: DataHallId[][];
  readonly signIns: ConnectionId[];
}

function textOf(data: WebSocket.RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.isBuffer(data) ? data.toString("utf8") : Buffer.from(data).toString("utf8");
}

async function openSocket(run: Run, user: SignedInUser): Promise<Received> {
  const before = run.signed.backend.hub.clientCount;
  const socket = new WebSocket(`${run.url.replace(/^http/, "ws")}${STATE_SYNC_PATH}`, {
    headers: user.headers,
  });
  sockets.push(socket);
  const received: Received = { socket, updates: [], changes: [], acks: [], signIns: [] };
  socket.on("message", (data) => {
    const message = JSON.parse(textOf(data)) as StateSyncServerMessage;
    if (isOperationUpdateMessage(message)) received.updates.push(message.operation);
    else if (isOpenDataHallsAck(message)) received.acks.push(message.dataHalls);
    else if (isCloudSignInResultMessage(message)) {
      if (message.connectionId !== undefined) received.signIns.push(message.connectionId);
    } else if (!("type" in message)) {
      for (const part of message.parts) {
        if (part.kind === "hall") received.changes.push(...part.changes);
      }
    }
  });
  await until(
    () => run.signed.backend.hub.clientCount === before + 1,
    "the hub registered the socket",
  );
  return received;
}

async function openHalls(received: Received, halls: DataHallId[]): Promise<void> {
  const count = received.acks.length;
  received.socket.send(JSON.stringify({ type: OPEN_DATA_HALLS_MESSAGE_TYPE, dataHalls: halls }));
  await until(() => received.acks.length > count, "the open-data-halls ack arrived");
  expect(received.acks.at(-1)).toEqual([...halls].sort());
}

/** Connects the simulated Cloud_Identity of the User for the Cloud_Connection. */
async function connectCloudIdentity(
  run: Run,
  user: SignedInUser,
  received: Received,
  connectionId: ConnectionId,
): Promise<void> {
  const path = AUTH_PATHS.cloudSignInStart.replace(":connectionId", connectionId);
  const response = await fetch(`${run.url}${path}`, {
    headers: { cookie: user.cookie },
    redirect: "manual",
  });
  expect(response.status).toBe(200);
  await response.text();
  await until(() => received.signIns.includes(connectionId), "the Cloud_Sign_In connected");
}

async function requestOperation(
  run: Run,
  user: SignedInUser,
  operation: OperationName,
  target: string,
  confirmed: boolean,
): Promise<{ status: number; body: SessionOperation }> {
  const response = await fetch(`${run.url}${OPERATION_ROUTES.operations}`, {
    method: "POST",
    headers: { ...user.headers, "content-type": "application/json" },
    body: JSON.stringify({ operation, target, ...(confirmed ? { confirmed: true } : {}) }),
  });
  return { status: response.status, body: (await response.json()) as SessionOperation };
}

async function hallData(run: Run, user: SignedInUser, hall: DataHallId): Promise<LayoutAndState> {
  const response = await fetch(`${run.url}${layoutAndStatePath(hall)}`, {
    headers: { cookie: user.cookie },
  });
  expect(response.status).toBe(200);
  return (await response.json()) as LayoutAndState;
}

/** The latest update of one Operation that the socket received. */
function latest(received: Received, id: string): SessionOperation | undefined {
  return received.updates.filter((update) => update.id === id).at(-1);
}

function world(run: Run, connectionId: ConnectionId) {
  const state = run.signed.backend.sync.state(connectionId);
  if (state === undefined) throw new Error(`no State_Sync state for ${connectionId}`);
  return state;
}

function entityOf(run: Run, connectionId: ConnectionId, key: string): Entity | undefined {
  return world(run, connectionId).inventory.entities.find((entity) => entity.key === key);
}

function componentOf(run: Run, connectionId: ConnectionId, key: string): Component | undefined {
  return world(run, connectionId).inventory.components.find((component) => component.key === key);
}

function vmsIn(run: Run, connectionId: ConnectionId, powerState: string): Entity[] {
  return world(run, connectionId).inventory.entities.filter(
    (entity) => entity.kind === COMPUTE_KINDS.vm && entity.fields.powerState === powerState,
  );
}

function hallOf(connectionId: ConnectionId, entity: Entity): DataHallId {
  return dataHallId(connectionId, entity.region);
}

/** A signed-in Member with a socket and a Cloud_Identity for each Cloud_Connection. */
async function memberOf(
  run: Run,
  connectionIds: readonly ConnectionId[],
): Promise<{ member: SignedInUser; received: Received }> {
  const member = await run.signed.signIn("Member");
  const received = await openSocket(run, member);
  for (const connectionId of connectionIds) {
    await connectCloudIdentity(run, member, received, connectionId);
  }
  await until(
    () => connectionIds.every((id) => run.signed.backend.sync.state(id) !== undefined),
    "the first refresh of every Cloud_Connection",
  );
  return { member, received };
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("Operations on the Simulated_Adapter through the routes and the State_Sync socket (task 7.4)", () => {
  it("runs Power_On, Reboot, an Extension Operation on a Component, and Enter_Maintenance to Succeeded", async () => {
    const run = await started(
      config([{ id: ALPHA, simulated: { seed: 7401, operationDelaySeconds: DELAY_MS / 1_000 } }]),
    );
    const { member, received } = await memberOf(run, [ALPHA]);

    // The targets, distinct VMs so that no Operation conflicts with another.
    const [stopped] = vmsIn(run, ALPHA, "Stopped");
    const running = vmsIn(run, ALPHA, "Running");
    const [rebootTarget] = running;
    const inventory = world(run, ALPHA).inventory;
    const iface = inventory.components.find((component) => {
      if (component.kind !== FIXTURE_KINDS.interface) return false;
      if (component.fields.connection !== FIXTURE_INTERFACE_STATES.connected) return false;
      return running.slice(1).some((vm) => vm.key === component.entityKey);
    });
    const host = inventory.entities.find(
      (entity) => entity.kind === COMPUTE_KINDS.host && entity.fields.maintenanceMode === false,
    );
    if (
      stopped === undefined ||
      rebootTarget === undefined ||
      iface === undefined ||
      host === undefined
    ) {
      throw new Error("the seed generates no Stopped VM, Running VMs, Fixture_Interface, or Host");
    }
    const hall = hallOf(ALPHA, stopped);
    await openHalls(received, [hall]);

    // Power_On: accepted as Submitted (202), In_Progress once the provider acknowledges.
    const powerOn = await requestOperation(run, member, POWER_ON, stopped.key, false);
    expect(powerOn.status).toBe(202);
    expect(powerOn.body).toMatchObject({ operation: POWER_ON, status: "Submitted" });
    const powerOnId = powerOn.body.id;
    await until(
      () => latest(received, powerOnId)?.status === "In_Progress",
      "Power_On is In_Progress",
    );
    expect(latest(received, powerOnId)?.requestId).toMatch(/^sim-\d+$/);

    // Req 5.17: in the hall data and the State_Sync updates while active, with the pending value.
    await until(
      () =>
        received.changes.some(
          (change) => change.change === "operation" && change.operation.id === powerOnId,
        ),
      "the operation change of Power_On",
    );
    const during = await hallData(run, member, hall);
    expect(during.operations).toContainEqual(
      expect.objectContaining({
        id: powerOnId,
        operation: POWER_ON,
        target: stopped.key,
        submittedBy: member.identity.displayName,
      }),
    );
    expect(during.entities.find((entity) => entity.key === stopped.key)?.fields.powerState).toBe(
      "Pending",
    );

    // Req 1.1: not complete before the Operation_Delay.
    await advance(run, DELAY_MS - 1_000);
    expect(latest(received, powerOnId)?.status).toBe("In_Progress");
    expect(entityOf(run, ALPHA, stopped.key)?.fields.powerState).toBe("Stopped");

    // Req 5.4, 5.22: after the Operation_Delay the Change_Event reports Running → Succeeded.
    await advance(run, 2_000);
    await until(
      () => latest(received, powerOnId)?.status === "Succeeded",
      "Power_On Succeeded on the socket",
    );
    expect(entityOf(run, ALPHA, stopped.key)?.fields.powerState).toBe("Running");
    // The hall change can arrive in a later State_Sync message than the Operation update.
    await until(
      () =>
        received.changes.some(
          (change) => change.change === "operation-ended" && change.id === powerOnId,
        ),
      "the operation-ended change of Power_On",
    );
    expect(world(run, ALPHA).operations.has(powerOnId)).toBe(false);

    // Reboot, a self-loop: Succeeded on the completion report (Req 5.18).
    const reboot = await requestOperation(run, member, REBOOT, rebootTarget.key, true);
    expect(reboot.status).toBe(202);
    const rebootId = reboot.body.id;
    await until(() => latest(received, rebootId)?.status === "In_Progress", "Reboot In_Progress");
    await advance(run, DELAY_MS);
    await until(() => latest(received, rebootId)?.status === "Succeeded", "Reboot Succeeded");
    expect(latest(received, rebootId)?.completion).toBe("completed");

    // Fixture_Isolate on a Component: the declared pending value while active (Req 3.17, 5.17),
    // Succeeded once the Component reports the declared expected result (Req 5.4).
    const isolate = await requestOperation(
      run,
      member,
      FIXTURE_OPERATIONS.isolate,
      iface.key,
      true,
    );
    expect(isolate.status).toBe(202);
    expect(isolate.body.target).toMatchObject({
      key: iface.key,
      kind: FIXTURE_KINDS.interface,
      entityName: entityOf(run, ALPHA, iface.entityKey)?.name,
    });
    const isolateId = isolate.body.id;
    await until(
      () => latest(received, isolateId)?.status === "In_Progress",
      "Fixture_Isolate In_Progress",
    );
    const isolating = await hallData(run, member, hall);
    expect(isolating.operations.map(({ id }) => id)).toContain(isolateId);
    expect(
      isolating.components.find((component) => component.key === iface.key)?.fields.connection,
    ).toBe(FIXTURE_INTERFACE_STATES.pending);
    await advance(run, DELAY_MS + 1_000);
    await until(
      () => latest(received, isolateId)?.status === "Succeeded",
      "Fixture_Isolate Succeeded",
    );
    expect(componentOf(run, ALPHA, iface.key)?.fields.connection).toBe(
      FIXTURE_INTERFACE_STATES.isolated,
    );

    // Enter_Maintenance on a Host: Succeeded once the Host reports Maintenance_Mode (Req 5.4).
    const maintenance = await requestOperation(run, member, ENTER_MAINTENANCE, host.key, true);
    expect(maintenance.status).toBe(202);
    const maintenanceId = maintenance.body.id;
    await until(
      () => latest(received, maintenanceId)?.status === "In_Progress",
      "Enter_Maintenance In_Progress",
    );
    await advance(run, DELAY_MS + 1_000);
    await until(
      () => latest(received, maintenanceId)?.status === "Succeeded",
      "Enter_Maintenance Succeeded",
    );
    expect(entityOf(run, ALPHA, host.key)?.fields.maintenanceMode).toBe(true);

    // The Session's list holds all four, newest first, every one terminal (Req 5.23).
    const list = await fetch(`${run.url}${OPERATION_ROUTES.operations}`, {
      headers: { cookie: member.cookie },
    });
    expect(list.status).toBe(200);
    const { operations } = (await list.json()) as SessionOperationsResponse;
    expect(operations.map(({ id }) => id)).toEqual([maintenanceId, isolateId, rebootId, powerOnId]);
    expect(operations.every(({ status }) => status === "Succeeded")).toBe(true);
    expect(world(run, ALPHA).operations.size).toBe(0);
    expect(run.problems).toEqual([]);
  }, 60_000);

  it("fails every Operation with Provider_Error at Operation_Failure_Percentage 100", async () => {
    const run = await started(
      config([
        {
          id: BETA,
          simulated: { seed: 7402, operationDelaySeconds: 1, operationFailurePercentage: 100 },
        },
      ]),
    );
    const { member, received } = await memberOf(run, [BETA]);
    const vm = world(run, BETA).inventory.entities.find(
      (entity) => entity.kind === COMPUTE_KINDS.vm,
    );
    if (vm === undefined) throw new Error("the seed generates no VM");
    const before = vm.fields.powerState;
    const operation = before === "Running" ? REBOOT : before === "Suspended" ? RESUME : POWER_ON;
    await openHalls(received, [hallOf(BETA, vm)]);

    const accepted = await requestOperation(run, member, operation, vm.key, true);
    expect(accepted.status).toBe(202);
    const id = accepted.body.id;
    await until(() => latest(received, id)?.status === "In_Progress", "In_Progress");
    await advance(run, 2_000);
    await until(() => latest(received, id)?.status === "Failed", "Failed on the socket");
    expect(latest(received, id)).toMatchObject({
      operation,
      errorCategory: "Provider_Error",
      message: "Simulated provider error",
    });
    expect(latest(received, id)?.completedAt).toBeDefined();
    // The target keeps its state, and the Operation leaves the hall data.
    expect(entityOf(run, BETA, vm.key)?.fields.powerState).toBe(before);
    const hall = await hallData(run, member, hallOf(BETA, vm));
    expect(hall.operations).toEqual([]);
    expect(hall.entities.find((entity) => entity.key === vm.key)?.fields.powerState).toBe(before);
    expect(run.problems).toEqual([]);
  }, 30_000);
});

describe("Operations across a restart of the Rackwalk_Backend (task 7.4)", () => {
  let directory = "";
  const SQLITE = "var/operations.sqlite";

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), "rackwalk-operations-"));
  });

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  });

  const restartConfig = (simulated: Record<string, unknown>) =>
    config([{ id: ALPHA, simulated: { seed: 7403, ...simulated } }], {
      storage: { sqlitePath: SQLITE },
      operationTimeoutSeconds: 10,
    });

  it("loads a stored Submitted Operation and tracks it to Timed_Out without submitting it again", async () => {
    // The first run accepts Power_On and stops while it is In_Progress: the Operation_Delay is the
    // longest allowed, and the fake clock does not reach it.
    const first = await started(restartConfig({ operationDelaySeconds: 600 }), START, {
      baseDirectory: directory,
    });
    const { member, received } = await memberOf(first, [ALPHA]);
    const [stopped] = vmsIn(first, ALPHA, "Stopped");
    if (stopped === undefined) throw new Error("the seed generates no Stopped VM");
    const accepted = await requestOperation(first, member, POWER_ON, stopped.key, false);
    expect(accepted.status).toBe(202);
    const id = accepted.body.id;
    await until(() => latest(received, id)?.status === "In_Progress", "In_Progress");
    for (const socket of sockets.splice(0)) socket.terminate();
    await first.signed.backend.stop();
    runs.splice(runs.indexOf(first.signed), 1);

    // Req 5.24: the row stayed. It is set back to Submitted, as a backend that stopped before the
    // provider's answer would have left it.
    const file = join(directory, SQLITE);
    const storage = SqliteStorage.open(file);
    const [row] = storage.loadActiveOperations();
    expect(row).toMatchObject({ id, status: "In_Progress", requestId: "sim-1" });
    if (row === undefined) throw new Error("no stored row");
    const {
      requestId: _requestId,
      inProgressSince: _inProgressSince,
      ...submitted
    }: OperationRecord = row;
    storage.saveActiveOperation({ ...submitted, status: "Submitted" });
    storage.close();

    // The second run, an hour later, with no Operation_Delay: a new submission would complete at
    // once and turn the VM Running.
    const restart = START + 3_600_000;
    const second = await started(restartConfig({ operationDelaySeconds: 0 }), restart, {
      baseDirectory: directory,
    });
    const viewer = await second.signed.signIn("Member");
    await until(
      () => second.signed.backend.sync.state(ALPHA) !== undefined,
      "the first refresh of the second run",
    );
    await advance(second, 1_000);

    // Tracked again as In_Progress, with the Operation_Timeout counted from the restart (Req 5.25).
    expect(world(second, ALPHA).operations.get(id)).toMatchObject({
      operation: POWER_ON,
      target: stopped.key,
    });
    const reread = SqliteStorage.open(file);
    expect(reread.loadActiveOperations()).toEqual([
      expect.objectContaining({ id, status: "In_Progress", inProgressSince: restart }),
    ]);
    reread.close();
    const hall = hallOf(ALPHA, stopped);
    const during = await hallData(second, viewer, hall);
    expect(during.operations.map((operation) => operation.id)).toEqual([id]);
    expect(during.entities.find((entity) => entity.key === stopped.key)?.fields.powerState).toBe(
      "Pending",
    );

    // Still active just before the Operation_Timeout; Timed_Out after it, never resubmitted.
    await advance(second, 8_000);
    expect(world(second, ALPHA).operations.has(id)).toBe(true);
    await advance(second, 2_000);
    await until(
      () => !world(second, ALPHA).operations.has(id),
      "the Operation left the State_Sync",
    );
    await advance(second, 2_000);
    expect(entityOf(second, ALPHA, stopped.key)?.fields.powerState).toBe("Stopped");
    const after = await hallData(second, viewer, hall);
    expect(after.operations).toEqual([]);
    expect(after.entities.find((entity) => entity.key === stopped.key)?.fields.powerState).toBe(
      "Stopped",
    );
    expect(second.problems).toEqual([]);

    // The terminal Operation's row is gone.
    await second.signed.backend.stop();
    runs.splice(runs.indexOf(second.signed), 1);
    const last = SqliteStorage.open(file);
    expect(last.loadActiveOperations()).toEqual([]);
    last.close();
  }, 60_000);
});
