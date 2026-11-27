// The composition root of the Rackwalk_Backend (design.md, "Component map", "Request and update
// flows", and "Deployment shape"; Req 1.1, 1.19, 2.1, 3.19, 9.1). `createBackend` wires every
// component in one process and returns a `Backend` with `start` and `stop`, so that `main.ts`,
// the tests, and the benchmark run the same backend; only `main.ts` touches `process`.
//
// createBackend(config, modules, clock, options) checks everything before anything can listen
// (Req 1.19), in this order, and returns every fault of the first step that finds any:
// 1. `validateConfig` over the parsed JSON of the Backend_Configuration: the schema, the core
//    ranges, the credentials, and the Extension_Registry, which it builds once from `modules`
//    and loads the Extension_Declaration of every enabled Extension (Req 9.1).
// 2. The adapter types: a Cloud_Connection whose adapter type the build does not provide.
// 3. The Inventory_Service loads every Cloud_Connection (Req 1.1): its Cloud_Adapter behind a read
//    gate, its Capability_Set, and its credentials through the Secret_References. It makes no
//    provider request; an unreadable Secret_Reference marks only its Cloud_Connection Unavailable.
// 4. The storage opens the SQLite file and loads the stored Layout of every Data_Hall, which each
//    Cloud_Connection's initial WorldState carries as its Previous_Layout (Req 3.19). A stored row
//    that cannot be used is a `stored-layout-unreadable` problem: it is reported through
//    `onProblem` (the server log by default) and kept in `storedLayoutProblems` for
//    administration, and its Data_Hall is mapped as if nothing were stored (Req 3.20). A file
//    that cannot be opened is a `storage-unopenable` startup fault.
// 5. The State_Sync pipeline, the HallDataService, the Search_Service, the update hub, the refresh
//    scheduler, and the Fastify server, which does not listen yet. The State_Sync's one update
//    sink is `fanOut(hallData.sink, search.apply, hub.sink)`: the HallDataService first, so a
//    client that requests a Layout and state as soon as an update reaches it never receives a
//    response from before the update, then the Search_Service, then the hub.
//
// start() adds every Cloud_Connection to the State_Sync with its initial WorldState, which also
// subscribes to its Change_Events, indexes the initial states in the Search_Service, listens on
// the configured host and port, and then starts the scheduler, whose `start` runs the first
// refresh of every Cloud_Connection at once (Req 2.1). It resolves with the bound address. A
// second call returns the same promise; a call after `stop` rejects. Where listening fails, the
// backend stops itself and the promise rejects with a `ListenError` that names the address and
// the error code only.
//
// stop() stops in an order in which nothing writes to what is already closed:
// 1. the scheduler: no new attempt, every timer cancelled, and the attempts in flight awaited for
//    at most `stopTimeoutMs`, since an attempt that hangs at the provider would hold the shutdown
//    forever (`RefreshScheduler.stop`). A late result finds the State_Sync closed: the scheduler
//    records an `apply-failed` problem and nothing is applied or stored.
// 2. the State_Sync (`close`): every Change_Event subscription ends, which stops the
//    Simulated_Adapter's ticker, and every grouping window is dropped.
// 3. the server: every State_Sync socket is closed with 1001, then the HTTP server.
// 4. the storage.
// Every step runs even where one before it fails; the first failure is thrown at the end. stop()
// is idempotent: every call returns the same promise. It never exits the process.
//
// Paths. A relative `storage.sqlitePath`, a relative `secretStore.directory`, and a relative
// `server.clientAssetsDir` resolve against `baseDirectory`, which `main.ts` sets to the directory
// of the Backend_Configuration file, so the backend reads and writes the same files whatever the
// working directory. `:memory:` stays as it is. The directory of the SQLite file is created where
// it does not exist. Without `server.clientAssetsDir` the server serves no client
// (`create-server.ts`).
//
// Time. The clock is the third argument; the timers and the Simulated_Adapter's ticker come in the
// options, by default the production ones (`adapters/runtime.ts`), so tests run in-process on fake
// time. Only the bound on `stop` runs on real time, because it guards the shutdown of the process.
//
// No secret. Every fault and problem message is secret-free (the components guarantee it for
// theirs; the storage fault names the file and the error code only), and the server logs no
// request content (`create-server.ts`).
import { mkdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { dirname, resolve } from "node:path";
import type { ExtensionModule } from "@rackwalk/contract";
import type { FastifyInstance } from "fastify";
import {
  type AdapterConstructors,
  adapterTypeFaults,
  DEFAULT_ADAPTER_CONSTRUCTORS,
} from "./adapters/factory.js";
import {
  type AdapterRuntime,
  type Clock,
  intervalTicker,
  SYSTEM_TIMERS,
  type Timers,
} from "./adapters/runtime.js";
import type { SimulationTicker } from "./adapters/simulated/simulated-adapter.js";
import { SecretResolver } from "./config/secrets.js";
import { type LoadedConfig, type StartupFault, validateConfig } from "./config/validate-config.js";
import type { ExtensionRegistry } from "./extensions/registry.js";
import { HallDataService } from "./hall-data/hall-data-service.js";
import { type ConnectionRuntime, InventoryService } from "./inventory/inventory-service.js";
import { resolveLayoutOptions } from "./layout/options.js";
import { SearchService } from "./search/search-service.js";
import { createServer, type ServerLogLevel } from "./server/create-server.js";
import { SqliteStorage } from "./storage/sqlite-storage.js";
import { type StoredLayoutProblem, type StoredLayouts, storedLayoutOf } from "./storage/storage.js";
import { fanOut } from "./sync/fan-out.js";
import { currentDataHallsOf, type HubProblem, UpdateHub } from "./sync/hub.js";
import { RefreshScheduler, type SchedulerProblem } from "./sync/scheduler.js";
import { StateSync, type StateSyncProblem } from "./sync/state-sync.js";
import { createWorldState, type WorldSettings } from "./sync/world-state.js";

/** The default bound on the wait for the refresh attempts in flight at `stop`: 5 seconds. */
export const DEFAULT_STOP_TIMEOUT_MS = 5_000;

/** The SQLite file name that keeps the database in memory; it is not resolved as a path. */
const IN_MEMORY = ":memory:";

// ---------------------------------------------------------------------------------------------
// Faults and problems
// ---------------------------------------------------------------------------------------------

/** The SQLite file of the storage cannot be opened. Names the file and the error code only. */
export interface StorageFault {
  readonly type: "storage-unopenable";
  /** The absolute path of the SQLite file. */
  readonly path: string;
  readonly message: string;
}

/** A fault that keeps the Rackwalk_Backend from starting; `startupFaultReport` writes them. */
export type BackendStartupFault = StartupFault | StorageFault;

/** A problem of the running backend itself; none holds a credential value. */
export type BackendOwnProblem =
  | {
      /** The State_Sync's Change_Event sink threw inside an adapter's delivery. */
      readonly kind: "change-event-sink-failed";
      readonly problem: string;
    }
  | {
      /** A refresh attempt was still running when the bound on `stop` ran out. */
      readonly kind: "stop-timed-out";
      readonly problem: string;
    };

/** Every problem that the components of the backend record while it runs. */
export type BackendProblem =
  | StateSyncProblem
  | SchedulerProblem
  | HubProblem
  | StoredLayoutProblem
  | BackendOwnProblem;

/** Listening on the configured address failed. The message names the address and the code only. */
export class ListenError extends Error {
  readonly code: string | undefined;
  constructor(host: string, port: number, code: string | undefined) {
    super(
      `The Rackwalk_Backend cannot listen on ${host} port ${port}${code === undefined ? "" : ` (${code})`}`,
    );
    this.name = "ListenError";
    this.code = code;
  }
}

/** The code of a system error, such as `EADDRINUSE` or `SQLITE_NOTADB`; never its message. */
function errorCodeOf(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const { code } = error;
    if (typeof code === "string" && /^[A-Z][A-Z0-9_]*$/.test(code)) {
      return code;
    }
  }
  return undefined;
}

/** A short, secret-free description of a thrown value: its code or name, never its message. */
function describe(error: unknown): string {
  return errorCodeOf(error) ?? (error instanceof Error ? error.name : "a non-error value");
}

// ---------------------------------------------------------------------------------------------
// Options and the Backend
// ---------------------------------------------------------------------------------------------

export interface CreateBackendOptions {
  /**
   * The directory against which a relative SQLite file path, a relative secret store directory,
   * and a relative client assets directory resolve; `main.ts` gives the directory of the
   * Backend_Configuration file. `process.cwd()` by default.
   */
  readonly baseDirectory?: string;
  /** The SQLite file in place of the configured one, for example a temporary file in tests. */
  readonly sqlitePath?: string;
  /** The host and port in place of the configured ones; port 0 picks a free port. */
  readonly listen?: { readonly host?: string; readonly port?: number };
  /** The one-shot timers of the adapters, the State_Sync, and the scheduler. */
  readonly timers?: Timers;
  /** The Simulated_Adapter's Change_Event ticker; a one-second interval by default. */
  readonly ticker?: SimulationTicker;
  /** The environment that `env` Secret_References read; `process.env` by default. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** The registered adapter types; the Simulated_Adapter only by default. */
  readonly adapterConstructors?: AdapterConstructors;
  /** Chooses a Simulated_Adapter seed where the settings configure none; random by default. */
  readonly chooseSeed?: () => number;
  /** The server's log level; `"off"` by default, and `main.ts` turns it on. */
  readonly logLevel?: ServerLogLevel;
  /** Receives every problem; by default each is logged as a warning by the server's logger. */
  readonly onProblem?: (problem: BackendProblem) => void;
  /** The bound on the wait for the refresh attempts in flight at `stop`. */
  readonly stopTimeoutMs?: number;
  /** How long the server waits for a socket's close handshake at `stop`. */
  readonly closeGracePeriodMs?: number;
}

/** Where the backend listens once started. */
export interface BackendAddress {
  readonly host: string;
  readonly port: number;
  /** The base URL of the HTTP routes, such as `http://127.0.0.1:8080`. */
  readonly url: string;
}

/** The wired Rackwalk_Backend. The components are exposed for tests, the benchmark, and later specs. */
export interface Backend {
  readonly config: LoadedConfig;
  readonly registry: ExtensionRegistry;
  readonly inventory: InventoryService;
  readonly sync: StateSync;
  readonly hallData: HallDataService;
  readonly search: SearchService;
  readonly hub: UpdateHub;
  readonly server: FastifyInstance;
  /** The SQLite file in use, resolved, or `:memory:`. */
  readonly sqlitePath: string;
  /** The stored rows that were not used as a Previous_Layout at startup, for administration. */
  readonly storedLayoutProblems: readonly StoredLayoutProblem[];
  /** Starts the State_Sync, listens, and runs the first refresh of every Cloud_Connection. */
  start(): Promise<BackendAddress>;
  /** Stops everything in order (file header); idempotent. */
  stop(): Promise<void>;
}

/** The started backend, or every startup fault found. */
export type CreateBackendResult =
  | { readonly ok: true; readonly backend: Backend }
  | { readonly ok: false; readonly faults: readonly BackendStartupFault[] };

/** The path of the SQLite file: the override, else the configured path against the base. */
function sqlitePathOf(
  configured: string,
  override: string | undefined,
  baseDirectory: string,
): string {
  const path = override ?? configured;
  return path === IN_MEMORY ? path : resolve(baseDirectory, path);
}

/** Opens the storage, creating the file's directory where needed, or gives the storage fault. */
function openStorage(
  path: string,
):
  | { readonly ok: true; readonly storage: SqliteStorage }
  | { readonly ok: false; fault: StorageFault } {
  try {
    if (path !== IN_MEMORY) {
      mkdirSync(dirname(path), { recursive: true });
    }
    return { ok: true, storage: SqliteStorage.open(path) };
  } catch (error) {
    const code = errorCodeOf(error);
    return {
      ok: false,
      fault: {
        type: "storage-unopenable",
        path,
        message:
          `The SQLite file ${JSON.stringify(path)} of the storage cannot be opened` +
          `${code === undefined ? "" : ` (${code})`}; check storage.sqlitePath`,
      },
    };
  }
}

/** The base URL of an address; an IPv6 host goes in brackets. */
function urlOf(host: string, port: number): string {
  return `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
}

/** Waits for the promise for at most `ms` of real time; resolves false where the time ran out. */
async function within(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((done) => {
    timer = setTimeout(() => done(false), ms);
  });
  try {
    return await Promise.race([promise.then(() => true), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------------------------
// createBackend
// ---------------------------------------------------------------------------------------------

/**
 * Checks the Backend_Configuration and wires the backend without listening (file header). Every
 * startup fault is returned, never thrown; nothing is left open where one is found.
 *
 * @param config The parsed JSON of the Backend_Configuration file (`readConfigFile`).
 * @param modules The compiled Extension modules: `EXTENSION_MODULES` in production.
 * @param clock The clock of the adapters, the State_Sync, and the scheduler.
 */
export async function createBackend(
  config: unknown,
  modules: readonly ExtensionModule[],
  clock: Clock,
  options: CreateBackendOptions = {},
): Promise<CreateBackendResult> {
  // 1. The Backend_Configuration and the Extension_Registry (Req 1.19, 9.1).
  const validated = validateConfig(config, modules);
  if (!validated.ok) {
    return validated;
  }
  const loaded = validated.config;
  const { registry, parsed } = loaded;

  // 2. The adapter types.
  const constructors = options.adapterConstructors ?? DEFAULT_ADAPTER_CONSTRUCTORS;
  const typeFaults = adapterTypeFaults(loaded.cloudConnections, constructors);
  if (typeFaults.length > 0) {
    return { ok: false, faults: typeFaults };
  }

  // 3. The Cloud_Connections (Req 1.1).
  const baseDirectory = options.baseDirectory ?? process.cwd();
  const runtime: AdapterRuntime = {
    clock,
    timers: options.timers ?? SYSTEM_TIMERS,
    ticker: options.ticker ?? intervalTicker(),
  };
  // Bound once the server exists, so the components' problems reach its logger by default.
  let report: (problem: BackendProblem) => void = options.onProblem ?? (() => {});
  const onProblem = (problem: BackendProblem): void => report(problem);

  const inventory = new InventoryService({
    registry,
    runtime,
    secrets: new SecretResolver({
      ...(options.env !== undefined ? { env: options.env } : {}),
      storeDirectory:
        parsed.secretStore === undefined
          ? undefined
          : resolve(baseDirectory, parsed.secretStore.directory),
    }),
    constructors,
    ...(options.chooseSeed !== undefined ? { chooseSeed: options.chooseSeed } : {}),
    onSinkError: (error) =>
      onProblem({
        kind: "change-event-sink-failed",
        problem: `The State_Sync could not receive a Change_Event (${describe(error)}).`,
      }),
  });
  const registration = await inventory.load(loaded.cloudConnections);
  if (!registration.ok) {
    return registration;
  }
  const connections = registration.connections;

  // 4. The storage and the stored Layouts (Req 3.18, 3.19).
  const sqlitePath = sqlitePathOf(parsed.storage.sqlitePath, options.sqlitePath, baseDirectory);
  const opened = openStorage(sqlitePath);
  if (!opened.ok) {
    return { ok: false, faults: [opened.fault] };
  }
  const storage = opened.storage;

  try {
    const stored = storage.loadLayouts();

    // 5. The pipeline, the services, the hub, the scheduler, and the server.
    const sync: StateSync = new StateSync({
      clock,
      timers: runtime.timers,
      storage,
      sink: (emission) => sink(emission),
      onProblem,
    });
    const hallData = new HallDataService({ source: sync, registry });
    const search = new SearchService(registry);
    const hub = new UpdateHub({ isDataHall: currentDataHallsOf(sync), onProblem });
    const sink = fanOut(hallData.sink, (emission) => search.apply(emission), hub.sink);
    const scheduler = new RefreshScheduler({
      inventory,
      sync,
      clock,
      timers: runtime.timers,
      connections: connections.map(({ connection }) => ({
        connectionId: connection.id,
        refreshInterval: loaded.refreshInterval,
      })),
      onProblem,
    });
    const server = await createServer({
      hub,
      logLevel: options.logLevel ?? "off",
      hallRoutes: { hallData, search },
      ...(parsed.server.clientAssetsDir !== undefined
        ? { clientAssetsDir: resolve(baseDirectory, parsed.server.clientAssetsDir) }
        : {}),
      ...(options.closeGracePeriodMs !== undefined
        ? { closeGracePeriodMs: options.closeGracePeriodMs }
        : {}),
    });
    if (options.onProblem === undefined) {
      report = (problem) => {
        const connectionId = "connectionId" in problem ? problem.connectionId : undefined;
        server.log.warn(
          { problemKind: problem.kind, ...(connectionId !== undefined ? { connectionId } : {}) },
          problem.problem,
        );
      };
    }
    for (const problem of stored.problems) {
      onProblem(problem);
    }

    return {
      ok: true,
      backend: wire({
        loaded,
        inventory,
        connections,
        stored,
        storage,
        sync,
        hallData,
        search,
        hub,
        scheduler,
        server,
        sqlitePath,
        host: options.listen?.host ?? parsed.server.host,
        port: options.listen?.port ?? parsed.server.port,
        stopTimeoutMs: options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS,
        onProblem,
      }),
    };
  } catch (error) {
    storage.close();
    throw error;
  }
}

interface Parts {
  readonly loaded: LoadedConfig;
  readonly inventory: InventoryService;
  readonly connections: readonly ConnectionRuntime[];
  readonly stored: StoredLayouts;
  readonly storage: SqliteStorage;
  readonly sync: StateSync;
  readonly hallData: HallDataService;
  readonly search: SearchService;
  readonly hub: UpdateHub;
  readonly scheduler: RefreshScheduler;
  readonly server: FastifyInstance;
  readonly sqlitePath: string;
  readonly host: string;
  readonly port: number;
  readonly stopTimeoutMs: number;
  readonly onProblem: (problem: BackendProblem) => void;
}

/** The `Backend` over the wired parts, with `start` and `stop` (file header). */
function wire(parts: Parts): Backend {
  const { loaded, sync, search, scheduler, server, storage } = parts;
  const settings: WorldSettings = {
    registry: loaded.registry,
    layoutOptions: resolveLayoutOptions({
      registry: loaded.registry,
      config: loaded.parsed,
      layoutDefinition: null,
    }),
    layoutDefinition: null,
    configuredRules: loaded.parsed.healthRules,
  };
  let starting: Promise<BackendAddress> | undefined;
  let stopping: Promise<void> | undefined;

  const start = async (): Promise<BackendAddress> => {
    for (const { connection, capabilitySet, adapter } of parts.connections) {
      const initial = createWorldState({
        connectionId: connection.id,
        connectionName: connection.name,
        settings,
        capabilitySet,
        refreshInterval: loaded.refreshInterval,
        storedLayout: storedLayoutOf(parts.stored, connection.id),
      });
      sync.addConnection(initial, adapter);
      search.load(initial);
    }
    try {
      await server.listen({ host: parts.host, port: parts.port });
    } catch (error) {
      const failure = new ListenError(parts.host, parts.port, errorCodeOf(error));
      // A `stop` that came meanwhile waits for this start and then shuts down itself.
      if (stopping === undefined) {
        stopping = shutdown(false);
        await stopping.catch(() => undefined);
      }
      throw failure;
    }
    const address = server.server.address() as AddressInfo;
    // Req 2.1: the scheduler's start runs the first refresh of every Cloud_Connection at once.
    // Where `stop` came while the server began to listen, no refresh starts.
    if (stopping === undefined) {
      scheduler.start();
    }
    return { host: parts.host, port: address.port, url: urlOf(parts.host, address.port) };
  };

  const shutdown = async (afterStart: boolean): Promise<void> => {
    // A start in progress finishes (or fails) first, so nothing it opens is left open.
    if (afterStart && starting !== undefined) {
      await starting.catch(() => undefined);
    }
    let failure: unknown;
    const step = async (run: () => unknown): Promise<void> => {
      try {
        await run();
      } catch (error) {
        failure ??= error;
      }
    };
    await step(async () => {
      if (!(await within(scheduler.stop(), parts.stopTimeoutMs))) {
        parts.onProblem({
          kind: "stop-timed-out",
          problem: `A refresh attempt was still running ${parts.stopTimeoutMs} ms after the shutdown began; its result is not applied.`,
        });
      }
    });
    await step(() => sync.close());
    await step(() => server.close());
    await step(() => storage.close());
    if (failure !== undefined) {
      throw failure;
    }
  };

  const stop = (): Promise<void> => {
    stopping ??= shutdown(true);
    return stopping;
  };

  return {
    config: loaded,
    registry: loaded.registry,
    inventory: parts.inventory,
    sync,
    hallData: parts.hallData,
    search,
    hub: parts.hub,
    server,
    sqlitePath: parts.sqlitePath,
    storedLayoutProblems: parts.stored.problems,
    start(): Promise<BackendAddress> {
      if (stopping !== undefined) {
        return Promise.reject(new Error("The Rackwalk_Backend was stopped and cannot start again"));
      }
      starting ??= start();
      return starting;
    },
    stop,
  };
}
