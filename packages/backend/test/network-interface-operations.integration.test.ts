// Integration test of the interface Operations (network-topology tasks.md, task 7.12; Req 8.1,
// 8.2, 8.5, 8.6, 8.9, 8.10, 8.11, 11.19, 11.20).
//
// The whole backend runs in-process through `createSignedInBackend`, on a fake clock with fake
// timers and a fake ticker, with the Compute_Extension and the Network_Extension. Members sign in
// through the real sign-in routes, connect a Cloud_Identity through the Cloud_Sign_In start route,
// and request Operations and Operation_Permissions over real HTTP.
//
// On the Simulated_Adapter, with an Operation_Delay of 2 seconds:
// - a Disconnect_Interface then a Connect_Interface on a Virtual_Interface of a Running VM are
//   accepted, show the pending Connection_State Pending in the hall data while they run, succeed
//   once the Virtual_Interface reports Disconnected, then Connected, and change nothing else in the
//   Inventory (Req 8.1, 8.2, 8.5, 8.6, 8.9, 8.10, 11.19);
// - a Connect_Interface on a Connected Virtual_Interface, a Disconnect_Interface on a Virtual_Interface
//   of a Stopped VM, and a Connect_Interface on a Disconnected Virtual_Interface of a Stopped VM
//   are rejected with the failed validity check and record nothing (Req 8.1, 8.5);
// - with Operation_Failure_Percentage 100, a Disconnect_Interface fails with Provider_Error and
//   changes nothing (Req 11.20).
//
// On the AWS and the Azure registration, each built through `productionAdapterConstructor` with a
// read client over the fake SDK of `test/support/mock-aws-client.ts` or the fake ARM APIs of
// `test/support/mock-azure-client.ts`, and with `operationClientFor` giving a fake operation
// client: an in-memory provider of the interface steps (`AwsInterfaceOperationClient`,
// `AzureInterfaceOperationClient`) that changes the fake's network data, so the adapter's next
// read reports the change. The Cloud_Sign_In of each provider is a test flow that connects at once
// with credentials of the User. One Member disconnects the Virtual_Interface and another connects
// it again. Checked: the Operations are in the Capability_Set and the provider's permission check
// offers them (Req 8.11); every operation client is built from the requesting User's Cloud_Identity
// credentials and every step runs on that User's client, never on the Cloud_Connection's
// credentials, which only the read client uses (Req 8.9, 8.10, 8.11).
//
// HTTP runs on real time; the test waits on real events and moves the fake clock, never a fixed
// sleep.
import {
  AUTH_PATHS,
  type AwsInterfaceOperationClient,
  type AwsInterfaceRecord,
  type AzureInterfaceOperationClient,
  type AzureInterfaceRecord,
  COMPUTE_KINDS,
  type Component,
  type ComponentKey,
  type ConnectionId,
  type DataHallId,
  type Entity,
  type EntityKey,
  type HealthSignal,
  type LayoutAndState,
  type Link,
  layoutAndStatePath,
  NETWORK_STATE,
  OPERATION_ROUTES,
  type OpaqueCredentials,
  type OperationName,
  type OperationRejection,
  type PermissionsResponse,
  type ProviderId,
  type SessionOperation,
  type SessionOperationsResponse,
} from "@rackwalk/contract";
import {
  accessPortValues,
  NETWORK_FEATURES,
  NETWORK_FIELDS,
  NETWORK_KINDS,
  NETWORK_OPERATIONS,
  NETWORK_SIGNALS,
  networkExtension,
} from "@rackwalk/extension-network";
import { afterEach, describe, expect, it } from "vitest";
import { AwsClient } from "../src/adapters/aws/client.js";
import {
  AWS_ISOLATION_GROUP_TAG_KEY,
  AWS_ISOLATION_GROUP_TAG_VALUE,
} from "../src/adapters/aws/network-tags.js";
import { AWS_ADAPTER_REGISTRATION } from "../src/adapters/aws/registration.js";
import { AWS_CLOUD_SIGN_IN } from "../src/adapters/aws/sign-in-flow.js";
import { AzureClient, type AzureNetworkInterface } from "../src/adapters/azure/client.js";
import { isAzureIsolationGroup } from "../src/adapters/azure/network-tags.js";
import {
  AZURE_ADAPTER_REGISTRATION,
  AZURE_CLOUD_SIGN_IN,
} from "../src/adapters/azure/registration.js";
import type { AdapterConstructors, CredentialSource } from "../src/adapters/factory.js";
import { ProductionAdapter } from "../src/adapters/production-adapter.js";
import { productionAdapterConstructor } from "../src/adapters/provider-support.js";
import { CloudCredentials } from "../src/auth/cloud-identity/credentials.js";
import type { CloudSignInFlow } from "../src/auth/cloud-identity/flow.js";
import { sessionKeyOf, userIdOf } from "../src/auth/session-store.js";
import type { BackendProblem } from "../src/backend.js";
import { dataHallId } from "../src/core/keys.js";
import { computeExtension } from "../src/extensions/compute.js";
import {
  type ProviderInstance,
  toAwsMockInstances,
  toAzureMockWorld,
} from "./support/arb/provider.js";
import { type FakeTicker, type FakeTime, fakeAdapterRuntime } from "./support/fake-runtime.js";
import { AWS_MOCK_ACCOUNT, type MockAwsSdk, mockAwsSdk } from "./support/mock-aws-client.js";
import {
  AZURE_MOCK_SUBSCRIPTION,
  azureMockIsolationGroup,
  azureNetworkResourceId,
  azureSubnetId,
  azureVmId,
  type MockAzureApis,
  mockAzureApis,
} from "./support/mock-azure-client.js";
import {
  createSignedInBackend,
  type SignedInBackend,
  type SignedInUser,
} from "./support/signed-in-backend.js";

/** The fake clock's time at startup: 2026-12-07T09:00:00Z. */
const START = Date.UTC(2026, 11, 7, 9, 0, 0);
const MODULES = [computeExtension, networkExtension];
const DELAY_MS = 2_000;

const CONNECT = NETWORK_OPERATIONS.connect;
const DISCONNECT = NETWORK_OPERATIONS.disconnect;
const POWER_OFF = "Power_Off" as OperationName;

const {
  connected: CONNECTED,
  disconnected: DISCONNECTED,
  pending: PENDING,
} = NETWORK_STATE.connectionState;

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

afterEach(async () => {
  for (const run of runs.splice(0)) await run.backend.stop();
});

async function started(
  config: unknown,
  options: {
    readonly env?: Readonly<Record<string, string>>;
    readonly adapterConstructors?: AdapterConstructors;
    readonly cloudSignInFlows?: Readonly<Record<string, CloudSignInFlow>>;
  } = {},
): Promise<Run> {
  const { time, ticker } = fakeAdapterRuntime(START);
  const problems: BackendProblem[] = [];
  const signed = await createSignedInBackend(config, MODULES, time, {
    listen: { host: "127.0.0.1", port: 0 },
    timers: time,
    ticker,
    env: options.env ?? {},
    onProblem: (problem) => problems.push(problem),
    ...(options.adapterConstructors === undefined
      ? {}
      : { adapterConstructors: options.adapterConstructors }),
    ...(options.cloudSignInFlows === undefined
      ? {}
      : { cloudSignInFlows: options.cloudSignInFlows }),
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

/** Moves the fake clock in steps of one second, delivering Change_Events at each step. */
async function advance(run: Run, ms: number): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += 1_000) {
    run.time.advance(Math.min(1_000, ms - elapsed));
    run.ticker.tick();
    await flush();
  }
}

/**
 * Moves the fake clock one second at a time, letting the reads in flight finish on real time,
 * until the condition holds; fails after `maxSeconds` of fake time.
 */
async function driveUntil(
  run: Run,
  condition: () => Promise<boolean>,
  what: string,
  maxSeconds = 120,
): Promise<void> {
  for (let second = 0; second <= maxSeconds; second += 1) {
    if (await condition()) return;
    await advance(run, 1_000);
    await new Promise((done) => setTimeout(done, 5));
  }
  throw new Error(`The fake clock ran ${maxSeconds} seconds without ${what}.`);
}

/** The Cloud_Identity credentials that the vault holds for the User and Cloud_Connection. */
function vaultCredentialsOf(
  run: Run,
  user: SignedInUser,
  connectionId: ConnectionId,
): CloudCredentials | undefined {
  return run.signed.backend.vault.credentialsFor(
    sessionKeyOf(user.cookieValue),
    userIdOf(user.identity),
    connectionId,
  );
}

/** Connects the User's Cloud_Identity for the Cloud_Connection through the start route. */
async function connectCloudIdentity(
  run: Run,
  user: SignedInUser,
  connectionId: ConnectionId,
): Promise<CloudCredentials> {
  const path = AUTH_PATHS.cloudSignInStart.replace(":connectionId", connectionId);
  const response = await fetch(`${run.url}${path}`, {
    headers: { cookie: user.cookie },
    redirect: "manual",
  });
  expect(response.status).toBe(200);
  await response.text();
  await until(
    () => vaultCredentialsOf(run, user, connectionId) !== undefined,
    "the Cloud_Sign_In connected",
  );
  const credentials = vaultCredentialsOf(run, user, connectionId);
  if (credentials === undefined) throw new Error("no Cloud_Identity credentials");
  return credentials;
}

async function requestOperation(
  run: Run,
  user: SignedInUser,
  operation: OperationName,
  target: ComponentKey | EntityKey,
  confirmed: boolean,
): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`${run.url}${OPERATION_ROUTES.operations}`, {
    method: "POST",
    headers: { ...user.headers, "content-type": "application/json" },
    body: JSON.stringify({ operation, target, ...(confirmed ? { confirmed: true } : {}) }),
  });
  return { status: response.status, body: await response.json() };
}

async function accepted(
  run: Run,
  user: SignedInUser,
  operation: OperationName,
  target: ComponentKey,
  confirmed: boolean,
): Promise<SessionOperation> {
  const { status, body } = await requestOperation(run, user, operation, target, confirmed);
  expect(status, JSON.stringify(body)).toBe(202);
  const operationBody = body as SessionOperation;
  expect(operationBody).toMatchObject({ operation, status: "Submitted" });
  return operationBody;
}

async function rejected(
  run: Run,
  user: SignedInUser,
  operation: OperationName,
  target: ComponentKey,
  confirmed: boolean,
): Promise<OperationRejection> {
  const { status, body } = await requestOperation(run, user, operation, target, confirmed);
  expect(status, JSON.stringify(body)).toBe(409);
  return body as OperationRejection;
}

async function sessionOperations(run: Run, user: SignedInUser): Promise<SessionOperation[]> {
  const response = await fetch(`${run.url}${OPERATION_ROUTES.operations}`, {
    headers: { cookie: user.cookie },
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as SessionOperationsResponse).operations;
}

async function statusOf(run: Run, user: SignedInUser, id: string): Promise<string | undefined> {
  return (await sessionOperations(run, user)).find((operation) => operation.id === id)?.status;
}

async function permissionsOf(
  run: Run,
  user: SignedInUser,
  target: ComponentKey,
): Promise<PermissionsResponse["permissions"]> {
  const response = await fetch(`${run.url}${OPERATION_ROUTES.permissions}`, {
    method: "POST",
    headers: { ...user.headers, "content-type": "application/json" },
    body: JSON.stringify({ targets: [target] }),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as PermissionsResponse).permissions;
}

async function hallData(run: Run, user: SignedInUser, hall: DataHallId): Promise<LayoutAndState> {
  const response = await fetch(`${run.url}${layoutAndStatePath(hall)}`, {
    headers: { cookie: user.cookie },
  });
  expect(response.status).toBe(200);
  return (await response.json()) as LayoutAndState;
}

/** The connection state that the hall data shows for the Component. */
async function shownConnectionState(
  run: Run,
  user: SignedInUser,
  hall: DataHallId,
  key: ComponentKey,
): Promise<unknown> {
  const data = await hallData(run, user, hall);
  return data.components.find((component) => component.key === key)?.fields[
    NETWORK_FIELDS.connectionState
  ];
}

function world(run: Run, connectionId: ConnectionId) {
  const state = run.signed.backend.sync.state(connectionId);
  if (state === undefined) throw new Error(`no State_Sync state for ${connectionId}`);
  return state;
}

function componentOf(run: Run, connectionId: ConnectionId, key: ComponentKey): Component {
  const found = world(run, connectionId).inventory.components.find(
    (component) => component.key === key,
  );
  if (found === undefined) throw new Error(`no Component ${key}`);
  return found;
}

// ---------------------------------------------------------------------------------------------
// The Inventory without the reception times
// ---------------------------------------------------------------------------------------------

type Signal = Pick<HealthSignal, "name" | "value">;
type Stripped<T extends { healthSignals: HealthSignal[] }> = Omit<T, "healthSignals"> & {
  healthSignals: Signal[];
};

/** The entities, Components, and Links of the Inventory, by key, without `reportedAt`. */
interface Snapshot {
  readonly entities: Stripped<Entity>[];
  readonly components: Stripped<Component>[];
  readonly links: Stripped<Link>[];
}

function byKey<T extends { readonly key: string }>(a: T, b: T): number {
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

function strip<T extends { healthSignals: HealthSignal[] }>(item: T): Stripped<T> {
  return { ...item, healthSignals: item.healthSignals.map(({ name, value }) => ({ name, value })) };
}

function snapshot(run: Run, connectionId: ConnectionId): Snapshot {
  const { inventory } = world(run, connectionId);
  return {
    entities: inventory.entities.map(strip).sort(byKey),
    components: inventory.components.map(strip).sort(byKey),
    links: inventory.links.map(strip).sort(byKey),
  };
}

/** The snapshot with the Connection_State of one Virtual_Interface, as field and signal, set. */
function withConnectionState(before: Snapshot, key: ComponentKey, value: string): Snapshot {
  return {
    ...before,
    components: before.components.map((component) =>
      component.key !== key
        ? component
        : {
            ...component,
            fields: { ...component.fields, [NETWORK_FIELDS.connectionState]: value },
            healthSignals: component.healthSignals.map((signal) =>
              signal.name === NETWORK_SIGNALS.connectionState ? { ...signal, value } : signal,
            ),
          },
    ),
  };
}

/**
 * The snapshot with the access port of a Virtual_Interface set to follow the Connection_State
 * (Req 14.6; task 15.8): the values of `accessPortValues`, as fields and signals.
 */
function withAccessPort(before: Snapshot, key: ComponentKey, value: string): Snapshot {
  const values = accessPortValues(value);
  const signalValue = new Map(values.healthSignals.map((s) => [s.name, s.value]));
  return {
    ...before,
    components: before.components.map((component) =>
      component.key !== key
        ? component
        : {
            ...component,
            fields: { ...component.fields, ...values.fields },
            healthSignals: component.healthSignals.map((signal) =>
              signalValue.has(signal.name)
                ? { ...signal, value: signalValue.get(signal.name) ?? signal.value }
                : signal,
            ),
          },
    ),
  };
}

/** The access port and Virtual_Switch of a Virtual_Interface, through its Virtual_Link. */
function accessPortOf(
  run: Run,
  connectionId: ConnectionId,
  iface: ComponentKey,
): { link: Link; port: Component } {
  const { inventory } = world(run, connectionId);
  const link = inventory.links.find(
    (l) => l.kind === NETWORK_KINDS.virtualLink && l.endpoints.includes(iface),
  );
  const portKey = link?.endpoints.find((key) => key !== iface);
  const port = inventory.components.find((c) => c.key === portKey);
  if (link === undefined || port === undefined) throw new Error(`no access port of ${iface}`);
  return { link, port };
}

/** The Health_State that the hall data shows for the Virtual_Switch, as entity and Equipment. */
function switchHealth(data: LayoutAndState, switchKey: EntityKey): [unknown, unknown] {
  return [data.health.items[switchKey]?.state, data.health.equipment[switchKey]?.state];
}

// ---------------------------------------------------------------------------------------------
// The Simulated_Adapter
// ---------------------------------------------------------------------------------------------

const SIM = "sim-interfaces" as ConnectionId;

function simulatedConfig(simulated: Record<string, unknown>) {
  return {
    // The longest Refresh_Interval, so no full refresh interleaves with the steps below.
    refreshIntervalSeconds: 300,
    storage: { sqlitePath: ":memory:" },
    cloudConnections: [
      {
        id: SIM,
        name: "Simulated interfaces",
        adapterType: "simulated",
        simulated: {
          regionCount: 1,
          availabilityZonesPerRegion: 1,
          hostsPerAvailabilityZone: 2,
          // About one VM in ten starts Stopped, so 40 VMs hold a Stopped one.
          vmsPerAvailabilityZone: 40,
          operationDelaySeconds: DELAY_MS / 1_000,
          ...simulated,
        },
      },
    ],
  };
}

/** A signed-in Member with a simulated Cloud_Identity, after the first refresh. */
async function simulatedMember(run: Run): Promise<SignedInUser> {
  const member = await run.signed.signIn("Member");
  await connectCloudIdentity(run, member, SIM);
  await until(() => run.signed.backend.sync.state(SIM) !== undefined, "the first refresh");
  return member;
}

/** The Virtual_Interfaces whose VM has the Power_State, each with its VM. */
function interfacesOfVms(run: Run, powerState: string): { iface: Component; vm: Entity }[] {
  const { inventory } = world(run, SIM);
  const vms = new Map(
    inventory.entities
      .filter(
        (entity) => entity.kind === COMPUTE_KINDS.vm && entity.fields.powerState === powerState,
      )
      .map((vm) => [vm.key, vm]),
  );
  return inventory.components.flatMap((iface) => {
    const vm = vms.get(iface.entityKey);
    return iface.kind === NETWORK_KINDS.virtualInterface &&
      iface.fields[NETWORK_FIELDS.connectionState] === CONNECTED &&
      vm !== undefined
      ? [{ iface, vm }]
      : [];
  });
}

describe("the interface Operations on the Simulated_Adapter (task 7.12)", () => {
  it("disconnects and connects a Virtual_Interface with Pending while each runs and changes nothing else", async () => {
    const run = await started(simulatedConfig({ seed: 7121 }));
    const member = await simulatedMember(run);
    const [target] = interfacesOfVms(run, "Running");
    if (target === undefined) throw new Error("the seed generates no Running VM with an interface");
    const { iface, vm } = target;
    const hall = dataHallId(SIM, vm.region);
    const before = snapshot(run, SIM);
    // Task 15.8: the access port of the interface's Virtual_Switch follows each Operation.
    const { link: vlink, port: accessPort } = accessPortOf(run, SIM, iface.key);
    const switchKey = accessPort.entityKey;
    const healthy: [unknown, unknown] = ["Healthy", "Healthy"];
    expect(switchHealth(await hallData(run, member, hall), switchKey)).toEqual(healthy);

    // Disconnect_Interface: accepted with the confirmation (Req 8.5, 8.6).
    const disconnect = await accepted(run, member, DISCONNECT, iface.key, true);
    await until(
      async () => (await statusOf(run, member, disconnect.id)) === "In_Progress",
      "Disconnect_Interface is In_Progress",
    );
    // While it runs: Pending in the hall data, still Connected as the provider reports it.
    const during = await hallData(run, member, hall);
    expect(during.operations.map(({ id }) => id)).toEqual([disconnect.id]);
    expect(switchHealth(during, switchKey)).toEqual(healthy);
    expect(await shownConnectionState(run, member, hall, iface.key)).toBe(PENDING);
    expect(componentOf(run, SIM, iface.key).fields[NETWORK_FIELDS.connectionState]).toBe(CONNECTED);

    // After the Operation_Delay: Disconnected, and nothing else changed (Req 8.9, 11.19).
    await advance(run, DELAY_MS + 1_000);
    await until(
      async () => (await statusOf(run, member, disconnect.id)) === "Succeeded",
      "Disconnect_Interface Succeeded",
    );
    // No full refresh runs within the Refresh_Interval of 300 seconds, so the access port's own
    // Change_Event brought its Down values (Req 14.6).
    expect(snapshot(run, SIM)).toEqual(
      withAccessPort(
        withConnectionState(before, iface.key, DISCONNECTED),
        accessPort.key,
        DISCONNECTED,
      ),
    );
    // The Virtual_Interface end of the Virtual_Link reports Disconnected, which the down-dash
    // reads; the Virtual_Switch stays Healthy.
    const disconnected = await hallData(run, member, hall);
    const vifEnd = disconnected.components.find(
      (c) => vlink.endpoints.includes(c.key) && c.kind === NETWORK_KINDS.virtualInterface,
    );
    expect(vifEnd?.fields[NETWORK_FIELDS.connectionState]).toBe(DISCONNECTED);
    expect(switchHealth(disconnected, switchKey)).toEqual(healthy);
    // The interface stays on the VM with its MAC address, IP addresses, and Networks (Req 8.9).
    expect(componentOf(run, SIM, iface.key)).toMatchObject({
      entityKey: vm.key,
      groupEntities: iface.groupEntities,
      fields: {
        [NETWORK_FIELDS.mac]: iface.fields[NETWORK_FIELDS.mac],
        [NETWORK_FIELDS.ipAddresses]: iface.fields[NETWORK_FIELDS.ipAddresses],
      },
    });
    expect(await shownConnectionState(run, member, hall, iface.key)).toBe(DISCONNECTED);

    // Connect_Interface: no confirmation needed (Req 8.1, 8.2).
    const connect = await accepted(run, member, CONNECT, iface.key, false);
    await until(
      async () => (await statusOf(run, member, connect.id)) === "In_Progress",
      "Connect_Interface is In_Progress",
    );
    expect(await shownConnectionState(run, member, hall, iface.key)).toBe(PENDING);
    await advance(run, DELAY_MS + 1_000);
    await until(
      async () => (await statusOf(run, member, connect.id)) === "Succeeded",
      "Connect_Interface Succeeded",
    );

    // Back to the Inventory from before both Operations (Req 8.10, 11.19).
    expect(snapshot(run, SIM)).toEqual(before);
    const after = await hallData(run, member, hall);
    expect(after.operations).toEqual([]);
    expect(await shownConnectionState(run, member, hall, iface.key)).toBe(CONNECTED);
    expect(switchHealth(after, switchKey)).toEqual(healthy);
    expect(run.problems).toEqual([]);
  }, 60_000);

  it("rejects a Connect of a Connected interface and either Operation on a Stopped VM", async () => {
    const run = await started(simulatedConfig({ seed: 7122 }));
    const member = await simulatedMember(run);
    const running = interfacesOfVms(run, "Running");
    const [stopped] = interfacesOfVms(run, "Stopped");
    const [first, second] = running;
    if (first === undefined || second === undefined || stopped === undefined) {
      throw new Error("the seed generates no two Running VMs and no Stopped VM with interfaces");
    }
    const before = snapshot(run, SIM);

    // Connect_Interface on a Connected Virtual_Interface (Req 8.1).
    const connectConnected = await rejected(run, member, CONNECT, first.iface.key, false);
    expect(connectConnected.failures).toEqual([
      { check: "invalid-state", currentState: CONNECTED, entityState: "Running" },
    ]);

    // Disconnect_Interface on a Virtual_Interface of a Stopped VM (Req 8.5).
    const disconnectStopped = await rejected(run, member, DISCONNECT, stopped.iface.key, true);
    expect(disconnectStopped.failures).toEqual([
      { check: "invalid-state", currentState: CONNECTED, entityState: "Stopped" },
    ]);

    // Nothing was recorded or changed.
    expect(await sessionOperations(run, member)).toEqual([]);
    expect(world(run, SIM).operations.size).toBe(0);
    expect(snapshot(run, SIM)).toEqual(before);

    // Connect_Interface on a Disconnected Virtual_Interface whose VM was then stopped (Req 8.1).
    const disconnect = await accepted(run, member, DISCONNECT, second.iface.key, true);
    await advance(run, DELAY_MS + 1_000);
    await until(
      async () => (await statusOf(run, member, disconnect.id)) === "Succeeded",
      "Disconnect_Interface Succeeded",
    );
    const powerOffRequest = await requestOperation(run, member, POWER_OFF, second.vm.key, true);
    expect(powerOffRequest.status).toBe(202);
    const powerOff = powerOffRequest.body as SessionOperation;
    await advance(run, DELAY_MS + 1_000);
    await until(
      async () => (await statusOf(run, member, powerOff.id)) === "Succeeded",
      "Power_Off Succeeded",
    );
    const connectStopped = await rejected(run, member, CONNECT, second.iface.key, false);
    expect(connectStopped.failures).toEqual([
      { check: "invalid-state", currentState: DISCONNECTED, entityState: "Stopped" },
    ]);
    expect((await sessionOperations(run, member)).map(({ operation }) => operation)).toEqual([
      POWER_OFF,
      DISCONNECT,
    ]);
    expect(componentOf(run, SIM, second.iface.key).fields[NETWORK_FIELDS.connectionState]).toBe(
      DISCONNECTED,
    );
    expect(run.problems).toEqual([]);
  }, 60_000);

  it("fails a Disconnect_Interface at Operation_Failure_Percentage 100 and changes nothing", async () => {
    const run = await started(simulatedConfig({ seed: 7123, operationFailurePercentage: 100 }));
    const member = await simulatedMember(run);
    const [target] = interfacesOfVms(run, "Running");
    if (target === undefined) throw new Error("the seed generates no Running VM with an interface");
    const { iface, vm } = target;
    const hall = dataHallId(SIM, vm.region);
    const before = snapshot(run, SIM);

    const disconnect = await accepted(run, member, DISCONNECT, iface.key, true);
    await until(
      async () => (await statusOf(run, member, disconnect.id)) === "In_Progress",
      "Disconnect_Interface is In_Progress",
    );
    await advance(run, DELAY_MS + 1_000);
    await until(
      async () => (await statusOf(run, member, disconnect.id)) === "Failed",
      "Disconnect_Interface Failed",
    );
    const [failed] = await sessionOperations(run, member);
    expect(failed).toMatchObject({
      id: disconnect.id,
      operation: DISCONNECT,
      errorCategory: "Provider_Error",
      message: "Simulated provider error",
    });

    // Req 11.20: the generated data is as it was, and the hall data shows Connected again.
    await advance(run, 2_000);
    expect(snapshot(run, SIM)).toEqual(before);
    const after = await hallData(run, member, hall);
    expect(after.operations).toEqual([]);
    expect(await shownConnectionState(run, member, hall, iface.key)).toBe(CONNECTED);
    expect(run.problems).toEqual([]);
  }, 30_000);
});

// ---------------------------------------------------------------------------------------------
// The AWS and Azure registrations with fake operation clients
// ---------------------------------------------------------------------------------------------

/** The credentials of a test Cloud_Identity: the subject of the User who connected it. */
class TestCloudCredentials extends CloudCredentials<{ readonly subject: string }> {}

/** A Cloud_Sign_In that connects at once with credentials of the User (no provider involved). */
function testFlow(descriptor: CloudSignInFlow["descriptor"]): CloudSignInFlow {
  return {
    descriptor,
    begin: (ctx) =>
      Promise.resolve({
        kind: "connected",
        identityName: `Test identity of ${ctx.user.displayName}`,
        credentials: new TestCloudCredentials({ subject: ctx.user.subject }),
        renewable: false,
      }),
    callback: () => Promise.resolve({ kind: "failed", reason: "no provider step" }),
  };
}

/** One call of a fake operation client, with the credentials the client was built from. */
interface StepCall {
  readonly owner: OpaqueCredentials;
  readonly step: string;
}

/** What the fake operation clients of one Cloud_Connection saw. */
interface OperationClients {
  /** The credentials that each `operationClientFor` call received. */
  readonly built: OpaqueCredentials[];
  readonly calls: StepCall[];
}

const NO_CREDENTIALS: CredentialSource = { current: () => undefined };

const PROVIDER_CONNECTION = "provider-interfaces" as ConnectionId;

const ENV: Readonly<Record<string, string>> = {
  AWS_KEY_ID: "AKIA-interface-operations-7-12",
  AWS_SECRET_KEY: "aws-secret-interface-operations-7-12",
  AZURE_TENANT: "00000000-0000-4000-8000-000000000712",
  AZURE_CLIENT: "rackwalk-reader",
  AZURE_SECRET: "azure-secret-interface-operations-7-12",
  AZURE_SUBSCRIPTION: AZURE_MOCK_SUBSCRIPTION,
};

/** A machine described for both providers; only the named provider's part is read. */
function machine(
  region: string,
  zone: { aws: string; azure: string },
  instanceId: string,
  azure: { resourceGroup: string; name: string },
): ProviderInstance {
  return {
    region,
    zone,
    hibernationEnabled: false,
    aws: {
      instanceId,
      stateName: "running",
      stateReasonCode: undefined,
      status: { instanceCheck: "ok", systemCheck: "ok", events: [] },
    },
    azure: {
      ...azure,
      powerStateCode: "PowerState/running",
      hibernated: false,
      availability: { availabilityState: "Available" },
    },
  };
}

/** One provider under test: its adapter type, its read fake, and its fake operation clients. */
interface ProviderCase {
  readonly name: "AWS" | "Azure";
  readonly adapterType: "aws" | "azure";
  readonly credentials: Readonly<Record<string, { secretRef: { env: string } }>>;
  readonly descriptor: CloudSignInFlow["descriptor"];
  /** The interface's provider identifier. */
  readonly interfaceId: string;
  /** The steps of Disconnect_Interface and Connect_Interface that change the provider. */
  readonly disconnectSteps: readonly string[];
  readonly connectSteps: readonly string[];
  /** The steps of the permission check. */
  readonly permissionSteps: readonly string[];
  setup(): {
    readonly constructors: AdapterConstructors;
    readonly clients: OperationClients;
    /** The credential values that the read fake received from the Cloud_Connection. */
    readCredentials(): string[];
  };
}

// AWS -----------------------------------------------------------------------------------------

const AWS_REGION = "eu-west-1";
const AWS_WEB = machine(AWS_REGION, { aws: "eu-west-1a", azure: "1" }, "i-0web", {
  resourceGroup: "rg-unused",
  name: "unused",
});
const AWS_ENI = "eni-0web0";
const AWS_ENI_ARN = `arn:aws:ec2:${AWS_REGION}:${AWS_MOCK_ACCOUNT}:network-interface/${AWS_ENI}`;
const AWS_ISOLATION_GROUP = "sg-0isolation";

/** The fake AWS operation client of one Cloud_Identity, over the read fake's network data. */
function fakeAwsOperationClient(
  mock: MockAwsSdk,
  owner: OpaqueCredentials,
  calls: StepCall[],
  records: Map<string, AwsInterfaceRecord>,
): AwsInterfaceOperationClient {
  const note = (step: string) => calls.push({ owner, step });
  const entryOf = (interfaceId: ProviderId) => {
    const id = interfaceId.slice(interfaceId.lastIndexOf("/") + 1);
    const entry = (mock.world.networkInterfaces ?? []).find(
      ({ networkInterface }) => networkInterface.NetworkInterfaceId === id,
    );
    if (entry === undefined) throw new Error(`the fake holds no network interface ${id}`);
    return { id, entry };
  };
  return {
    describeNetworkInterface(interfaceId) {
      note("describeNetworkInterface");
      const { entry } = entryOf(interfaceId);
      const nic = entry.networkInterface;
      const record = records.get(interfaceId);
      const attachment = nic.Attachment;
      return Promise.resolve({
        id: interfaceId,
        region: entry.region,
        vpcId: nic.VpcId ?? "",
        securityGroupIds: (nic.Groups ?? []).flatMap(({ GroupId }) =>
          GroupId === undefined ? [] : [GroupId],
        ),
        ...(attachment?.InstanceId === undefined
          ? {}
          : {
              attachment: {
                attachmentId: "eni-attach-0web0",
                instanceId: attachment.InstanceId,
                deviceIndex: attachment.DeviceIndex ?? 0,
              },
            }),
        ...(record === undefined ? {} : { record }),
      });
    },
    findIsolationGroup(region, vpcId) {
      note("findIsolationGroup");
      const group = (mock.world.securityGroups ?? []).find(
        ({ region: groupRegion, securityGroup }) =>
          groupRegion === region &&
          securityGroup.VpcId === vpcId &&
          (securityGroup.Tags ?? []).some(({ Key }) => Key === AWS_ISOLATION_GROUP_TAG_KEY),
      );
      return Promise.resolve(group?.securityGroup.GroupId);
    },
    createIsolationGroup(region, vpcId) {
      note("createIsolationGroup");
      mock.world.securityGroups = [
        ...(mock.world.securityGroups ?? []),
        {
          region,
          securityGroup: {
            GroupId: AWS_ISOLATION_GROUP,
            VpcId: vpcId,
            Tags: [{ Key: AWS_ISOLATION_GROUP_TAG_KEY, Value: AWS_ISOLATION_GROUP_TAG_VALUE }],
          },
        },
      ];
      return Promise.resolve(AWS_ISOLATION_GROUP);
    },
    writeRecord(interfaceId, record) {
      note("writeRecord");
      records.set(interfaceId, record);
      return Promise.resolve();
    },
    removeRecord(interfaceId) {
      note("removeRecord");
      records.delete(interfaceId);
      return Promise.resolve();
    },
    replaceSecurityGroups(interfaceId, securityGroupIds) {
      note("replaceSecurityGroups");
      const { id } = entryOf(interfaceId);
      mock.world.networkInterfaces = (mock.world.networkInterfaces ?? []).map((entry) =>
        entry.networkInterface.NetworkInterfaceId === id
          ? {
              ...entry,
              networkInterface: {
                ...entry.networkInterface,
                Groups: securityGroupIds.map((GroupId) => ({ GroupId })),
              },
            }
          : entry,
      );
      return Promise.resolve();
    },
    detach() {
      return Promise.reject(new Error("a primary interface is never detached"));
    },
    attach() {
      return Promise.reject(new Error("a primary interface is never attached"));
    },
    dryRun() {
      note("dryRun");
      return Promise.resolve("Permitted");
    },
  };
}

const AWS: ProviderCase = {
  name: "AWS",
  adapterType: "aws",
  credentials: {
    accessKeyId: { secretRef: { env: "AWS_KEY_ID" } },
    secretAccessKey: { secretRef: { env: "AWS_SECRET_KEY" } },
  },
  descriptor: AWS_CLOUD_SIGN_IN,
  interfaceId: AWS_ENI_ARN,
  disconnectSteps: ["createIsolationGroup", "writeRecord", "replaceSecurityGroups"],
  connectSteps: ["replaceSecurityGroups", "removeRecord"],
  permissionSteps: ["dryRun"],
  setup() {
    const mock = mockAwsSdk({
      instances: toAwsMockInstances([AWS_WEB]),
      networkInterfaces: [
        {
          region: AWS_REGION,
          networkInterface: {
            NetworkInterfaceId: AWS_ENI,
            MacAddress: "0A:1B:2C:3D:4E:01",
            SubnetId: "subnet-0a",
            VpcId: "vpc-0main",
            OwnerId: AWS_MOCK_ACCOUNT,
            Groups: [{ GroupId: "sg-0web" }],
            Attachment: { InstanceId: AWS_WEB.aws.instanceId, DeviceIndex: 0, Status: "attached" },
            PrivateIpAddress: "10.0.1.10",
          },
        },
      ],
      subnets: [
        {
          region: AWS_REGION,
          subnet: {
            SubnetId: "subnet-0a",
            VpcId: "vpc-0main",
            OwnerId: AWS_MOCK_ACCOUNT,
            SubnetArn: `arn:aws:ec2:${AWS_REGION}:${AWS_MOCK_ACCOUNT}:subnet/subnet-0a`,
            AvailabilityZone: "eu-west-1a",
          },
        },
      ],
      vpcs: [{ region: AWS_REGION, vpc: { VpcId: "vpc-0main", OwnerId: AWS_MOCK_ACCOUNT } }],
      securityGroups: [
        { region: AWS_REGION, securityGroup: { GroupId: "sg-0web", VpcId: "vpc-0main" } },
      ],
    });
    const clients: OperationClients = { built: [], calls: [] };
    const records = new Map<string, AwsInterfaceRecord>();
    const aws = productionAdapterConstructor({
      ...AWS_ADAPTER_REGISTRATION,
      create: (connection, context) =>
        new ProductionAdapter({
          connection,
          context,
          client: new AwsClient({
            credentials: context.credentials ?? NO_CREDENTIALS,
            sdk: mock.sdk,
            clock: context.runtime.clock,
          }),
          cloudSignIn: AWS_CLOUD_SIGN_IN,
          operationClientFor: (credentials) => {
            clients.built.push(credentials);
            return fakeAwsOperationClient(mock, credentials, clients.calls, records);
          },
        }),
    });
    return {
      constructors: { aws },
      clients,
      readCredentials: () =>
        mock.requests.flatMap(({ credentials }) =>
          credentials === undefined ? [] : [credentials.accessKeyId, credentials.secretAccessKey],
        ),
    };
  },
};

// Azure ---------------------------------------------------------------------------------------

const AZURE_LOCATION = "westeurope";
const AZURE_WEB = machine(AZURE_LOCATION, { aws: "unused", azure: "1" }, "i-0unused", {
  resourceGroup: "rg-App",
  name: "web-1",
});
const AZURE_NIC = azureNetworkResourceId("rg-App", "networkInterfaces", "web-1-nic");
const AZURE_NSG = azureNetworkResourceId("rg-Net", "networkSecurityGroups", "web-nsg");
const AZURE_VNET = azureNetworkResourceId("rg-Net", "virtualNetworks", "vnet-a");
const AZURE_SUBNET = azureSubnetId("rg-Net", "vnet-a", "frontend");

/** The subscription and resource group of an ARM resource id. */
function armScopeOf(id: string): { subscriptionId: string; resourceGroup: string } {
  const match = /^\/subscriptions\/([^/]+)\/resourceGroups\/([^/]+)\//i.exec(id);
  if (match?.[1] === undefined || match[2] === undefined) throw new Error(`no ARM id: ${id}`);
  return { subscriptionId: match[1], resourceGroup: match[2] };
}

/** The fake Azure operation client of one Cloud_Identity, over the read fake's network data. */
function fakeAzureOperationClient(
  mock: MockAzureApis,
  owner: OpaqueCredentials,
  calls: StepCall[],
  records: Map<string, AzureInterfaceRecord>,
): AzureInterfaceOperationClient {
  const note = (step: string) => calls.push({ owner, step });
  const same = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();
  const nicOf = (interfaceId: string): AzureNetworkInterface => {
    const nic = (mock.world.networkInterfaces ?? []).find(({ id }) => same(id, interfaceId));
    if (nic === undefined) throw new Error(`the fake holds no network interface ${interfaceId}`);
    return nic;
  };
  return {
    describeNetworkInterface(interfaceId) {
      note("describeNetworkInterface");
      const nic = nicOf(interfaceId);
      const record = records.get(interfaceId.toLowerCase());
      const nsg = nic.networkSecurityGroup?.id;
      return Promise.resolve({
        id: interfaceId,
        ...armScopeOf(interfaceId),
        region: nic.location ?? "",
        ...(nsg === undefined ? {} : { networkSecurityGroupId: nsg as ProviderId }),
        ...(record === undefined ? {} : { record }),
      });
    },
    findIsolationGroup(_subscriptionId, region) {
      note("findIsolationGroup");
      const group = (mock.world.networkSecurityGroups ?? []).find(
        ({ location, tags }) => location === region && isAzureIsolationGroup(tags),
      );
      return Promise.resolve(group?.id as ProviderId | undefined);
    },
    createIsolationGroup(_subscriptionId, resourceGroup, region) {
      note("createIsolationGroup");
      const group = azureMockIsolationGroup(resourceGroup, "rackwalk-isolation", region);
      mock.world.networkSecurityGroups = [...(mock.world.networkSecurityGroups ?? []), group];
      return Promise.resolve(group.id as ProviderId);
    },
    writeRecord(interfaceId, record) {
      note("writeRecord");
      records.set(interfaceId.toLowerCase(), record);
      return Promise.resolve();
    },
    removeRecord(interfaceId) {
      note("removeRecord");
      records.delete(interfaceId.toLowerCase());
      return Promise.resolve();
    },
    setNetworkSecurityGroup(interfaceId, networkSecurityGroupId) {
      note("setNetworkSecurityGroup");
      mock.world.networkInterfaces = (mock.world.networkInterfaces ?? []).map((nic) => {
        if (!same(nic.id, interfaceId)) return nic;
        const { networkSecurityGroup: _previous, ...rest } = nic;
        return networkSecurityGroupId === null
          ? rest
          : { ...rest, networkSecurityGroup: { id: networkSecurityGroupId } };
      });
      return Promise.resolve();
    },
    permissionsForResource() {
      note("permissionsForResource");
      return Promise.resolve([{ actions: ["Microsoft.Network/*"] }]);
    },
  };
}

const AZURE: ProviderCase = {
  name: "Azure",
  adapterType: "azure",
  credentials: {
    tenantId: { secretRef: { env: "AZURE_TENANT" } },
    clientId: { secretRef: { env: "AZURE_CLIENT" } },
    clientSecret: { secretRef: { env: "AZURE_SECRET" } },
    subscriptionId: { secretRef: { env: "AZURE_SUBSCRIPTION" } },
  },
  descriptor: AZURE_CLOUD_SIGN_IN,
  interfaceId: AZURE_NIC,
  disconnectSteps: ["createIsolationGroup", "writeRecord", "setNetworkSecurityGroup"],
  connectSteps: ["setNetworkSecurityGroup", "removeRecord"],
  permissionSteps: ["permissionsForResource"],
  setup() {
    const mock = mockAzureApis({
      ...toAzureMockWorld([AZURE_WEB]),
      networkInterfaces: [
        {
          id: AZURE_NIC,
          name: "web-1-nic",
          location: AZURE_LOCATION,
          macAddress: "00-0D-3A-00-00-01",
          virtualMachine: { id: azureVmId("rg-App", "web-1") },
          networkSecurityGroup: { id: AZURE_NSG },
          ipConfigurations: [
            { primary: true, privateIPAddress: "10.1.0.4", subnet: { id: AZURE_SUBNET } },
          ],
        },
      ],
      virtualNetworks: [
        {
          id: AZURE_VNET,
          name: "vnet-a",
          location: AZURE_LOCATION,
          subnets: [{ id: AZURE_SUBNET, name: "frontend" }],
        },
      ],
      networkSecurityGroups: [
        { id: AZURE_NSG, name: "web-nsg", location: AZURE_LOCATION, tags: {} },
      ],
    });
    const clients: OperationClients = { built: [], calls: [] };
    const records = new Map<string, AzureInterfaceRecord>();
    const azure = productionAdapterConstructor({
      ...AZURE_ADAPTER_REGISTRATION,
      create: (connection, context) =>
        new ProductionAdapter({
          connection,
          context,
          client: new AzureClient({
            credentials: context.credentials ?? NO_CREDENTIALS,
            endpoint: connection.endpoint,
            createApis: mock.createApis,
            servicePrincipalCredential: mock.servicePrincipalCredential,
            clock: context.runtime.clock,
          }),
          cloudSignIn: AZURE_CLOUD_SIGN_IN,
          providerIdComparison: "case-insensitive",
          operationClientFor: (credentials) => {
            clients.built.push(credentials);
            return fakeAzureOperationClient(mock, credentials, clients.calls, records);
          },
        }),
    });
    return {
      constructors: { azure },
      clients,
      readCredentials: () => [
        ...mock.servicePrincipals.flatMap((sp) => [sp.tenantId, sp.clientId, sp.clientSecret]),
        ...mock.built.map((input) => input.subscriptionId),
      ],
    };
  },
};

/** The step names of the calls on the client built from `owner`, in order. */
function stepsOf(calls: readonly StepCall[], owner: OpaqueCredentials): string[] {
  return calls.filter((call) => call.owner === owner).map(({ step }) => step);
}

/** The calls that change the provider: every step but the reads and the permission checks. */
function changesOf(calls: readonly StepCall[], provider: ProviderCase): StepCall[] {
  const unchanged = new Set([
    "describeNetworkInterface",
    "findIsolationGroup",
    ...provider.permissionSteps,
  ]);
  return calls.filter(({ step }) => !unchanged.has(step));
}

describe.each([AWS, AZURE])(
  "the interface Operations on the $name registration with fake operation clients (task 7.12)",
  (provider) => {
    it("offers and submits each Operation with the requesting User's Cloud_Identity client only", async () => {
      const { constructors, clients, readCredentials } = provider.setup();
      const run = await started(
        {
          refreshIntervalSeconds: 300,
          storage: { sqlitePath: ":memory:" },
          cloudConnections: [
            {
              id: PROVIDER_CONNECTION,
              name: `${provider.name} interfaces`,
              adapterType: provider.adapterType,
              credentials: provider.credentials,
            },
          ],
        },
        {
          env: ENV,
          adapterConstructors: constructors,
          cloudSignInFlows: { [provider.adapterType]: testFlow(provider.descriptor) },
        },
      );
      await until(
        () =>
          (run.signed.backend.sync.state(PROVIDER_CONNECTION)?.connectionStatus
            .lastSuccessfulRefresh ?? null) !== null,
        "the first full refresh",
      );
      const state = world(run, PROVIDER_CONNECTION);
      expect(state.capabilitySet).toContain(NETWORK_FEATURES.operations);
      const iface = state.inventory.components.find(
        ({ kind, providerId }) =>
          kind === NETWORK_KINDS.virtualInterface &&
          providerId.toLowerCase() === provider.interfaceId.toLowerCase(),
      );
      if (iface === undefined) throw new Error("the read reports no Virtual_Interface");
      expect(iface.fields[NETWORK_FIELDS.connectionState]).toBe(CONNECTED);

      // Two Members, each with a Cloud_Identity of the test flow.
      const ada = await run.signed.signIn("Member");
      const adaCredentials = await connectCloudIdentity(run, ada, PROVIDER_CONNECTION);
      const bob = await run.signed.signIn("Member");
      const bobCredentials = await connectCloudIdentity(run, bob, PROVIDER_CONNECTION);
      expect(adaCredentials).toBeInstanceOf(TestCloudCredentials);
      expect(adaCredentials).not.toBe(bobCredentials);
      // No Operation client exists before a User asks.
      expect(clients.built).toEqual([]);

      // Offered: the provider's permission check permits Disconnect_Interface (Req 8.11).
      const adaPermissions = await permissionsOf(run, ada, iface.key);
      expect(adaPermissions).toContainEqual({
        target: iface.key,
        operation: DISCONNECT,
        permission: "Permitted",
      });
      expect(clients.built.length).toBeGreaterThan(0);
      expect(clients.built.every((credentials) => credentials === adaCredentials)).toBe(true);

      // Ada disconnects the interface (Req 8.9).
      const disconnect = await accepted(run, ada, DISCONNECT, iface.key, true);
      await driveUntil(
        run,
        async () => (await statusOf(run, ada, disconnect.id)) === "Succeeded",
        "Disconnect_Interface Succeeded",
      );
      expect(componentOf(run, PROVIDER_CONNECTION, iface.key).fields).toMatchObject({
        [NETWORK_FIELDS.connectionState]: DISCONNECTED,
        [NETWORK_FIELDS.mac]: iface.fields[NETWORK_FIELDS.mac],
        [NETWORK_FIELDS.ipAddresses]: iface.fields[NETWORK_FIELDS.ipAddresses],
      });
      expect(componentOf(run, PROVIDER_CONNECTION, iface.key)).toMatchObject({
        entityKey: iface.entityKey,
        groupEntities: iface.groupEntities,
      });
      expect(changesOf(clients.calls, provider).map(({ step }) => step)).toEqual(
        provider.disconnectSteps,
      );
      expect(
        changesOf(clients.calls, provider).every(({ owner }) => owner === adaCredentials),
      ).toBe(true);

      // Offered to Bob now that the interface carries the record (Req 8.11).
      const bobPermissions = await permissionsOf(run, bob, iface.key);
      expect(bobPermissions).toContainEqual({
        target: iface.key,
        operation: CONNECT,
        permission: "Permitted",
      });
      expect(stepsOf(clients.calls, bobCredentials)).toEqual(
        expect.arrayContaining([...provider.permissionSteps]),
      );

      // Bob connects it again (Req 8.10).
      const changesBefore = changesOf(clients.calls, provider).length;
      const connect = await accepted(run, bob, CONNECT, iface.key, false);
      await driveUntil(
        run,
        async () => (await statusOf(run, bob, connect.id)) === "Succeeded",
        "Connect_Interface Succeeded",
      );
      expect(componentOf(run, PROVIDER_CONNECTION, iface.key).fields).toMatchObject({
        [NETWORK_FIELDS.connectionState]: CONNECTED,
      });
      const connectChanges = changesOf(clients.calls, provider).slice(changesBefore);
      expect(connectChanges.map(({ step }) => step)).toEqual(provider.connectSteps);
      expect(connectChanges.every(({ owner }) => owner === bobCredentials)).toBe(true);

      // Each User's list holds that User's Operation only.
      expect((await sessionOperations(run, ada)).map(({ id }) => id)).toEqual([disconnect.id]);
      expect((await sessionOperations(run, bob)).map(({ id }) => id)).toEqual([connect.id]);

      // Every Operation client came from one of the two Users' Cloud_Identities, and every step ran
      // on one of them; the Cloud_Connection's credentials reached the read client only.
      expect(clients.built.length).toBeGreaterThan(0);
      for (const credentials of clients.built) {
        expect([adaCredentials, bobCredentials]).toContain(credentials);
      }
      for (const { owner } of clients.calls) {
        expect([adaCredentials, bobCredentials]).toContain(owner);
      }
      const secrets = Object.values(ENV);
      const builtFrom = clients.built.map((credentials) => JSON.stringify(credentials.reveal()));
      for (const secret of secrets) {
        expect(
          builtFrom.some((text) => text.includes(secret)),
          secret,
        ).toBe(false);
      }
      const read = readCredentials();
      expect(read.length).toBeGreaterThan(0);
      for (const value of read) {
        expect(secrets).toContain(value);
      }
      expect(run.problems).toEqual([]);
    }, 60_000);
  },
);
