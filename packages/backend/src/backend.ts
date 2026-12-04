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
// 3. The storage opens the SQLite file (a file that cannot be opened is a `storage-unopenable`
//    startup fault) and loads the stored Layout of every Data_Hall, which each Cloud_Connection's
//    initial WorldState carries as its Previous_Layout (Req 3.19). A stored row that cannot be
//    used is a `stored-layout-unreadable` problem: it is reported through `onProblem` (the server
//    log by default) and kept in `storedLayoutProblems` for administration, and its Data_Hall is
//    mapped as if nothing were stored (Req 3.20). Over the storage come administration's
//    SavedConnectionStore, with the saved Cloud_Connections (administration Req 1.7), and the
//    DefinitionStore, with the applied Layout_Definitions and Topology_Definitions (administration
//    Req 3.14, 5.14); their unusable rows are problems too. A configured identifier that a saved
//    Cloud_Connection holds is an `id-collision` fault naming both (administration design
//    choice 3); otherwise every configured identifier is recorded in `used_connection_id`.
// 3a. The Inventory_Service loads every Cloud_Connection (Req 1.1), the configured ones and then
//    the saved ones: its Cloud_Adapter behind a read gate, its Capability_Set, and its credentials
//    through the Secret_References. The SavedSecretResolver decrypts a `saved` reference under
//    `storage.credentialKey` and hands every other to the base SecretResolver (administration
//    design choice 2). It makes no provider request; an unreadable Secret_Reference marks only its
//    Cloud_Connection Unavailable. Its `topology` reads the DefinitionStore (administration
//    Req 5.12). Before it (keyless-connections design choices 4, 5, 7, and 10): the ExternalIdStore;
//    the Rackwalk_Entra_App's credential, resolved through its Secret_Reference, where an
//    unreadable one is a startup fault, and whose `azure` constructor and flow
//    (`entraAppAdapters`) replace the given ones; the ConnectionDraftStore; and the vault with the
//    QuickConnectReaders, to which the vault's notices fan out beside the existing listener. The
//    end of a Session also drops its ConnectionDrafts and stops the DevicePoller's polls of its
//    pending Cloud_Sign_Ins; the DevicePoller, which the Cloud_Identity routes build, stops every
//    poll when the server closes. The deletion of a Cloud_Connection stops its reader.
// 4. The Auth_Service's startup step (access-and-audit design choice 19): the Identity_Provider
//    client secret is resolved through its Secret_Reference (`client-secret-unreadable`, Req 5.3,
//    5.5) and the `OpenIdClient` is built over it, unless the test option `identityProvider`
//    gives the client; outside the test option `plainHttpForTests`, the TLS certificate chain is
//    read from `server.tls.certificateFile` and the private key through its Secret_Reference
//    (`tls-unreadable`). The faults of both are returned together. Then the audit output that
//    `audit.output` names is opened for append (`audit-output-unwritable`, Req 5.6). Each fault
//    names the setting, the file, or the Secret_Reference, never a credential value.
//    Over them (in step 5) come the AuditLog, the SessionClients, the pending Cloud_Sign_Ins, the
//    CloudIdentityVault, and the SessionStore with the Session limits of `access`. The server's
//    access gate looks every request's Session up in that store (Req 1.1, 1.2), and the sign-in
//    routes (with `access.roleGroups`), the Session routes, and the Cloud_Identity routes are
//    registered after the gate. The vault's listener turns an expiry into the
//    `cloud-identity-expired` Audit_Entry and the `cloud-identities` push (Req 3.8, 4.2); the
//    routes and the SessionStore write every other Cloud_Identity and Session entry. The
//    problems of the AuditLog, the SessionStore, and the vault reach `onProblem`.
//    The OperationService (vm-operations) comes after the vault and the State_Sync: it is the
//    State_Sync's step listener (bound late, since the State_Sync is built first), the SessionStore
//    ends its Session lists, the vault's `connected` notice clears its cached
//    Operation_Permissions, the AdministrationService's delete fails a deleted Cloud_Connection's
//    Operations, and its routes are registered after the admin routes.
// 5. The State_Sync pipeline, whose `layoutDefinitions` source is the DefinitionStore, the
//    HallDataService, the Search_Service, the update hub, the refresh scheduler, the
//    AdministrationService, and the Fastify server, which does not listen yet; the admin routes
//    are registered after the Cloud_Identity routes. The State_Sync's one update
//    sink is `fanOut(hallData.sink, search.apply, hub.sink)`: the HallDataService first, so a
//    client that requests a Layout and state as soon as an update reaches it never receives a
//    response from before the update, then the Search_Service, then the hub.
// Where a step after 3 finds a fault, the storage and an opened audit output are closed again.
//
// start() adds every Cloud_Connection to the State_Sync with its initial WorldState, which carries
// the applied Layout_Definitions of its Data_Halls (administration Req 3.14) and also
// subscribes to its Change_Events, indexes the initial states in the Search_Service, starts the
// OperationService, which tracks the stored active Operations again (vm-operations Req 5.25), listens on
// the configured host and port, and then starts the 1-second Session sweeper (design choice 5)
// and the scheduler, whose `start` runs the first refresh of every Cloud_Connection at once
// (Req 2.1), and then the Inventory_Service's activity reads, each on its own timer, whose values
// reach the State_Sync through `activitySink` (hall-polish Req 26.5, 26.14). It resolves with the
// bound address. A
// second call returns the same promise; a call after `stop` rejects. Where listening fails, the
// backend stops itself and the promise rejects with a `ListenError` that names the address and
// the error code only.
//
// stop() stops in an order in which nothing writes to what is already closed:
// 1. the scheduler: no new attempt, every timer cancelled, and the attempts in flight awaited for
//    at most `stopTimeoutMs`, since an attempt that hangs at the provider would hold the shutdown
//    forever (`RefreshScheduler.stop`). A late result finds the State_Sync closed: the scheduler
//    records an `apply-failed` problem and nothing is applied or stored. The Inventory_Service's
//    activity reads stop with it (`stopActivity`), bounded the same way; their late results are
//    dropped.
// 1a. the OperationService (`close`): every timer stops; the stored rows stay for the next start.
// 2. the State_Sync (`close`): every Change_Event subscription ends, which stops the
//    Simulated_Adapter's ticker, and every grouping window is dropped.
// 3. the Sessions (access-and-audit design choice 20): the sweeper stops, and `endAll` ends every
//    open Session, which writes its `session-end` Audit_Entry, deletes and revokes its
//    Cloud_Identities, and closes its sockets with 4401; bounded by `stopTimeoutMs`.
// 4. the server: every remaining State_Sync socket is closed with 1001, then the HTTP server.
// 5. the audit output, after the server, so every Audit_Entry of a request is written.
// 6. the storage.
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
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { dirname, resolve } from "node:path";
import {
  type AuditOutputConfig,
  activityIntervalSecondsOf,
  CLOUD_IDENTITIES_MESSAGE_TYPE,
  CORE_SETTING_RANGES,
  type ExtensionModule,
  type IdentityProviderConfig,
  type TlsConfig,
} from "@rackwalk/contract";
import type { FastifyInstance } from "fastify";
import {
  type AdapterConstructors,
  adapterTypeFaults,
  type CloudSignInFlows,
  DEFAULT_ADAPTER_CONSTRUCTORS,
  DEFAULT_CLOUD_SIGN_IN_FLOWS,
} from "./adapters/factory.js";
import type { EntraAppProductionAdapters } from "./adapters/production-adapters.js";
import {
  type AdapterRuntime,
  type Clock,
  intervalTicker,
  SYSTEM_TIMERS,
  type Timers,
} from "./adapters/runtime.js";
import type { SimulationTicker } from "./adapters/simulated/simulated-adapter.js";
import {
  type AdministrationProblem,
  AdministrationService,
} from "./administration/administration-service.js";
import { DefinitionStore } from "./administration/definition-store.js";
import { ExternalIdStore } from "./administration/external-id.js";
import { ConsoleLinkRecords } from "./administration/records.js";
import { registerAdminRoutes } from "./administration/routes.js";
import { SavedConnectionStore } from "./administration/saved-connection-store.js";
import { SavedSecretResolver } from "./administration/saved-secret-resolver.js";
import { type AuditLog, type AuditLogProblem, createAuditLog } from "./audit/audit-log.js";
import { type AuditOutput, FileAuditOutput, StdoutAuditOutput } from "./audit/audit-output.js";
import type { DevicePoller } from "./auth/cloud-identity/device-poller.js";
import { type ConnectionDraftProblem, ConnectionDraftStore } from "./auth/cloud-identity/drafts.js";
import { PendingCloudSignInStore } from "./auth/cloud-identity/flow.js";
import { registerCloudIdentityRoutes } from "./auth/cloud-identity/routes.js";
import {
  CloudIdentityVault,
  type VaultNotice,
  type VaultProblem,
} from "./auth/cloud-identity/vault.js";
import { type IdentityProviderClient, OpenIdClient } from "./auth/identity-provider.js";
import { SessionClients } from "./auth/session-clients.js";
import { registerSessionRoutes } from "./auth/session-routes.js";
import {
  type SessionLimits,
  SessionStore,
  type SessionStoreProblem,
} from "./auth/session-store.js";
import { registerSignInRoutes } from "./auth/sign-in-routes.js";
import { type ResolvedEntraApp, resolveEntraApp } from "./config/load-config.js";
import { SecretResolver, type SecretValue } from "./config/secrets.js";
import {
  connectionIdCollisionFaults,
  type LoadedConfig,
  type StartupFault,
  validateConfig,
} from "./config/validate-config.js";
import type { ExtensionRegistry } from "./extensions/registry.js";
import { HallDataService } from "./hall-data/hall-data-service.js";
import { type ConnectionRuntime, InventoryService } from "./inventory/inventory-service.js";
import {
  QuickConnectReaders,
  type QuickConnectReadersProblem,
} from "./inventory/quick-connect-readers.js";
import { resolveLayoutOptions } from "./layout/options.js";
import { OperationService, type OperationServiceProblem } from "./operations/operation-service.js";
import { registerOperationRoutes } from "./operations/routes.js";
import { SearchService } from "./search/search-service.js";
import { createServer, type ServerLogLevel, type ServerTls } from "./server/create-server.js";
import { SqliteStorage } from "./storage/sqlite-storage.js";
import {
  type StoredConnectionProblem,
  type StoredDefinitionProblem,
  type StoredLayoutProblem,
  type StoredLayouts,
  storedLayoutOf,
  storedMiddleOutOf,
} from "./storage/storage.js";
import { fanOut } from "./sync/fan-out.js";
import { currentDataHallsOf, type HubProblem, UpdateHub } from "./sync/hub.js";
import { activitySink, RefreshScheduler, type SchedulerProblem } from "./sync/scheduler.js";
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

/**
 * The Identity_Provider client secret, the TLS material, or the audit output cannot be used at
 * startup (access-and-audit design choice 19; Req 1.9, 5.5, 5.6). Names the setting and the file
 * or the Secret_Reference, never a value.
 */
export interface AccessStartupFault {
  readonly type: "client-secret-unreadable" | "tls-unreadable" | "audit-output-unwritable";
  /**
   * The setting at fault, such as `access.identityProvider.clientSecret`,
   * `server.tls.privateKey`, or `audit.output`.
   */
  readonly setting: string;
  readonly message: string;
}

/** A fault that keeps the Rackwalk_Backend from starting; `startupFaultReport` writes them. */
export type BackendStartupFault = StartupFault | StorageFault | AccessStartupFault;

/**
 * The public URL of a backend under `plainHttpForTests` whose configuration names none: the
 * origin that the access gate expects of state-changing requests and socket upgrades.
 */
export const PLAIN_HTTP_TEST_PUBLIC_URL = "http://localhost";

/** A problem of the running backend itself; none holds a credential value. */
export type BackendOwnProblem =
  | {
      /** The State_Sync's Change_Event sink threw inside an adapter's delivery. */
      readonly kind: "change-event-sink-failed";
      readonly problem: string;
    }
  | {
      /**
       * A refresh attempt, or the end of the Sessions with the provider's revocations, was still
       * running when the bound on `stop` ran out.
       */
      readonly kind: "stop-timed-out";
      readonly problem: string;
    }
  | {
      /**
       * The CloudIdentityVault recorded a problem (`VaultProblem`): a failed or slow revocation,
       * a renewal that threw, a listener that threw, or a connect for another User's Session.
       * Names the Cloud_Connection and an error code only.
       */
      readonly kind: "cloud-identity-problem";
      readonly vaultProblem: VaultProblem["kind"];
      readonly connectionId: VaultProblem["connectionId"];
      readonly errorCode: string;
      readonly problem: string;
    }
  | {
      /**
       * The revocation of a dropped ConnectionDraft's Cloud_Identity failed or took longer than
       * 5 seconds (keyless-connections design choice 5). Names an error code only.
       */
      readonly kind: "connection-draft-revoke-failed";
      readonly connectionId: ConnectionDraftProblem["connectionId"];
      readonly errorCode: string;
      readonly problem: string;
    }
  | {
      /**
       * The `cloud-identity-expired` Audit_Entry of an expired Cloud_Identity was not written:
       * the output did not accept it, or the Session or the Cloud_Connection was no longer known.
       */
      readonly kind: "cloud-identity-expiry-unrecorded";
      readonly connectionId: VaultProblem["connectionId"];
      readonly problem: string;
    };

/** Every problem that the components of the backend record while it runs. */
export type BackendProblem =
  | StateSyncProblem
  | SchedulerProblem
  | HubProblem
  | StoredLayoutProblem
  | StoredConnectionProblem
  | StoredDefinitionProblem
  | AdministrationProblem
  | AuditLogProblem
  | SessionStoreProblem
  | OperationServiceProblem
  | QuickConnectReadersProblem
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
  /**
   * The Cloud_Sign_In flow of each adapter type; the simulated flow only by default
   * (`DEFAULT_CLOUD_SIGN_IN_FLOWS`). Administration registers the flows of its Production_Adapters
   * here; tests pass flows with expiring credentials.
   */
  readonly cloudSignInFlows?: CloudSignInFlows;
  /**
   * Builds the adapter constructors and Cloud_Sign_In flows that run through the
   * Rackwalk_Entra_App (keyless-connections design choices 12 and 13), where the
   * Backend_Configuration names one: `main.ts` gives `entraAppProductionAdapters`. Each replaces
   * the one of the same adapter type in `adapterConstructors` and `cloudSignInFlows`, and only
   * where those hold that type. The app's credential is resolved at startup whether or not this
   * is given, and an unreadable one aborts startup.
   */
  readonly entraAppAdapters?: (app: ResolvedEntraApp) => EntraAppProductionAdapters;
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
  /**
   * A test option that no Backend_Configuration can set: accept a configuration without
   * `server.tls` and a `server.publicUrl` that does not use `https` (access-and-audit design
   * choice 14). Off by default.
   */
  readonly plainHttpForTests?: boolean;
  /**
   * A test option that no Backend_Configuration can set: the audit output in place of the one
   * that `audit.output` names, such as a MemoryAuditOutput. `createBackend` opens it.
   */
  readonly auditOutput?: AuditOutput;
  /**
   * A test option that no Backend_Configuration can set: the Identity_Provider client in place of
   * the `OpenIdClient` over `access.identityProvider`, such as a FakeIdentityProvider, or an
   * `OpenIdClient` against an in-process test issuer. Only the `OpenIdClient` that `createBackend`
   * builds uses the client secret, so with this option the client secret is not resolved.
   */
  readonly identityProvider?: IdentityProviderClient;
  /**
   * A test option that no Backend_Configuration can set: the ARM endpoint of the readers shell's
   * Azure qualifying check (`Microsoft.Authorization/permissions`) in place of the
   * Cloud_Connection's own, such as a fake ARM. The Cloud_Connection's endpoint by default.
   */
  readonly quickConnectArmEndpoint?: string;
}

/** Where the backend listens once started. */
export interface BackendAddress {
  readonly host: string;
  readonly port: number;
  /**
   * The base URL of the routes, such as `https://127.0.0.1:8443`, or `http://` under
   * `plainHttpForTests`.
   */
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
  /** The Sessions, which the access gate looks every request up in (access-and-audit). */
  readonly sessions: SessionStore;
  /** The Audit_Log over the opened audit output. */
  readonly audit: AuditLog;
  /** The Cloud_Identity credentials of each Session. */
  readonly vault: CloudIdentityVault;
  /** The Operation_Service: Operation requests, tracking, and Operation_Permissions (vm-operations). */
  readonly operations: OperationService;
  /** The Cloud_Connection management and the definitions of the admin routes (administration). */
  readonly administration: AdministrationService;
  /** The ConnectionDrafts of the Administrators' Sessions (keyless-connections design choice 5). */
  readonly drafts: ConnectionDraftStore;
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

/**
 * Reads the TLS certificate chain from its file and resolves the private key through its
 * Secret_Reference (design choice 19), or gives the `tls-unreadable` faults.
 */
async function readServerTls(
  tls: TlsConfig,
  baseDirectory: string,
  secrets: SecretResolver,
): Promise<
  | { readonly ok: true; readonly tls: ServerTls }
  | { readonly ok: false; readonly faults: readonly AccessStartupFault[] }
> {
  const faults: AccessStartupFault[] = [];
  const certificatePath = resolve(baseDirectory, tls.certificateFile);
  let certificateChain: Buffer | undefined;
  try {
    certificateChain = await readFile(certificatePath);
  } catch (error) {
    const code = errorCodeOf(error);
    faults.push({
      type: "tls-unreadable",
      setting: "server.tls.certificateFile",
      message:
        `The TLS certificate file ${JSON.stringify(certificatePath)} that server.tls.certificateFile ` +
        `names cannot be read${code === undefined ? "" : ` (${code})`}`,
    });
  }
  let privateKey: ServerTls["privateKey"] | undefined;
  // A plain-text key is a `plain-text-credential` fault of `validateConfig`, so a reference is here.
  const reference = tls.privateKey.secretRef;
  if (reference === undefined) {
    faults.push({
      type: "tls-unreadable",
      setting: "server.tls.privateKey",
      message: "The setting server.tls.privateKey names no Secret_Reference",
    });
  } else {
    const resolved = await secrets.resolve(reference);
    if (resolved.ok) {
      privateKey = resolved.value;
    } else {
      faults.push({
        type: "tls-unreadable",
        setting: "server.tls.privateKey",
        message: `The TLS private key of server.tls.privateKey cannot be read: ${resolved.error.message}`,
      });
    }
  }
  if (certificateChain === undefined || privateKey === undefined) {
    return { ok: false, faults };
  }
  return { ok: true, tls: { certificateChain, privateKey } };
}

/**
 * Resolves the Identity_Provider client secret through its Secret_Reference (Req 5.3), or gives
 * the `client-secret-unreadable` fault, which names the Secret_Reference only (Req 5.5).
 */
async function readClientSecret(
  identityProvider: IdentityProviderConfig,
  secrets: SecretResolver,
): Promise<
  | { readonly ok: true; readonly value: SecretValue }
  | { readonly ok: false; readonly fault: AccessStartupFault }
> {
  const setting = "access.identityProvider.clientSecret";
  // A plain-text secret is a `plain-text-credential` fault of `validateConfig` (Req 5.4).
  const reference = identityProvider.clientSecret.secretRef;
  if (reference === undefined) {
    return {
      ok: false,
      fault: {
        type: "client-secret-unreadable",
        setting,
        message: `The setting ${setting} names no Secret_Reference`,
      },
    };
  }
  const resolved = await secrets.resolve(reference);
  if (resolved.ok) {
    return { ok: true, value: resolved.value };
  }
  return {
    ok: false,
    fault: {
      type: "client-secret-unreadable",
      setting,
      // The SecretReferenceError message names the Secret_Reference, never a value.
      message: `The Identity_Provider client secret of ${setting} cannot be read: ${resolved.error.message}`,
    },
  };
}

/** The output that `audit.output` names; a relative file resolves against the base directory. */
function configuredAuditOutput(config: AuditOutputConfig, baseDirectory: string): AuditOutput {
  return "file" in config
    ? new FileAuditOutput({ path: resolve(baseDirectory, config.file) })
    : new StdoutAuditOutput();
}

/** Opens the audit output, or gives the `audit-output-unwritable` fault (Req 5.6). */
async function openAuditOutput(
  output: AuditOutput,
  config: AuditOutputConfig | undefined,
): Promise<AccessStartupFault | undefined> {
  try {
    await output.open();
    return undefined;
  } catch (error) {
    const code = errorCodeOf(error);
    const where =
      config === undefined
        ? "The audit output"
        : "file" in config
          ? `The audit file ${JSON.stringify(config.file)} that audit.output names`
          : "The standard output that audit.output names";
    return {
      type: "audit-output-unwritable",
      setting: "audit.output",
      message: `${where} cannot be opened for writing${code === undefined ? "" : ` (${code})`}`,
    };
  }
}

/** The Session limits in milliseconds from the `access` section (Req 1.7, 1.14). */
function sessionLimitsOf(access: LoadedConfig["parsed"]["access"]): SessionLimits {
  const R = CORE_SETTING_RANGES;
  const minutes = access?.sessionIdleTimeoutMinutes ?? R.sessionIdleTimeout.default;
  const hours = access?.sessionMaxLifetimeHours ?? R.sessionMaxLifetime.default;
  return { idleTimeout: minutes * 60_000, maxLifetime: hours * 3_600_000 };
}

/** A problem of the vault as a backend problem, with a secret-free text (file header). */
function vaultProblemOf(problem: VaultProblem): BackendProblem {
  return {
    kind: "cloud-identity-problem",
    vaultProblem: problem.kind,
    connectionId: problem.connectionId,
    errorCode: problem.errorCode,
    problem: `The Cloud_Identity vault recorded ${problem.kind} (${problem.errorCode}).`,
  };
}

/** What the listener of the vault's notices uses. */
interface CloudIdentityNoticeParts {
  readonly vault: Pick<CloudIdentityVault, "status">;
  readonly sessions: Pick<SessionStore, "peek">;
  readonly sessionClients: Pick<SessionClients, "send">;
  readonly audit: Pick<AuditLog, "write">;
  readonly inventory: Pick<InventoryService, "connection">;
  readonly operations: Pick<OperationService, "cloudIdentityConnected">;
  readonly onProblem: (problem: BackendProblem) => void;
}

/**
 * The listener of the vault's notices (access-and-audit design choice 11; Req 3.8, 3.9, 4.2).
 * Only an expiry is an event that no request causes: the listener pushes the Session's new
 * Cloud_Identity status to its sockets and writes the `cloud-identity-expired` Audit_Entry with
 * the Session's User, Role, and most recent client IP address (design choice 13). The Cloud_Identity
 * routes write the entries of a connect and a disconnect and push their status, and the
 * SessionStore writes the entry of a Session end, so the `connected` and `removed` notices write
 * nothing here. A `connected` notice clears the Operation_Service's cached Operation_Permissions
 * of the pair (vm-operations Req 6.6). A renewal failure leaves the Cloud_Identity connected until its expiry, so its
 * status does not change and nothing is pushed.
 */
function cloudIdentityNoticeHandler(
  parts: CloudIdentityNoticeParts,
): (notice: VaultNotice) => void {
  const { vault, sessions, sessionClients, audit, inventory, operations, onProblem } = parts;
  const unrecorded = (notice: VaultNotice, why: string): void =>
    onProblem({
      kind: "cloud-identity-expiry-unrecorded",
      connectionId: notice.connectionId,
      problem: `The Audit_Entry of an expired Cloud_Identity was not written: ${why}.`,
    });
  return (notice) => {
    if (notice.kind === "connected") {
      // A newly connected Cloud_Identity has its Operation_Permissions determined anew (Req 6.6).
      operations.cloudIdentityConnected(notice.key, notice.connectionId);
      return;
    }
    if (notice.kind !== "expired") return;
    sessionClients.send(notice.key, {
      type: CLOUD_IDENTITIES_MESSAGE_TYPE,
      identities: vault.status(notice.key),
    });
    const session = sessions.peek(notice.key);
    const connection = inventory.connection(notice.connectionId)?.connection;
    if (session === undefined || session.userId !== notice.userId) {
      unrecorded(notice, "its Session is no longer known");
      return;
    }
    if (connection === undefined) {
      unrecorded(notice, "its Cloud_Connection is no longer known");
      return;
    }
    void audit
      .write({
        type: "cloud-identity-expired",
        user: session.identity,
        role: session.role,
        clientIp: session.lastRequestIp,
        connection: { id: connection.id, name: connection.name },
        cloudIdentity: notice.identityName,
      })
      .then(
        (result) => {
          if (!result.ok) unrecorded(notice, "the audit output did not accept it");
        },
        () => unrecorded(notice, "the audit output did not accept it"),
      );
  };
}

/**
 * `given` with each entry of `replacements` whose adapter type `given` holds put in its place;
 * `given` itself where there are no replacements.
 */
function overGiven<R extends object>(given: R, replacements: Partial<R> | undefined): R {
  if (replacements === undefined) return given;
  const merged: Record<string, unknown> = { ...(given as Record<string, unknown>) };
  for (const [type, value] of Object.entries(replacements)) {
    if (value !== undefined && merged[type] !== undefined) merged[type] = value;
  }
  return Object.freeze(merged) as R;
}

/** The base URL of an address; an IPv6 host goes in brackets. */
function urlOf(scheme: "http" | "https", host: string, port: number): string {
  return `${scheme}://${host.includes(":") ? `[${host}]` : host}:${port}`;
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
  const validated = validateConfig(config, modules, {
    plainHttpForTests: options.plainHttpForTests === true,
  });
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

  // 3. The storage, the saved Cloud_Connections, and the definitions in effect (Req 3.18, 3.19;
  //    administration Req 1.7, 1.17, 3.14, 5.14).
  const baseDirectory = options.baseDirectory ?? process.cwd();
  const runtime: AdapterRuntime = {
    clock,
    timers: options.timers ?? SYSTEM_TIMERS,
    ticker: options.ticker ?? intervalTicker(),
  };
  // Bound once the server exists, so the components' problems reach its logger by default.
  let report: (problem: BackendProblem) => void = options.onProblem ?? (() => {});
  const onProblem = (problem: BackendProblem): void => report(problem);

  const sqlitePath = sqlitePathOf(parsed.storage.sqlitePath, options.sqlitePath, baseDirectory);
  const opened = openStorage(sqlitePath);
  if (!opened.ok) {
    return { ok: false, faults: [opened.fault] };
  }
  const storage = opened.storage;
  // The audit output, once opened, is closed with the storage where startup stops after it.
  let openedAudit: AuditOutput | undefined;
  const release = async (): Promise<void> => {
    storage.close();
    await openedAudit?.close().catch(() => undefined);
  };

  try {
    const stored = storage.loadLayouts();
    const savedConnections = new SavedConnectionStore({ storage, clock });
    const definitions = new DefinitionStore({ storage, clock });
    const externalIds = new ExternalIdStore({ storage, clock });
    const saved = savedConnections.load();
    const configured = loaded.cloudConnections;
    // Design choice 3: a configured identifier that a saved row holds aborts startup naming both;
    // otherwise every configured identifier is recorded as used, so no saved one ever takes it.
    const collisions = connectionIdCollisionFaults(
      configured,
      saved.connections.map(({ connection }) => connection),
    );
    if (collisions.length > 0) {
      await release();
      return { ok: false, faults: collisions };
    }
    savedConnections.recordUsed(configured.map(({ id }) => id));

    // 3a. The Cloud_Connections (Req 1.1): the configured ones in file order, then the saved ones
    //     (administration Req 1.7), whose `saved` Secret_References the SavedSecretResolver
    //     decrypts under `storage.credentialKey` (administration design choice 2).
    const secrets = new SecretResolver({
      ...(options.env !== undefined ? { env: options.env } : {}),
      storeDirectory:
        parsed.secretStore === undefined
          ? undefined
          : resolve(baseDirectory, parsed.secretStore.directory),
    });
    const credentialKey = parsed.storage.credentialKey?.secretRef;
    const connectionSecrets = new SavedSecretResolver({ base: secrets, storage, credentialKey });
    // The Rackwalk_Entra_App's credential, read through its Secret_Reference (keyless-connections
    // design choice 4; Req 2.20): an unreadable one aborts startup naming the reference. Where it
    // is named, its `azure` constructor and flow replace the given ones.
    const entra = await resolveEntraApp(parsed, secrets);
    if (!entra.ok) {
      await release();
      return { ok: false, faults: [entra.fault] };
    }
    const entraAdapters =
      entra.entraApp !== undefined && options.entraAppAdapters !== undefined
        ? options.entraAppAdapters(entra.entraApp)
        : undefined;
    const adapterConstructors: AdapterConstructors = overGiven(
      constructors,
      entraAdapters?.constructors,
    );
    const cloudSignInFlows: CloudSignInFlows | undefined =
      options.cloudSignInFlows === undefined
        ? undefined
        : overGiven(options.cloudSignInFlows, entraAdapters?.cloudSignInFlows);
    // The flow of each adapter type, for the sign-ins and revocations of ConnectionDrafts.
    const signInFlows = cloudSignInFlows ?? DEFAULT_CLOUD_SIGN_IN_FLOWS;
    // The ConnectionDrafts (keyless-connections design choice 5), dropped with the Session.
    const drafts = new ConnectionDraftStore({
      clock,
      timers: runtime.timers,
      flowFor: (draft) => signInFlows[draft.adapterType],
      onProblem: (problem) =>
        onProblem({
          kind: "connection-draft-revoke-failed",
          connectionId: problem.connectionId,
          errorCode: problem.errorCode,
          problem: `The Cloud_Identity of a dropped connection draft could not be revoked (${problem.errorCode}).`,
        }),
    });
    // Bound once the Cloud_Identity routes are registered; no Session ends before that.
    let devicePoller: DevicePoller | undefined;
    // The Cloud_Identity vault and the readers shell, before the InventoryService, whose
    // Quick_Connect adapters read through the shell's sources (keyless-connections design
    // choice 7). Their closures reach the InventoryService, the SessionStore, and the Audit_Log
    // built below; the vault reports no notice before a Session has connected a Cloud_Identity.
    let onVaultNotice: (notice: VaultNotice) => void = () => {};
    const vault = new CloudIdentityVault({
      clock,
      timers: runtime.timers,
      // Read at every call, so a Cloud_Connection that an Administrator saves is included.
      connections: () =>
        [...inventory.connections.values()].map(({ connection, adapter, availability }) => ({
          connectionId: connection.id,
          connectionName: connection.name,
          signIn: adapter.cloudSignIn,
          ...(availability.noReader === true ? { noReader: true as const } : {}),
        })),
      flowFor: (connectionId) => inventory.cloudSignInFlow(connectionId) ?? undefined,
      onNotice: (notice) => onVaultNotice(notice),
      onProblem: (problem) => onProblem(vaultProblemOf(problem)),
    });
    const readers = new QuickConnectReaders({
      vault,
      sessions: { peek: (key) => sessions.peek(key) },
      audit: { write: (event) => audit.write(event) },
      connection: (connectionId) => inventory.connection(connectionId)?.connection,
      runtime,
      ...(options.quickConnectArmEndpoint !== undefined
        ? { armEndpoint: options.quickConnectArmEndpoint }
        : {}),
      // A change of reader authenticates again and refreshes at once (design choice 7).
      onReaderChanged: (connectionId) => inventory.readerChanged(connectionId),
      onProblem,
    });
    const inventory = new InventoryService({
      readerSources: readers,
      hasReader: (connectionId) => readers.reader(connectionId) !== undefined,
      // Late-bound: the RefreshScheduler is built below; no reader changes before a Session has
      // connected a Cloud_Identity, which is after startup.
      requestRefresh: (connectionId) => scheduler.refreshNow(connectionId),
      registry,
      runtime,
      secrets: connectionSecrets,
      constructors: adapterConstructors,
      ...(cloudSignInFlows !== undefined ? { cloudSignInFlows } : {}),
      ...(options.chooseSeed !== undefined ? { chooseSeed: options.chooseSeed } : {}),
      // The deployment's ExternalId, which the `AssumeRole` of a saved AWS Cloud_Connection sends
      // (keyless-connections criterion 2.15); generated at its first use.
      deploymentExternalId: () => externalIds.get(),
      topology: (connectionId) => definitions.topology(connectionId),
      onSinkError: (error) =>
        onProblem({
          kind: "change-event-sink-failed",
          problem: `The State_Sync could not receive a Change_Event (${describe(error)}).`,
        }),
    });
    const registration = await inventory.load([
      ...configured,
      ...saved.connections.map(({ connection }) => connection),
    ]);
    if (!registration.ok) {
      await release();
      return registration;
    }
    const connections = registration.connections;

    // 4. The Identity_Provider client secret, the TLS material, and the audit output
    //    (access-and-audit design choice 19).
    // `validateConfig` reports a missing `access` or `access.identityProvider` (Req 5.1).
    const access = parsed.access;
    if (access?.identityProvider === undefined) {
      throw new Error("validateConfig accepted a configuration without access.identityProvider");
    }
    const accessFaults: AccessStartupFault[] = [];
    let identityProvider = options.identityProvider;
    if (identityProvider === undefined) {
      const secret = await readClientSecret(access.identityProvider, secrets);
      if (secret.ok) {
        identityProvider = new OpenIdClient({
          settings: access.identityProvider,
          clientSecret: secret.value,
        });
      } else {
        accessFaults.push(secret.fault);
      }
    }
    const plainHttp = options.plainHttpForTests === true;
    let tls: ServerTls | undefined;
    if (!plainHttp) {
      // `validateConfig` reports a missing `server.tls` outside `plainHttpForTests`.
      const configuredTls = parsed.server.tls;
      if (configuredTls === undefined) {
        throw new Error("validateConfig accepted a configuration without server.tls");
      }
      const read = await readServerTls(configuredTls, baseDirectory, secrets);
      if (read.ok) {
        tls = read.tls;
      } else {
        accessFaults.push(...read.faults);
      }
    }
    if (accessFaults.length > 0 || identityProvider === undefined) {
      await release();
      return { ok: false, faults: accessFaults };
    }
    const signInClient: IdentityProviderClient = identityProvider;
    const auditConfig = parsed.audit?.output;
    const auditOutput =
      options.auditOutput ??
      (auditConfig === undefined ? undefined : configuredAuditOutput(auditConfig, baseDirectory));
    if (auditOutput === undefined) {
      // `validateConfig` reports a missing `audit.output`.
      throw new Error("validateConfig accepted a configuration without audit.output");
    }
    const auditFault = await openAuditOutput(
      auditOutput,
      options.auditOutput === undefined ? auditConfig : undefined,
    );
    if (auditFault !== undefined) {
      await release();
      return { ok: false, faults: [auditFault] };
    }
    openedAudit = auditOutput;

    // 5. The pipeline, the services, the hub, the scheduler, and the server.
    const sync: StateSync = new StateSync({
      clock,
      timers: runtime.timers,
      storage,
      sink: (emission) => sink(emission),
      onProblem,
      layoutDefinitions: (connectionId) => definitions.layoutDefinitions(connectionId),
      // Late-bound: the OperationService is built below, after the vault; no step runs before
      // `start` adds the Cloud_Connections.
      onStep: (connectionId, state) => operations.onStep(connectionId, state),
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
    // The Auth_Service and the Audit_Log (step 4). Every problem of the AuditLog, the vault, and
    // the SessionStore names an event type, a step, a Cloud_Connection, or an error code only,
    // and reaches `onProblem`.
    const publicUrl = parsed.server.publicUrl ?? PLAIN_HTTP_TEST_PUBLIC_URL;
    const audit = createAuditLog({ output: auditOutput, clock, onProblem });
    const sessionClients = new SessionClients({ hub });
    const pendingCloudSignIns = new PendingCloudSignInStore({ clock });
    // The Operation_Service (vm-operations design, "main.ts / backend.ts"): after the vault and the
    // State_Sync, whose step listener it is. Its updates reach the submitting Session's sockets.
    const operations = new OperationService({
      clock,
      timers: runtime.timers,
      registry,
      stateSync: sync,
      storage,
      vault,
      adapterOf: (connectionId) => inventory.connection(connectionId)?.adapter,
      sessionClients,
      operationTimeoutMs: loaded.operationTimeout,
      onProblem,
    });
    const sessions = new SessionStore({
      limits: sessionLimitsOf(access),
      clock,
      timers: runtime.timers,
      audit,
      // The end of a Session deletes its Cloud_Identities and drops its ConnectionDrafts, each
      // with their revocations awaited (keyless-connections design choice 5; Req 3.8).
      cloudIdentities: {
        endSession: async (key) => {
          await Promise.all([vault.endSession(key), drafts.endSession(key)]);
        },
      },
      sockets: sessionClients,
      // It also drops its pending Cloud_Sign_Ins and stops their polls (design choice 2).
      pendingCloudSignIns: {
        endSession: (key) => {
          try {
            devicePoller?.endSession(key);
          } finally {
            pendingCloudSignIns.endSession(key);
          }
        },
      },
      operations,
      onProblem,
    });
    const noticeHandler = cloudIdentityNoticeHandler({
      vault,
      sessions,
      sessionClients,
      audit,
      inventory,
      operations,
      onProblem,
    });
    // The notices go to the existing listener and to the readers shell (design choice 7).
    onVaultNotice = (notice) => {
      try {
        noticeHandler(notice);
      } finally {
        readers.onNotice(notice);
      }
    };
    // Administration (administration design.md, "What administration adds to the existing
    // flows"): the service changes the stores and the running components above.
    const settings = worldSettingsOf(loaded);
    // The addresses that Provider_Supports built outside the Console_Link rules (hall-polish
    // Req 19.6): the Console_Link route records them, and the records route shows them.
    const consoleLinkRecords = new ConsoleLinkRecords();
    const administration = new AdministrationService({
      registry,
      configured,
      store: savedConnections,
      definitions,
      storage,
      inventory,
      sync,
      storedLayoutProblems: stored.problems,
      consoleLinks: consoleLinkRecords,
      search,
      scheduler,
      hallData,
      audit,
      secrets: connectionSecrets,
      credentialKey,
      settings,
      refreshInterval: loaded.refreshInterval,
      runtime,
      constructors: adapterConstructors,
      ...(cloudSignInFlows !== undefined ? { cloudSignInFlows } : {}),
      onProblem,
      // The Connection_Kinds that the deployment offers, and the ExternalId of the Test of an AWS
      // Cloud_Connection (keyless-connections design choices 4 and 10).
      ...(loaded.parsed.connectionKinds !== undefined
        ? { connectionKinds: loaded.parsed.connectionKinds }
        : {}),
      deploymentExternalId: () => externalIds.get(),
      // The ConnectionDrafts of a Quick_Connect create and of the Azure ownership check, the vault
      // that a Quick_Connect create connects the draft's Cloud_Identity into, and the origin of
      // the Rackwalk_Entra_App's redirect URI (keyless-connections design choices 5 and 13).
      drafts,
      vault,
      publicUrl,
      onConnectionRemoved: (id) => {
        operations.removeConnection(id);
        readers.connectionRemoved(id);
        consoleLinkRecords.removeConnection(id);
      },
    });
    const server = await createServer({
      hub,
      logLevel: options.logLevel ?? "off",
      sessionClients,
      accessGate: { sessions, audit, publicUrl, clock },
      // The sign-in, Session, and Cloud_Identity routes, registered after the gate and the hall
      // data routes, so the gate applies to each (design choice 3).
      routes: async (app) => {
        await registerSignInRoutes(app, {
          identityProvider: signInClient,
          sessions,
          audit,
          roleGroups: access.roleGroups,
          publicUrl,
          clock,
        });
        registerSessionRoutes(app, { sessions, cloudIdentities: vault, storage, clock });
        // The routes build the DevicePoller, which stops every poll when the server closes; the
        // end of a Session stops the Session's polls through it (above).
        const cloudIdentityRoutes = await registerCloudIdentityRoutes(app, {
          connections: inventory,
          secrets: connectionSecrets,
          vault,
          sessionClients,
          audit,
          publicUrl,
          clock,
          timers: runtime.timers,
          pendingSignIns: pendingCloudSignIns,
          drafts: { store: drafts, flowFor: (adapterType) => signInFlows[adapterType] },
        });
        devicePoller = cloudIdentityRoutes.devicePoller;
        // The admin routes, each under its Permission_Matrix action (administration design
        // choice 9).
        await registerAdminRoutes(app, { administration });
        // The Operation routes, under `use-cloud-identity` (vm-operations design choice 11).
        registerOperationRoutes(app, { operations });
      },
      ...(tls !== undefined ? { tls } : { plainHttpForTests: true }),
      trustProxy: parsed.server.trustProxy,
      hallRoutes: {
        hallData,
        search,
        consoleLinks: {
          stateSync: sync,
          connections: inventory,
          records: consoleLinkRecords,
          clock,
        },
      },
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
    for (const problem of [...stored.problems, ...saved.problems, ...definitions.problems()]) {
      onProblem(problem);
    }

    return {
      ok: true,
      backend: wire({
        loaded,
        settings,
        inventory,
        connections,
        stored,
        definitions,
        administration,
        drafts,
        storage,
        sync,
        hallData,
        search,
        hub,
        scheduler,
        server,
        sessions,
        audit,
        vault,
        operations,
        clock,
        scheme: tls === undefined ? "http" : "https",
        sqlitePath,
        host: options.listen?.host ?? parsed.server.host,
        port: options.listen?.port ?? parsed.server.port,
        stopTimeoutMs: options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS,
        onProblem,
      }),
    };
  } catch (error) {
    await release();
    throw error;
  }
}

/**
 * The settings of every WorldState. The applied Layout_Definitions are per Cloud_Connection, so
 * `start` seeds them for each and the AdministrationService reads them for each new one.
 */
function worldSettingsOf(loaded: LoadedConfig): WorldSettings {
  return {
    registry: loaded.registry,
    layoutOptions: resolveLayoutOptions({
      registry: loaded.registry,
      config: loaded.parsed,
      layoutDefinition: null,
    }),
    layoutDefinitions: [],
    configuredRules: loaded.parsed.healthRules,
  };
}

interface Parts {
  readonly loaded: LoadedConfig;
  readonly settings: WorldSettings;
  readonly inventory: InventoryService;
  readonly connections: readonly ConnectionRuntime[];
  readonly stored: StoredLayouts;
  readonly definitions: Pick<DefinitionStore, "layoutDefinitions">;
  readonly administration: AdministrationService;
  readonly drafts: ConnectionDraftStore;
  readonly storage: SqliteStorage;
  readonly sync: StateSync;
  readonly hallData: HallDataService;
  readonly search: SearchService;
  readonly hub: UpdateHub;
  readonly scheduler: RefreshScheduler;
  readonly server: FastifyInstance;
  readonly sessions: SessionStore;
  readonly audit: AuditLog;
  readonly vault: CloudIdentityVault;
  readonly operations: OperationService;
  readonly clock: Clock;
  readonly scheme: "http" | "https";
  readonly sqlitePath: string;
  readonly host: string;
  readonly port: number;
  readonly stopTimeoutMs: number;
  readonly onProblem: (problem: BackendProblem) => void;
}

/** The `Backend` over the wired parts, with `start` and `stop` (file header). */
function wire(parts: Parts): Backend {
  const { loaded, sync, search, scheduler, server, storage } = parts;
  let starting: Promise<BackendAddress> | undefined;
  let stopping: Promise<void> | undefined;

  const start = async (): Promise<BackendAddress> => {
    for (const { connection, capabilitySet, adapter } of parts.connections) {
      const initial = createWorldState({
        connectionId: connection.id,
        connectionName: connection.name,
        // The applied Layout_Definitions of the Cloud_Connection's Data_Halls (Req 3.14).
        settings: {
          ...parts.settings,
          layoutDefinitions: parts.definitions.layoutDefinitions(connection.id),
        },
        capabilitySet,
        refreshInterval: loaded.refreshInterval,
        activityIntervalSeconds: activityIntervalSecondsOf(connection),
        storedLayout: storedLayoutOf(parts.stored, connection.id),
        storedMiddleOut: storedMiddleOutOf(parts.stored, connection.id),
      });
      sync.addConnection(initial, adapter);
      search.load(initial);
    }
    // The stored active Operations, tracked again without a new submission (vm-operations
    // Req 5.25), once their Cloud_Connections are in the State_Sync and before any request.
    parts.operations.start();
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
    // Where `stop` came while the server began to listen, no refresh starts. The Session sweeper
    // ends every Session past its deadline once a second (design choice 5).
    if (stopping === undefined) {
      parts.sessions.startSweeper();
      scheduler.start();
      parts.inventory.startActivity(activitySink(sync));
    }
    return {
      host: parts.host,
      port: address.port,
      url: urlOf(parts.scheme, parts.host, address.port),
    };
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
    await step(async () => {
      if (!(await within(parts.inventory.stopActivity(), parts.stopTimeoutMs))) {
        parts.onProblem({
          kind: "stop-timed-out",
          problem: `An activity read was still running ${parts.stopTimeoutMs} ms after the shutdown began; its result is not applied.`,
        });
      }
    });
    // The Operation_Service's timers and tracking stop; the stored rows stay for the next start.
    await step(() => parts.operations.close());
    await step(() => sync.close());
    // Every open Session ends before the server closes (design choice 20): its `session-end`
    // Audit_Entry is written, its Cloud_Identities are deleted and revoked, and its sockets close
    // with 4401. The provider's revocations are bounded like the refresh attempts above.
    await step(async () => {
      parts.sessions.stopSweeper();
      const ended = parts.sessions.endAll("backend-stopped", parts.clock.now());
      if (!(await within(ended, parts.stopTimeoutMs))) {
        parts.onProblem({
          kind: "stop-timed-out",
          problem: `The Sessions were still ending ${parts.stopTimeoutMs} ms after their end began; the server closes regardless.`,
        });
      }
    });
    await step(() => server.close());
    await step(() => parts.audit.close());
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
    sessions: parts.sessions,
    audit: parts.audit,
    vault: parts.vault,
    operations: parts.operations,
    administration: parts.administration,
    drafts: parts.drafts,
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
