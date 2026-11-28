// The in-process Data_Hall at the scale target that the benchmarks run against (hall-view
// tasks.md, task 19.3; design.md, design choice 26). The Requirement 7 benchmark
// (`bench/hall-data.perf.ts`) and the client benchmark (`bench/client/`) both use it, so both
// measure the same Data_Hall.
//
// The Data_Hall. The whole backend runs in-process through `createBackend`, with the
// Compute_Extension and the fixture Extension (`test/support/fixture-extension.ts`) enabled, real
// time, real timers, a SQLite file in a temporary directory, and the server on an ephemeral port of
// 127.0.0.1. One seeded simulated Cloud_Connection with one Region of 4 Availability_Zones gives
// one Data_Hall at the scale target of the hall-model Introduction (`SCALE_TARGET`), through the
// counts `FIXTURE_SCALE_COUNTS`. Migration_Rate and Fault_Rate are 0 and the simulation ticker
// never ticks, so nothing changes but what a benchmark sends. The Refresh_Interval is 300 seconds,
// the longest allowed, so no full refresh or interval recompute falls inside a measurement once the
// first refresh is applied.
//
// Access. Every hall data route and the State_Sync socket sit behind the access gate since
// access-and-audit, so the backend is created through `createSignedInBackend`
// (`test/support/signed-in-backend.ts`), with the fake Identity_Provider and an in-memory audit
// output, and a benchmark signs its Users in through the sign-in routes (`signIn`). The free port
// is chosen before the backend is created, and `server.publicUrl` names it, so the origin that a
// browser sends on the socket upgrade is the one that the gate expects. The Session limits are
// the longest allowed, because no benchmark sends activity reports. `startScaleHall` signs in one
// Administrator (`user`).
//
// The client. With `serveClient`, the Backend_Configuration names the built Rackwalk_Client
// (`packages/client/dist/app`, `CLIENT_ASSETS_DIR`) as `server.clientAssetsDir`, so the server
// serves it at `/` as in production. The fixture kinds have no client appearances, so they draw in
// the plain fallback appearances (design choice 26). `startScaleHall` checks that the client is
// built, since a missing directory is no startup fault and would only leave `/` a 404.
//
// The probe. A probe around the Simulated_Adapter (`probingConstructor`) records the full reads and
// delivers Change_Events through the adapter's Change_Event subscription, as a provider would.
// `ScaleChanges` builds them from the values that the Simulated_Adapter reported in the full read:
// each round gives new values of 1,000 distinct Hall_Items with one changed Health_Signal each (400
// VMs to fault, 250 Fixture_Ports to a 100% error rate, 200 Fixture_Interfaces and 100
// Fixture_Resources to warning, and 50 Fixture_Cables to a 10 dB loss), and each round takes other
// Hall_Items. The State_Sync groups a round into one update (hall-model Req 8.11), the 1,000-change
// update of hall-view Requirement 8, criterion 3.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { type AddressInfo, createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import {
  type ChangeEvent,
  type ChangeEventSink,
  type CloudAdapter,
  COMPUTE_KINDS,
  CORE_SETTING_RANGES,
  type ConnectionId,
  type DataHallId,
  type FieldValue,
  type ProviderOrder,
  type RawComponent,
  type RawEntity,
  type RawFallbackResource,
  type RawHealthSignal,
  type RawInventory,
  type RawItem,
  type RawLink,
  type Role,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import {
  type AdapterConstructor,
  simulatedAdapterConstructor,
} from "../../src/adapters/factory.js";
import type { Backend, BackendAddress, BackendProblem } from "../../src/backend.js";
import { computeExtension } from "../../src/extensions/compute.js";
import { keyOfRawItem } from "../../src/inventory/normalize.js";
import { TEST_ACCESS_CONFIG, TEST_AUDIT_CONFIG } from "../../test/support/access-config.js";
import { FakeTicker } from "../../test/support/fake-runtime.js";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_KINDS,
  FIXTURE_RESOURCE_TYPES,
  FIXTURE_SCALE_COUNTS,
  FIXTURE_SIGNALS,
  fixtureExtension,
  SCALE_TARGET,
} from "../../test/support/fixture-extension.js";
import { createSignedInBackend, type SignedInUser } from "../../test/support/signed-in-backend.js";

// ---------------------------------------------------------------------------------------------
// The setup
// ---------------------------------------------------------------------------------------------

export const CONNECTION = "scale" as ConnectionId;
/** The loopback address that the scale hall listens on. */
const HOST = "127.0.0.1";
const ZONES = 4;
const REFRESH_INTERVAL_SECONDS = 300;

/** The changed Hall_Items of one round (hall-view Requirement 8, criterion 3). */
export const CHANGED_ITEMS = 1_000;

/** How long a benchmark waits for the first full refresh and for each update to arrive. */
export const WAIT_LIMIT_MS = 20 * 60_000;
const POLL_MS = 5;

/** The built Rackwalk_Client (`npm run build --workspace=@rackwalk/client`), absolute. */
export const CLIENT_ASSETS_DIR = fileURLToPath(
  new URL("../../../client/dist/app", import.meta.url),
);

/**
 * The Backend_Configuration of the scale hall; with `clientAssetsDir`, it serves that client, and
 * `publicUrl` is the origin that the access gate expects of state-changing requests and socket
 * upgrades (access-and-audit design choice 4).
 */
export function scaleHallConfig(
  options: { readonly clientAssetsDir?: string; readonly publicUrl?: string } = {},
) {
  return {
    // The sections that every startup needs since access-and-audit; plain HTTP, the fake
    // Identity_Provider, and the in-memory audit output come from `createSignedInBackend`. The
    // longest Session limits keep the benchmark's Sessions open through a long run, since nothing
    // in a benchmark sends activity reports.
    access: {
      ...TEST_ACCESS_CONFIG,
      sessionIdleTimeoutMinutes: CORE_SETTING_RANGES.sessionIdleTimeout.max,
      sessionMaxLifetimeHours: CORE_SETTING_RANGES.sessionMaxLifetime.max,
    },
    audit: TEST_AUDIT_CONFIG,
    refreshIntervalSeconds: REFRESH_INTERVAL_SECONDS,
    server: {
      ...(options.publicUrl !== undefined ? { publicUrl: options.publicUrl } : {}),
      ...(options.clientAssetsDir !== undefined
        ? { clientAssetsDir: options.clientAssetsDir }
        : {}),
    },
    extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } },
    cloudConnections: [
      {
        id: CONNECTION,
        name: "Scale target",
        adapterType: "simulated",
        simulated: {
          seed: 170_301,
          regionCount: 1,
          availabilityZonesPerRegion: ZONES,
          hostsPerAvailabilityZone: SCALE_TARGET.hosts / ZONES,
          vmsPerAvailabilityZone: SCALE_TARGET.vms / ZONES,
          migrationRate: 0,
          faultRate: 0,
          extensionCounts: { [FIXTURE_EXTENSION_NAME]: FIXTURE_SCALE_COUNTS },
        },
      },
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// The probe around the Simulated_Adapter
// ---------------------------------------------------------------------------------------------

/** What the probe sees of the Simulated_Adapter, and how a benchmark sends Change_Events. */
export class AdapterProbe {
  /** The last successful full read, from which the benchmarks build their Change_Events. */
  raw: RawInventory | undefined;
  /** When the backend received that read (`performance.now()`). */
  rawAt: number | undefined;
  readonly #sinks = new Set<ChangeEventSink>();

  subscribe(sink: ChangeEventSink): () => void {
    this.#sinks.add(sink);
    return () => {
      this.#sinks.delete(sink);
    };
  }

  /** Hands each Change_Event, in order, to every subscriber, as the provider's delivery would. */
  deliver(events: readonly ChangeEvent[]): void {
    const sinks = [...this.#sinks];
    for (const event of events) {
      for (const sink of sinks) {
        sink(event);
      }
    }
  }

  get subscribers(): number {
    return this.#sinks.size;
  }
}

/**
 * The Simulated_Adapter's constructor, with the probe around the adapter: the full reads pass
 * through and are recorded, and the Change_Event subscription also receives what the probe
 * delivers. Everything else is the Simulated_Adapter's own.
 */
export function probingConstructor(probe: AdapterProbe): AdapterConstructor {
  return (connection, context) => {
    const inner = simulatedAdapterConstructor(connection, context);
    const subscribe = inner.subscribeChangeEvents;
    const adapter: CloudAdapter = {
      capabilitySet: inner.capabilitySet,
      cloudSignIn: inner.cloudSignIn,
      authenticate: () => inner.authenticate(),
      retrieveInventory: async () => {
        const result = await inner.retrieveInventory();
        if (result.outcome === "ok") {
          probe.raw = result.value;
          probe.rawAt = performance.now();
        }
        return result;
      },
      readOne: (key) => inner.readOne(key),
      ...(subscribe === undefined
        ? {}
        : {
            subscribeChangeEvents: (sink: ChangeEventSink) => {
              const own = subscribe(sink);
              const probed = probe.subscribe(sink);
              return () => {
                probed();
                own();
              };
            },
          }),
    };
    return adapter;
  };
}

// ---------------------------------------------------------------------------------------------
// The Change_Events
// ---------------------------------------------------------------------------------------------

/** The reported items from which the rounds draw, by what they change. */
export interface Candidates {
  readonly vms: readonly RawEntity[];
  readonly ports: readonly RawComponent[];
  readonly interfaces: readonly RawComponent[];
  readonly resources: readonly RawFallbackResource[];
  readonly cables: readonly RawLink[];
}

/** How many Hall_Items of each kind one round changes; the counts add up to CHANGED_ITEMS. */
const MIX = { vms: 400, ports: 250, interfaces: 200, resources: 100, cables: 50 } as const;

function candidatesOf(raw: RawInventory): Candidates {
  const resourceTypes = new Set<string>(FIXTURE_RESOURCE_TYPES);
  return {
    vms: raw.entities.filter(({ kind }) => kind === COMPUTE_KINDS.vm),
    ports: raw.components.filter(({ kind }) => kind === FIXTURE_KINDS.port),
    interfaces: raw.components.filter(({ kind }) => kind === FIXTURE_KINDS.interface),
    resources: raw.fallbackResources.filter(({ providerType }) => resourceTypes.has(providerType)),
    cables: raw.links.filter(({ kind }) => kind === FIXTURE_KINDS.cable),
  };
}

/** `count` items spread evenly over the list, offset by the round, so rounds take other items. */
function spread<T>(items: readonly T[], count: number, round: number): T[] {
  const stride = Math.floor(items.length / count);
  if (stride <= round) {
    throw new RangeError(
      `${items.length} candidates are too few for ${count} items in round ${round}`,
    );
  }
  return Array.from({ length: count }, (_, index) => {
    const item = items[index * stride + round];
    if (item === undefined) {
      throw new RangeError(`no candidate at ${index * stride + round}`);
    }
    return item;
  });
}

/** The Health_Signals with one signal set to the value. */
function withSignal(
  signals: readonly RawHealthSignal[],
  name: string,
  value: FieldValue,
): RawHealthSignal[] {
  return [...signals.filter((signal) => signal.name !== name), { name, value }];
}

/**
 * The Change_Events built from one full read, in increasing provider order from that read's order,
 * so that the State_Sync applies each of them.
 */
export class ScaleChanges {
  readonly candidates: Candidates;
  readonly #raw: RawInventory;
  #order: number;

  constructor(raw: RawInventory) {
    this.#raw = raw;
    this.candidates = candidatesOf(raw);
    this.#order = raw.order.value;
  }

  nextOrder(): ProviderOrder {
    this.#order += 1;
    return { ...this.#raw.order, value: this.#order };
  }

  /** One Change_Event that turns the last VM to fault. */
  singleVmFault(): ChangeEvent {
    const lastVm = this.candidates.vms[this.candidates.vms.length - 1];
    if (lastVm === undefined) {
      throw new Error("expected VMs among the candidates");
    }
    return {
      key: keyOfRawItem(CONNECTION, { ...lastVm, category: "entity" }),
      order: this.nextOrder(),
      change: "values",
      item: {
        ...lastVm,
        healthSignals: withSignal(lastVm.healthSignals, STATUS_SIGNAL, "fault"),
        category: "entity",
      },
    };
  }

  /** The CHANGED_ITEMS Change_Events of one round, each giving new values of one distinct item. */
  round(round: number): ChangeEvent[] {
    const { candidates } = this;
    const items: RawItem[] = [
      ...spread(candidates.vms, MIX.vms, round).map(
        (vm): RawItem => ({
          ...vm,
          healthSignals: withSignal(vm.healthSignals, STATUS_SIGNAL, "fault"),
          category: "entity",
        }),
      ),
      ...spread(candidates.ports, MIX.ports, round).map(
        (port): RawItem => ({
          ...port,
          healthSignals: withSignal(port.healthSignals, FIXTURE_SIGNALS.errorRate, 100),
          category: "component",
        }),
      ),
      ...spread(candidates.interfaces, MIX.interfaces, round).map(
        (vif): RawItem => ({
          ...vif,
          healthSignals: withSignal(vif.healthSignals, FIXTURE_SIGNALS.status, "warning"),
          category: "component",
        }),
      ),
      ...spread(candidates.resources, MIX.resources, round).map(
        (resource): RawItem => ({
          ...resource,
          healthSignals: withSignal(resource.healthSignals, FIXTURE_SIGNALS.status, "warning"),
          category: "fallback-resource",
        }),
      ),
      ...spread(candidates.cables, MIX.cables, round).map(
        (cable): RawItem => ({
          ...cable,
          healthSignals: withSignal(cable.healthSignals, FIXTURE_SIGNALS.signalLoss, 10),
          category: "link",
        }),
      ),
    ];
    return items.map((item) => ({
      key: keyOfRawItem(CONNECTION, item),
      order: this.nextOrder(),
      change: "values",
      item,
    }));
  }
}

// ---------------------------------------------------------------------------------------------
// Waiting
// ---------------------------------------------------------------------------------------------

/** Waits until the condition holds, polling; throws after `limitMs`. */
export async function waitFor(
  condition: () => boolean,
  limitMs: number,
  what: string,
): Promise<void> {
  const deadline = performance.now() + limitMs;
  while (!condition()) {
    if (performance.now() > deadline) {
      throw new Error(`timed out after ${limitMs} ms waiting for ${what}`);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, POLL_MS));
  }
}

/**
 * A free TCP port of the loopback address, found by listening on port 0 and closing again. Another
 * process could take the port in between; the backend's start then fails with a ListenError.
 */
async function freePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, HOST, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error === undefined ? resolve() : reject(error))),
  );
  return port;
}

/** Waits until the first full refresh of the scale Cloud_Connection is applied. */
export function waitForFirstRefresh(backend: Backend): Promise<void> {
  return waitFor(
    () => backend.sync.state(CONNECTION)?.connectionStatus.lastSuccessfulRefresh != null,
    WAIT_LIMIT_MS,
    "the first full refresh",
  );
}

// ---------------------------------------------------------------------------------------------
// The scale hall
// ---------------------------------------------------------------------------------------------

/** The created backend of the scale hall, not yet started. */
export interface ScaleHall {
  readonly backend: Backend;
  readonly probe: AdapterProbe;
  /**
   * Signs a new User of `role` in through the sign-in routes and the fake Identity_Provider
   * (`test/support/signed-in-backend.ts`); the backend must have started. Every hall data request
   * and State_Sync socket of a benchmark sends the returned `cookie`, and every socket the
   * returned `origin`.
   */
  signIn(role: Role): Promise<SignedInUser>;
  /** Every problem that a backend component reported. */
  readonly problems: BackendProblem[];
  /** The temporary directory of the SQLite file. */
  readonly directory: string;
  /** Stops the backend and removes the temporary directory; idempotent. */
  dispose(): Promise<void>;
}

export interface ScaleHallOptions {
  /** Serve the built Rackwalk_Client at `/` from CLIENT_ASSETS_DIR. */
  readonly serveClient?: boolean;
}

/**
 * Creates the backend of the scale hall without starting it (the Simulated_Adapter generates the
 * world here), so that a benchmark can instrument it before `backend.start()`.
 */
export async function createScaleHall(options: ScaleHallOptions = {}): Promise<ScaleHall> {
  const directory = mkdtempSync(join(tmpdir(), "rackwalk-bench-"));
  const probe = new AdapterProbe();
  const problems: BackendProblem[] = [];
  try {
    // The port is chosen before the backend is created, so that `server.publicUrl` names the
    // origin that a browser sends in its `Origin` header (access-and-audit design choice 4).
    const port = await freePort();
    const signedIn = await createSignedInBackend(
      scaleHallConfig({
        publicUrl: `http://${HOST}:${port}`,
        ...(options.serveClient === true ? { clientAssetsDir: CLIENT_ASSETS_DIR } : {}),
      }),
      [computeExtension, fixtureExtension],
      { now: () => Date.now() },
      {
        baseDirectory: directory,
        sqlitePath: join(directory, "rackwalk.sqlite"),
        listen: { host: HOST, port },
        ticker: new FakeTicker(),
        env: {},
        adapterConstructors: { simulated: probingConstructor(probe) },
        onProblem: (problem) => problems.push(problem),
      },
    );
    const { backend } = signedIn;
    let disposed: Promise<void> | undefined;
    return {
      backend,
      probe,
      signIn: (role) => signedIn.signIn(role),
      problems,
      directory,
      dispose: () => {
        disposed ??= backend.stop().finally(() => {
          rmSync(directory, { recursive: true, force: true });
        });
        return disposed;
      },
    };
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

/** The started scale hall with its first full refresh applied. */
export interface StartedScaleHall extends ScaleHall {
  readonly address: BackendAddress;
  /** An Administrator signed in after the start, whose Session cookie a browser context carries. */
  readonly user: SignedInUser;
  /** The one Data_Hall of the scale hall. */
  readonly hallId: DataHallId;
  /** The Change_Events built from the first full read. */
  readonly changes: ScaleChanges;
  /**
   * Delivers the CHANGED_ITEMS Change_Events of one round through the probe at once, as the
   * Requirement 7 benchmark does, and gives them with the time just before the first was handed to
   * the State_Sync (`performance.now()`). Each round changes other Hall_Items.
   */
  deliverChangedItems(round: number): {
    readonly events: readonly ChangeEvent[];
    readonly deliveredAt: number;
  };
}

/**
 * Creates and starts the scale hall, serving the built client unless `serveClient` is false, and
 * waits for the first full refresh. Throws, with nothing left running, where the client is not
 * built, the backend does not start, or the scale hall does not hold exactly one Data_Hall.
 */
export async function startScaleHall(
  options: ScaleHallOptions & { readonly onProgress?: (step: string) => void } = {},
): Promise<StartedScaleHall> {
  const serveClient = options.serveClient ?? true;
  if (serveClient && !existsSync(join(CLIENT_ASSETS_DIR, "index.html"))) {
    throw new Error(
      `the built client is missing at ${CLIENT_ASSETS_DIR}; run \`npm run build --workspace=@rackwalk/client\` first`,
    );
  }
  const progress = options.onProgress ?? (() => {});
  progress("creating the backend (the Simulated_Adapter generates the world)");
  const hall = await createScaleHall({ serveClient });
  try {
    progress("starting the backend; waiting for the first full refresh");
    const address = await hall.backend.start();
    await waitForFirstRefresh(hall.backend);
    const raw = hall.probe.raw;
    if (raw === undefined) {
      throw new Error("expected the probe to record the full read");
    }
    const dataHalls = hall.backend.hallData.dataHallList().dataHalls;
    const hallId = dataHalls[0]?.id;
    if (dataHalls.length !== 1 || hallId === undefined) {
      throw new Error(`expected one Data_Hall, found ${dataHalls.length}`);
    }
    const changes = new ScaleChanges(raw);
    const user = await hall.signIn("Administrator");
    progress(`the scale hall ${hallId} is served at ${address.url}`);
    return {
      ...hall,
      address,
      user,
      hallId,
      changes,
      deliverChangedItems: (round) => {
        const events = changes.round(round);
        const deliveredAt = performance.now();
        hall.probe.deliver(events);
        return { events, deliveredAt };
      },
    };
  } catch (error) {
    await hall.dispose();
    throw error;
  }
}
