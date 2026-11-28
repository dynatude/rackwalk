// Integration test of the scoped State_Sync updates over the socket (tasks.md, task 14.5;
// Req 8.9, 8.12, 8.13, 8.14). The backend entry point (task 16.4) does not exist yet, so the test
// wires the pieces itself, as the entry point will: a Backend_Configuration with two seeded
// simulated Cloud_Connections of two Regions each (four Data_Halls), the Inventory_Service, the
// State_Sync pipeline with SQLite storage in memory, the refresh scheduler, the update hub, and the
// Fastify server with the State_Sync socket on an ephemeral port. Two `ws` clients connect, each
// opens other Data_Halls, and the simulation's faults and migrations and the full refreshes change
// open and closed Data_Halls, Critical Equipment in closed ones among them.
//
// Determinism. The adapters, the State_Sync, and the scheduler run on one fake clock with fake
// timers and a fake simulation ticker (`fakeAdapterRuntime`), so the seeds give the same changes
// at every run. Only the socket runs on real time. The test moves fake time in steps and lets the
// pending promises settle after each one (`turn`), and it waits for real events only: the hub's
// registration of each socket, the hub's application of each open message, and, at the end, a
// sentinel update that every client receives after every earlier message, because each socket
// delivers its messages in order. No fixed sleep decides an outcome.
//
// The check. A wrapper around the hub's sink records every update that the pipeline publishes,
// with the open Data_Halls of each client at that moment and the WorldState after the step. Each
// client must have received, in order, exactly `projectUpdate(update, itsOpenSet)` of every
// update whose projection has parts, and nothing else.
import { once } from "node:events";
import {
  COMPUTE_KINDS,
  type ConnectionId,
  type CriticalEquipmentPart,
  type DataHallId,
  type DataHallListPart,
  type HallPart,
  OPEN_DATA_HALLS_MESSAGE_TYPE,
  STATE_SYNC_PATH,
  type StateSyncPart,
  type StateSyncServerMessage,
  type StateSyncUpdate,
} from "@rackwalk/contract";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { withAccessAndAudit } from "../../test/support/access-config.js";
import {
  type FakeTicker,
  type FakeTime,
  fakeAdapterRuntime,
} from "../../test/support/fake-runtime.js";
import { createTestSessions } from "../../test/support/test-session.js";
import { SecretResolver } from "../config/secrets.js";
import { startupFaultReport, validateConfig } from "../config/validate-config.js";
import { computeExtension } from "../extensions/compute.js";
import { InventoryService } from "../inventory/inventory-service.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { SqliteStorage } from "../storage/sqlite-storage.js";
import { storedLayoutOf } from "../storage/storage.js";
import { currentDataHallsOf, type HubClient, UpdateHub } from "../sync/hub.js";
import { type HallDataView, projectUpdate } from "../sync/project.js";
import { RefreshScheduler } from "../sync/scheduler.js";
import { StateSync, type StateSyncEmission } from "../sync/state-sync.js";
import { createWorldState, type WorldState } from "../sync/world-state.js";
import { createServer } from "./create-server.js";
import type { StateSyncHub } from "./state-sync-socket.js";

/** The fake clock's time at startup: 2026-01-01T00:00:00Z. */
const START = 1_767_225_600_000;
const ALPHA = "alpha" as ConnectionId;
const BETA = "beta" as ConnectionId;
/** The Refresh_Interval: the shortest allowed, 5 seconds, so the run holds several refreshes. */
const REFRESH_INTERVAL_SECONDS = 5;
/** The public URL of the test server, whose origin every socket upgrade sends. */
const PUBLIC_URL = "https://rackwalk.test.invalid";
const ORIGIN = new URL(PUBLIC_URL).origin;
/** How long the simulation runs after the clients opened their Data_Halls. */
const RUN_MS = 30_000;
/** The step by which the test moves fake time; the simulation ticker ticks once per step. */
const STEP_MS = 250;

/** Two simulated Cloud_Connections with fixed seeds, faults, and migrations, two Regions each. */
function backendConfig(): unknown {
  const simulated = (seed: number) => ({
    seed,
    regionCount: 2,
    availabilityZonesPerRegion: 2,
    hostsPerAvailabilityZone: 2,
    vmsPerAvailabilityZone: 4,
    migrationRate: 30,
    faultRate: 120,
    faultDurationSeconds: 4,
  });
  return withAccessAndAudit({
    refreshIntervalSeconds: REFRESH_INTERVAL_SECONDS,
    cloudConnections: [
      { id: ALPHA, name: "Alpha lab", adapterType: "simulated", simulated: simulated(1101) },
      { id: BETA, name: "Beta lab", adapterType: "simulated", simulated: simulated(2202) },
    ],
  });
}

// ---------------------------------------------------------------------------------------------
// The wired backend
// ---------------------------------------------------------------------------------------------

/** One update that the pipeline published, as the hub's sink received it. */
interface Published {
  readonly update: StateSyncUpdate;
  /** The open Data_Halls of each registered client when the update was published. */
  readonly open: ReadonlyMap<HubClient, ReadonlySet<DataHallId>>;
  /** The WorldState after the step. */
  readonly state: WorldState;
}

interface Backend {
  readonly time: FakeTime;
  readonly ticker: FakeTicker;
  readonly hub: UpdateHub;
  readonly sync: StateSync;
  readonly scheduler: RefreshScheduler;
  /** The URL of the State_Sync socket. */
  readonly url: string;
  /** Starts an Administrator's Session and returns its `cookie` header. */
  readonly startSession: () => string;
  /** The hub's clients in the order the socket route registered them. */
  readonly registered: HubClient[];
  readonly published: Published[];
  /** Every problem that a component recorded; none is expected. */
  readonly problems: string[];
}

/** Hands the socket route the real hub and records the clients it registers. */
class RegisteringHub implements StateSyncHub {
  readonly #hub: UpdateHub;
  readonly registered: HubClient[];
  constructor(hub: UpdateHub, registered: HubClient[]) {
    this.#hub = hub;
    this.registered = registered;
  }
  register(client: HubClient, view: HallDataView): void {
    this.registered.push(client);
    this.#hub.register(client, view);
  }
  unregister(client: HubClient): void {
    this.#hub.unregister(client);
  }
  setOpenDataHalls(client: HubClient, dataHalls: readonly DataHallId[]): boolean {
    return this.#hub.setOpenDataHalls(client, dataHalls);
  }
  openDataHalls(client: HubClient): ReadonlySet<DataHallId> | undefined {
    return this.#hub.openDataHalls(client);
  }
}

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

/** Wires the backend as the entry point will, and starts the server; the scheduler is not started. */
async function startBackend(): Promise<Backend> {
  const loaded = validateConfig(backendConfig(), [computeExtension], { plainHttpForTests: true });
  if (!loaded.ok) {
    throw new Error(`expected the configuration to load:\n${startupFaultReport(loaded.faults)}`);
  }
  const config = loaded.config;
  const problems: string[] = [];
  const { runtime, time, ticker } = fakeAdapterRuntime(START);

  const inventory = new InventoryService({
    registry: config.registry,
    runtime,
    secrets: new SecretResolver({ env: {} }),
    onSinkError: (error) => problems.push(`change-event sink: ${String(error)}`),
  });
  const registration = await inventory.load(config.cloudConnections);
  if (!registration.ok) {
    throw new Error(
      `expected the connections to load:\n${startupFaultReport(registration.faults)}`,
    );
  }

  const storage = SqliteStorage.open(":memory:");
  cleanups.push(() => storage.close());
  const published: Published[] = [];
  const registered: HubClient[] = [];
  // The hub needs the State_Sync for its Data_Hall lookup and the State_Sync needs the hub's
  // sink, so the sink reaches the hub through this binding.
  let hub: UpdateHub | undefined;
  const sink = (emission: StateSyncEmission): void => {
    if (hub === undefined) {
      throw new Error("The hub is not wired yet.");
    }
    const current = hub;
    const open = new Map(
      registered.map((client) => [client, current.openDataHalls(client) ?? new Set<DataHallId>()]),
    );
    published.push({ update: emission.update, open, state: emission.state });
    current.sink(emission);
  };
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage,
    sink,
    onProblem: (problem) => problems.push(`${problem.kind}: ${problem.problem}`),
  });
  cleanups.push(() => sync.close());
  const stored = storage.loadLayouts();
  for (const { connection, capabilitySet, adapter } of registration.connections) {
    const settings = {
      registry: config.registry,
      layoutOptions: resolveLayoutOptions({
        registry: config.registry,
        config: config.parsed,
        layoutDefinition: null,
      }),
      layoutDefinition: null,
      configuredRules: config.parsed.healthRules,
    };
    const initial = createWorldState({
      connectionId: connection.id,
      connectionName: connection.name,
      settings,
      capabilitySet,
      refreshInterval: config.refreshInterval,
      storedLayout: storedLayoutOf(stored, connection.id),
    });
    sync.addConnection(initial, adapter);
  }
  hub = new UpdateHub({
    isDataHall: currentDataHallsOf(sync),
    onProblem: (problem) => problems.push(`${problem.kind}: ${problem.problem}`),
  });

  const scheduler = new RefreshScheduler({
    inventory,
    sync,
    clock: time,
    timers: time,
    connections: registration.connections.map(({ connection }) => ({
      connectionId: connection.id,
      refreshInterval: config.refreshInterval,
    })),
    onProblem: (problem) => problems.push(`${problem.kind}: ${problem.problem}`),
  });
  cleanups.push(() => scheduler.stop());

  // The route's registrations are the clients whose open Data_Halls the sink records. The
  // Sessions run on the real clock, since the sockets do.
  const sessions = await createTestSessions();
  const app: FastifyInstance = await createServer({
    hub: new RegisteringHub(hub, registered),
    logLevel: "off",
    accessGate: { sessions: sessions.store, audit: sessions.audit, publicUrl: PUBLIC_URL },
    plainHttpForTests: true,
  });
  cleanups.push(() => app.close());
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  return {
    time,
    ticker,
    hub,
    sync,
    scheduler,
    url: `${address.replace(/^http/, "ws")}${STATE_SYNC_PATH}`,
    startSession: () => sessions.start("Administrator").cookie,
    registered,
    published,
    problems,
  };
}

// ---------------------------------------------------------------------------------------------
// Clients and waiting
// ---------------------------------------------------------------------------------------------

/** A connected `ws` client with every message it received, parsed. */
interface Client {
  readonly socket: WebSocket;
  readonly received: StateSyncUpdate[];
  /** The hub's client of the socket, on the server side. */
  readonly server: HubClient;
}

function textOf(data: WebSocket.RawData): string {
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString("utf8");
  }
  return Buffer.isBuffer(data) ? data.toString("utf8") : Buffer.from(data).toString("utf8");
}

/** Waits, on real time, until the condition holds; fails after `timeoutMs`. */
async function until(condition: () => boolean, what: string, timeoutMs = 5_000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting until ${what}.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Lets every pending promise settle, such as a refresh that the scheduler started. */
function turn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** Connects one client and waits until the hub has registered its socket. */
async function connect(backend: Backend): Promise<Client> {
  const before = backend.registered.length;
  // Each client signs in as an Administrator and sends the Rackwalk origin (design choice 4).
  const socket = new WebSocket(backend.url, {
    headers: { cookie: backend.startSession(), origin: ORIGIN },
  });
  cleanups.push(() => socket.terminate());
  const received: StateSyncUpdate[] = [];
  socket.on("message", (data) => {
    // The acknowledgements of the open messages and the session messages are not updates: only a
    // StateSyncUpdate has no `type`.
    const message = JSON.parse(textOf(data)) as StateSyncServerMessage;
    if (!("type" in message)) {
      received.push(message);
    }
  });
  await once(socket, "open");
  await until(() => backend.registered.length === before + 1, "the hub registered the socket");
  const server = backend.registered[before];
  if (server === undefined) {
    throw new Error("The hub registered no client for the socket.");
  }
  return { socket, received, server };
}

/** Sends an open message and waits until the hub has applied it. */
async function open(backend: Backend, client: Client, dataHalls: DataHallId[]): Promise<void> {
  client.socket.send(JSON.stringify({ type: OPEN_DATA_HALLS_MESSAGE_TYPE, dataHalls }));
  await until(
    () => {
      const current = backend.hub.openDataHalls(client.server);
      return (
        current !== undefined &&
        current.size === dataHalls.length &&
        dataHalls.every((dataHall) => current.has(dataHall))
      );
    },
    `the hub applied the open message for ${dataHalls.join(", ")}`,
  );
}

/** Moves fake time by `ms` in steps, ticking the simulation and settling promises at each step. */
async function run(backend: Backend, ms: number): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += STEP_MS) {
    backend.ticker.tick();
    backend.time.advance(STEP_MS);
    await turn();
  }
}

/** An update with one empty Data_Hall list part, which the hub sends to every client. */
const SENTINEL: StateSyncUpdate = {
  connectionId: "sentinel" as ConnectionId,
  parts: [{ kind: "data-hall-list", added: [], removed: [], changed: [] }],
};

/**
 * Publishes the sentinel and waits until every client has received it, so every message sent
 * before it has arrived; returns each client's messages before the sentinel.
 */
async function drain(backend: Backend, clients: readonly Client[]): Promise<StateSyncUpdate[][]> {
  backend.hub.publish(SENTINEL);
  const isSentinel = (update: StateSyncUpdate | undefined) =>
    update?.connectionId === SENTINEL.connectionId;
  await until(
    () => clients.every(({ received }) => isSentinel(received.at(-1))),
    "every client received the sentinel",
  );
  return clients.map(({ received }) => {
    expect(received.filter((update) => isSentinel(update))).toHaveLength(1);
    return received.slice(0, -1);
  });
}

/** What a client is expected to receive: its projection of each published update with parts. */
function expectedFor(published: readonly Published[], client: Client): StateSyncUpdate[] {
  return published.flatMap(({ update, open }) => {
    // Every client's Session is an Administrator's, so the hub projects the administrator view.
    const projected = projectUpdate(update, open.get(client.server) ?? new Set(), "administrator");
    // The hub sends JSON text; the round trip drops what JSON does not carry.
    return projected.parts.length === 0
      ? []
      : [JSON.parse(JSON.stringify(projected)) as StateSyncUpdate];
  });
}

// ---------------------------------------------------------------------------------------------
// Parts
// ---------------------------------------------------------------------------------------------

const partsOf = (updates: readonly StateSyncUpdate[]): StateSyncPart[] =>
  updates.flatMap(({ parts }) => parts);

const hallParts = (parts: readonly StateSyncPart[]): HallPart[] =>
  parts.filter((part): part is HallPart => part.kind === "hall");

const listParts = (parts: readonly StateSyncPart[]): DataHallListPart[] =>
  parts.filter((part): part is DataHallListPart => part.kind === "data-hall-list");

const criticalParts = (parts: readonly StateSyncPart[]): CriticalEquipmentPart[] =>
  parts.filter((part): part is CriticalEquipmentPart => part.kind === "critical-equipment");

const onlyHallHealth = (part: HallPart): boolean =>
  part.changes.every(({ change }) => change === "data-hall-health") &&
  part.associations.added.length === 0 &&
  part.associations.removed.length === 0;

const roundTrip = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/**
 * Checks one Critical Equipment part against the WorldState after its step (Req 8.14): the
 * Data_Hall holds the Rack, the Rack holds Equipment of the Equipment_Kind whose entity has the
 * name, that Equipment item is Critical, and the part carries its recorded reason.
 */
function expectCriticalPartMatches(part: CriticalEquipmentPart, state: WorldState): void {
  const hall = state.layout.dataHalls.find(({ id }) => id === part.dataHall);
  expect(hall, `the Data_Hall ${part.dataHall} of a critical-equipment part`).toBeDefined();
  const rack = hall?.rows.flatMap(({ racks }) => racks).find(({ id }) => id === part.rack);
  expect(rack, `the Rack ${part.rack} of a critical-equipment part`).toBeDefined();
  const names = new Map(state.inventory.entities.map(({ key, name }) => [key, name]));
  const placement = rack?.placements.find(
    ({ entityKey, equipmentKind }) =>
      equipmentKind === part.equipmentKind &&
      names.get(entityKey) === part.entityName &&
      state.health.equipment.get(entityKey)?.state === "Critical",
  );
  expect(placement, `Critical ${part.equipmentKind} ${part.entityName}`).toBeDefined();
  if (placement !== undefined) {
    expect(part.reason).toEqual(state.health.equipment.get(placement.entityKey)?.reason);
  }
  expect([COMPUTE_KINDS.hostServer, COMPUTE_KINDS.vmServer]).toContain(part.equipmentKind);
}

// ---------------------------------------------------------------------------------------------
// The test
// ---------------------------------------------------------------------------------------------

describe("scoped State_Sync updates over the socket (Req 8.9, 8.12, 8.13, 8.14)", () => {
  it("sends each client exactly its projection of every update, the Data_Hall list changes to both", async () => {
    const backend = await startBackend();
    const a = await connect(backend);
    const b = await connect(backend);

    // The first refresh of each Cloud_Connection adds its Data_Halls to the Data_Hall list.
    backend.scheduler.start();
    await until(
      () => [ALPHA, BETA].every((id) => backend.sync.state(id)?.fullRefreshApplied === true),
      "the first refresh of each Cloud_Connection was applied",
    );
    const hallsOf = (connectionId: ConnectionId): DataHallId[] =>
      backend.sync.state(connectionId)?.layout.dataHalls.map(({ id }) => id) ?? [];
    const [alpha1, alpha2] = hallsOf(ALPHA);
    const [beta1, beta2] = hallsOf(BETA);
    if (
      alpha1 === undefined ||
      alpha2 === undefined ||
      beta1 === undefined ||
      beta2 === undefined
    ) {
      throw new Error("Expected two Data_Halls of each Cloud_Connection after the first refresh.");
    }
    const startupUpdates = backend.published.length;
    expect(startupUpdates).toBeGreaterThanOrEqual(2);

    // A opens one Data_Hall of alpha; B opens one of beta and the other one of alpha. The second
    // Data_Hall of beta is open for neither client.
    const openA = [alpha1];
    const openB = [beta1, alpha2];
    await open(backend, a, openA);
    await open(backend, b, openB);
    await run(backend, RUN_MS);

    const [receivedA, receivedB] = await drain(backend, [a, b]);
    if (receivedA === undefined || receivedB === undefined) {
      throw new Error("Expected the messages of both clients.");
    }
    expect(backend.problems).toEqual([]);

    // Req 8.12, 8.13: each client received exactly its projection of every update, in order.
    expect(receivedA).toEqual(expectedFor(backend.published, a));
    expect(receivedB).toEqual(expectedFor(backend.published, b));

    // The run exercised the scoping: every Data_Hall changed beyond its own Health_State while it
    // was closed for at least one client, and Equipment turned Critical in a Data_Hall that no
    // client had open.
    const runUpdates = backend.published.slice(startupUpdates).map(({ update }) => update);
    const publishedParts = partsOf(runUpdates);
    for (const dataHall of [alpha1, alpha2, beta1, beta2]) {
      expect(
        hallParts(publishedParts).some(
          (part) => part.dataHall === dataHall && !onlyHallHealth(part),
        ),
        `changes of ${dataHall} beyond its Health_State`,
      ).toBe(true);
    }
    const published = partsOf(backend.published.map(({ update }) => update));
    expect(criticalParts(published).some(({ dataHall }) => dataHall === beta2)).toBe(true);

    // Req 8.12: a client receives the hall parts of its open Data_Halls whole.
    // Req 8.13: of every other Data_Hall, only the Data_Hall's Health_State and Critical Equipment.
    for (const [received, opened] of [
      [receivedA, openA],
      [receivedB, openB],
    ] as const) {
      const parts = partsOf(received);
      const halls = hallParts(parts);
      for (const dataHall of opened) {
        expect(halls.some((part) => part.dataHall === dataHall && !onlyHallHealth(part))).toBe(
          true,
        );
      }
      const closed = halls.filter(({ dataHall }) => !opened.includes(dataHall));
      expect(closed.length).toBeGreaterThan(0);
      expect(closed.every(onlyHallHealth)).toBe(true);
      expect(criticalParts(parts).some(({ dataHall }) => !opened.includes(dataHall))).toBe(true);
      // Req 8.13, 8.14: every Critical Equipment change reaches every client.
      expect(criticalParts(parts)).toEqual(roundTrip(criticalParts(published)));
      // Req 8.9, 8.12: every Data_Hall list change reaches every client.
      expect(listParts(parts)).toEqual(roundTrip(listParts(published)));
    }

    // Req 8.9: the Data_Hall list changes added all four Data_Halls, with their Cloud_Connection's
    // identifier and name.
    const added = listParts(partsOf(receivedA)).flatMap(({ added: summaries }) => summaries);
    expect(added.map(({ id }) => id).sort()).toEqual([alpha1, alpha2, beta1, beta2].sort());
    for (const summary of added) {
      expect(summary.connectionName).toBe(
        summary.connectionId === ALPHA ? "Alpha lab" : "Beta lab",
      );
    }

    // Req 8.14: each Critical Equipment change names the Equipment_Kind, the entity's name, the
    // Data_Hall, the Rack, and the recorded reason, as the state after its step holds them.
    for (const { update, state } of backend.published) {
      for (const part of criticalParts(update.parts)) {
        expectCriticalPartMatches(part, state);
      }
    }
  }, 30_000);
});
