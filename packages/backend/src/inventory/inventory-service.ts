// The Inventory_Service (design.md, "Inventory_Service" and Error Handling; Req 1.1 to 1.4, 1.15,
// 1.16, 1.20, 1.23, 1.24, 1.29, 2.1, 2.8). It owns the Cloud_Connections, their Cloud_Adapters,
// and the credentials that their Secret_References name, and turns each full read into a
// normalized Inventory that the State_Sync applies (`applyRefresh`).
//
// Registration. `load` registers every Cloud_Connection of the Backend_Configuration at startup;
// `register` registers one, and administration's saving reuses it. Both go one path: the identifier
// and the name as the configuration gives them (Req 1.20, 1.29), the Simulated_Adapter settings
// with their seed (Req 1.1), the Cloud_Adapter by adapter type through the adapter factory, and the
// Capability_Set of that adapter (Req 1.2, 1.3). Where the settings configure no seed, the seed is
// chosen here, once, when the Cloud_Connection is loaded or saved (Req 1.6), and the registered
// Cloud_Connection carries it. A Cloud_Connection whose adapter type the build does not provide is
// a startup fault: `load` then registers nothing and returns the fault of each such
// Cloud_Connection, which aborts startup; `register` returns the fault of the one. `remove` drops a
// registered Cloud_Connection, for administration's deletion (administration design choice 17).
//
// Credentials. Registration reads each credential through its Secret_Reference (Req 1.17). Where
// one cannot be read, the Cloud_Connection is marked Unavailable with one error per unreadable
// Secret_Reference, each naming the reference and no value, and the other Cloud_Connections load
// as usual (Req 1.23). The values stay in this service's memory and reach the adapter only through
// the `CredentialSource` of its own Cloud_Connection (`adapters/factory.ts`). Nothing here logs,
// and no exposed value, problem, or result holds a credential value.
//
// Cloud_Sign_In secrets (access-and-audit Req 3.12). Each secret among the Cloud_Sign_In settings
// of a Cloud_Connection is a credential of that Cloud_Connection: it is read together with the
// Cloud_Connection's own credentials, at registration and again before each authentication
// attempt of an Unavailable Cloud_Connection, and an unreadable one marks the Cloud_Connection
// Unavailable with an error that names its Secret_Reference only (hall-model Req 1.23, 1.24). The
// resolved values are held apart from the adapter's credential source, so they never reach the
// Cloud_Adapter's read requests, and only `cloudSignInSettings` gives them out, for the
// Cloud_Sign_In flow of the Cloud_Connection.
//
// The Unavailable mark. A Cloud_Connection is Unavailable exactly while it has recorded
// Cloud_Connection errors. It is marked where its Secret_References cannot be read (Req 1.23),
// where an authentication attempt does not succeed, and where a read request is answered with an
// authentication error (Req 1.4). An authentication attempt that the provider answers with a
// provider error or a rate-limit response counts as not succeeding, because the Inventory_Service
// may read only after a successful authentication; it is retried with the next `tick` like an
// authentication error. Only a successful authentication clears the mark (Req 1.16).
//
// `tick(connectionId)` is one refresh step, which the refresh scheduler (task 14.2) calls once per
// Refresh_Interval, at startup first (Req 1.15, 2.1, 5.1):
// - For an Unavailable Cloud_Connection, it reads every Secret_Reference again (Req 1.24); where one
//   still cannot be read, the step ends Unavailable with the new errors. Otherwise it tries to
//   authenticate (Req 1.15).
// - A Cloud_Connection that has not authenticated since it was registered or marked tries to
//   authenticate first; on success the mark is cleared and the step goes on to retrieve (Req 1.16).
// - It retrieves the Inventory (Req 2.1) and normalizes it with the Topology_Definition items in
//   effect. The result is a `FullRefresh` for `applyRefresh`, with the structure and
//   `incomplete-data` problems of this read, which replace those of the read before; a failed
//   retrieval keeps the problems of the last successful one (design choice 17).
// - A read answered with an authentication error marks the Cloud_Connection Unavailable; one
//   answered with a provider error or a rate-limit response is returned as a failed read, for the
//   scheduler's retries and backoff (Req 6.1). The read gate holds the reads after a rate-limit
//   response (Req 6.2).
// Every step reports the Cloud_Connection's availability, which the scheduler puts into the
// Cloud_Connection_Status (Req 8.7).
//
// Quick_Connect (keyless-connections design choices 7 and 8). A Quick_Connect Cloud_Connection
// resolves no read credentials of its own; its adapter reads through the reader source of its
// Reading_Cloud_Identity. While it has none (`hasReader`), it is in the No_Reader state: `tick`
// answers `no-reader` after the Secret_Reference step and asks nothing of the provider, and its
// availability carries `noReader: true`, which no other availability carries. `readerChanged`
// makes the next step authenticate again and asks for an immediate refresh (`requestRefresh`).
// The activity reads wait for that authentication, so none runs in the No_Reader state.
//
// Isolation (Req 2.8). Each Cloud_Connection has its own adapter, read gate, credentials, and
// state, and no step waits on another Cloud_Connection: `load` does no provider request, and each
// `tick` concerns one Cloud_Connection. An adapter request that rejects, which the contract does
// not allow, counts as a provider error of its own Cloud_Connection, without the rejection's
// message, which could hold anything. The scheduler skips a tick that falls due while the previous
// tick of the same Cloud_Connection still runs (Req 5.8), so this service runs at most one step of
// a Cloud_Connection at a time and does not guard against overlapping steps itself.
//
// Activity reads (hall-polish Req 26.5, 26.13, 26.14; design choice 26). From `startActivity(sink)`,
// each registered Cloud_Connection whose Activity_Interval (`activityIntervalSecondsOf`) is above 0
// and whose Cloud_Adapter has `readActivity` gets a timer of its own, apart from the
// Refresh_Interval of the refresh scheduler. It fires at fixed rate, `start + k × Activity_Interval`,
// where `start` is the time of `startActivity` or of the registration that came after it, and a
// timer that fires late is followed by the next boundary that still lies ahead. Each firing makes
// one read with the Cloud_Connection's credentials (the adapter's own credential source):
// - It reads nothing while the Cloud_Connection is marked Unavailable or has not authenticated
//   since its registration or its mark, because this service reads only after a successful
//   authentication, which `tick` makes; nor while the previous activity read still runs.
// - A successful read keys each item (`entityKey`, `componentKey`, Req 2.7), folds its values into
//   the Activity_Values held for the item, field by field, so a field that the read leaves out
//   keeps its last value, and hands the folded values of the read's items with the read's time to
//   the sink, which offers them to the State_Sync's `ActivityQueue` and sets `lastActivityRead`
//   (Req 26.14). The queue keeps only the items whose values differ from those last sent, so an
//   item that the State_Sync did not hold yet at one read is offered again at the next. The
//   failure record of the Cloud_Connection, if any, is cleared.
// - A failed read, or one that rejects, keeps the held values and records an
//   `activity-read-failed` problem (Req 26.13), which `activityProblems` gives to Administrators:
//   one per Cloud_Connection, for the most recent failure, with the count of failures in a row. It
//   leaves the Unavailable mark and the failing-reads state as they are, even for an
//   authentication error, because activity is not Inventory.
// `register` of an identifier that is registered already, and `remove`, cancel the old timer, and
// the result of its read in flight is dropped. `stopActivity` cancels every timer and waits for the
// reads in flight, whose results it drops.
import {
  type ActivityReadFailed,
  type ActivityValues,
  type AdapterFailure,
  type AdapterResult,
  type AuthResult,
  activityIntervalSecondsOf,
  type CapabilitySet,
  type CloudAdapter,
  type CloudConnection,
  type CloudConnectionError,
  type CloudConnectionStatus,
  type ConnectionId,
  type IncompleteData,
  type ItemKey,
  type ProviderFailure,
  type ProviderId,
  type RateLimitFailure,
  type RawActivity,
  type RawInventory,
  type RawItem,
  type RecordedProblem,
  type TopologyEntrySuperseded,
  type TopologyItem,
} from "@rackwalk/contract";
import {
  type AdapterConstructors,
  type AdapterFactoryFault,
  adapterTypeFaults,
  type CloudSignInFlows,
  type CredentialSource,
  createCloudAdapter,
  DEFAULT_ADAPTER_CONSTRUCTORS,
  type ReaderSources,
} from "../adapters/factory.js";
import type { ReadGate } from "../adapters/read-gate.js";
import type { AdapterRuntime } from "../adapters/runtime.js";
import { chooseSimulationSeed, resolveSimulationSeed } from "../adapters/simulated/seed.js";
import type { CloudSignInFlow } from "../auth/cloud-identity/flow.js";
import type { ResolvedCloudSignInSettings } from "../auth/cloud-identity/sign-in-settings.js";
import type { SecretReferenceError, SecretResolver, SecretValue } from "../config/secrets.js";
import { componentKey, dataHallId, entityKey, linkKey } from "../core/keys.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import type { FullRefresh } from "../sync/apply-refresh.js";
import { normalize, type StructureProblem } from "./normalize.js";

// ---------------------------------------------------------------------------------------------
// Options and views
// ---------------------------------------------------------------------------------------------

export interface InventoryServiceOptions {
  /** The Extension_Registry of the enabled Extensions. */
  readonly registry: ExtensionRegistry;
  /** The adapters' clock, timers, and ticker; the clock also stamps each read's receipt time. */
  readonly runtime: AdapterRuntime;
  /** Reads the values that Secret_References name, again at every call (Req 1.24). */
  readonly secrets: Pick<SecretResolver, "resolveAll">;
  /** The registered adapter types; `DEFAULT_ADAPTER_CONSTRUCTORS` by default. */
  readonly constructors?: AdapterConstructors;
  /**
   * The Cloud_Sign_In flow of each adapter type; the factory's `DEFAULT_CLOUD_SIGN_IN_FLOWS` by
   * default (access-and-audit Req 3.1, 3.3).
   */
  readonly cloudSignInFlows?: CloudSignInFlows;
  /** Chooses a Simulated_Adapter seed where the settings configure none (Req 1.6). */
  readonly chooseSeed?: () => number;
  /** Receives the error of a Change_Event sink that throws; see the Simulated_Adapter. */
  readonly onSinkError?: (error: unknown) => void;
  /**
   * The items of the Topology_Definitions in effect for a Cloud_Connection, which administration
   * supplies (administration Req 5.12); none by default.
   */
  readonly topology?: (connectionId: ConnectionId) => readonly TopologyItem[];
  /**
   * The deployment's ExternalId, which each adapter receives as `context.deploymentExternalId`
   * (keyless-connections criterion 2.15); none by default.
   */
  readonly deploymentExternalId?: () => string;
  /**
   * The read sources of Quick_Connect Cloud_Connections, which each adapter receives as
   * `context.readerSources` (keyless-connections design choice 7); none by default.
   */
  readonly readerSources?: ReaderSources;
  /**
   * Whether a Quick_Connect Cloud_Connection has a Reading_Cloud_Identity now (the readers shell's
   * `reader`; keyless-connections design choices 7 and 8). Without it, every Quick_Connect
   * Cloud_Connection is in the No_Reader state.
   */
  readonly hasReader?: (connectionId: ConnectionId) => boolean;
  /**
   * Asks for an immediate refresh of the Cloud_Connection after a change of its reader (the
   * RefreshScheduler's `refreshNow`; design choice 7); none by default.
   */
  readonly requestRefresh?: (connectionId: ConnectionId) => void;
}

/**
 * Whether a Cloud_Connection is marked Unavailable, with the errors recorded with the mark, and,
 * for a Quick_Connect Cloud_Connection in the No_Reader state only, `noReader` (design choice 8).
 */
export interface ConnectionAvailability
  extends Pick<CloudConnectionStatus, "unavailable" | "unavailableError" | "noReader"> {
  /**
   * The errors that mark the Cloud_Connection Unavailable (Req 1.4, 1.23); empty exactly while it
   * is not marked. `unavailableError` joins their problem texts.
   */
  readonly connectionErrors: readonly CloudConnectionError[];
}

/** A registered Cloud_Connection, as the State_Sync and administration see it. Holds no credential. */
export interface ConnectionRuntime {
  /**
   * The Cloud_Connection as registered: its identifier and name as given (Req 1.20, 1.29), its
   * Simulated_Adapter settings with the seed in effect (Req 1.1, 1.6), and its credentials as
   * Secret_References only.
   */
  readonly connection: CloudConnection;
  /** The Capability_Set of its Cloud_Adapter, recorded at registration (Req 1.2, 1.3). */
  readonly capabilitySet: CapabilitySet;
  /** Its Cloud_Adapter behind its read gate; the State_Sync subscribes and reads on request here. */
  readonly adapter: CloudAdapter;
  readonly readGate: ReadGate;
  readonly availability: ConnectionAvailability;
}

/** The result of `load`: every Cloud_Connection registered, or the faults that abort startup. */
export type LoadResult =
  | { readonly ok: true; readonly connections: readonly ConnectionRuntime[] }
  | { readonly ok: false; readonly faults: readonly AdapterFactoryFault[] };

/** The result of `register`: the registered Cloud_Connection, or the fault of its adapter type. */
export type RegisterResult =
  | { readonly ok: true; readonly connection: ConnectionRuntime }
  | { readonly ok: false; readonly fault: AdapterFactoryFault };

/** A read that failed without an authentication error, which the scheduler retries (Req 6.1). */
export type ReadFailure = ProviderFailure | RateLimitFailure;

/** The result of one `tick`. */
export type TickResult =
  | {
      /** The Inventory was retrieved and normalized. */
      readonly outcome: "refreshed";
      readonly connectionId: ConnectionId;
      /** The full refresh, ready for `applyRefresh`. */
      readonly refresh: FullRefresh;
      /**
       * The Topology_Definition items that reported items superseded, which administration shows
       * (administration Req 5.13).
       */
      readonly superseded: readonly TopologyItem[];
      readonly availability: ConnectionAvailability;
    }
  | {
      /** The Cloud_Connection is marked Unavailable after this step; nothing was retrieved. */
      readonly outcome: "unavailable";
      readonly connectionId: ConnectionId;
      readonly availability: ConnectionAvailability;
    }
  | {
      /**
       * A Quick_Connect Cloud_Connection has no Reading_Cloud_Identity (keyless-connections design
       * choice 8); nothing was asked of the provider.
       */
      readonly outcome: "no-reader";
      readonly connectionId: ConnectionId;
      readonly availability: ConnectionAvailability;
    }
  | {
      /** The read request failed with a provider error or a rate-limit response. */
      readonly outcome: "read-failed";
      readonly connectionId: ConnectionId;
      readonly failure: ReadFailure;
      readonly availability: ConnectionAvailability;
    };

/**
 * Receives the values of each successful activity read (file header, "Activity reads"); the
 * backend wires it to the State_Sync (`activitySink` of `sync/scheduler.ts`).
 */
export interface ActivitySink {
  /**
   * The Activity_Values of the items of one successful read of the Cloud_Connection, by key, each
   * folded over the values held before, and the time at which the read returned (epoch ms).
   */
  read(connectionId: ConnectionId, values: ReadonlyMap<ItemKey, ActivityValues>, at: number): void;
}

// ---------------------------------------------------------------------------------------------
// State of one Cloud_Connection
// ---------------------------------------------------------------------------------------------

/** The activity reads of one Cloud_Connection (file header, "Activity reads"). */
interface ActivityState {
  /** The Activity_Interval in milliseconds; 0 where the reads are off. */
  readonly interval: number;
  /** The Activity_Values held for each item, folded over every successful read. */
  readonly values: Map<ItemKey, ActivityValues>;
  /** The record of the most recent failed read since the last successful one. */
  failure: ActivityReadFailed | undefined;
  /** Cancels the timer of the next read; absent while none is set. */
  cancel: (() => void) | undefined;
  /** The read that runs; absent while none runs. */
  inFlight: Promise<void> | undefined;
}

interface Entry {
  readonly connection: CloudConnection;
  readonly adapter: CloudAdapter;
  readonly readGate: ReadGate;
  /** The Cloud_Sign_In flow that the factory gave the Cloud_Connection, or none. */
  readonly cloudSignInFlow: CloudSignInFlow | null;
  /** The values last read through every Secret_Reference; the adapter's `CredentialSource`. */
  readonly held: { values: Readonly<Record<string, SecretValue>> | undefined };
  /**
   * The Cloud_Sign_In settings with the values last read through their Secret_References, held
   * apart from `held` so the adapter never sees them; undefined while a reference is unreadable.
   */
  signIn: ResolvedCloudSignInSettings | undefined;
  /** Whether an authentication succeeded since registration or the last mark. */
  authenticated: boolean;
  /** The errors of the Unavailable mark; non-empty exactly while marked. */
  errors: CloudConnectionError[];
  /** The problems of the last successful full read (design choice 17). */
  structure: StructureProblem[];
  incompleteData: IncompleteData[];
  /**
   * The Topology_Definition entries that the last successful full read superseded (administration
   * Req 5.13; administration design choice 15).
   */
  superseded: TopologyEntrySuperseded[];
  readonly activity: ActivityState;
}

/** The problem text of a failed activity read (Req 26.13); the provider's text, no credential. */
function activityProblem(failure: AdapterFailure): string {
  const kept = "The last Activity_Values are kept.";
  switch (failure.outcome) {
    case "authentication-error":
      return `A read of the Activity_Values was answered with an authentication error: ${failure.problem} ${kept}`;
    case "provider-error":
      return `A read of the Activity_Values failed with a provider error: ${failure.problem} ${kept}`;
    case "rate-limited":
      return `A read of the Activity_Values was answered with a rate-limit response: ${failure.problem} ${kept}`;
  }
}

const MS_PER_SECOND = 1_000;

/** Cancels the timer of the entry's next activity read; its read in flight is left to return. */
function cancelActivity(entry: Entry): void {
  entry.activity.cancel?.();
  entry.activity.cancel = undefined;
}

/** The key of an item of an activity read, as the full read keys it (Req 2.7). */
function activityKey(connectionId: ConnectionId, item: RawActivity): ItemKey {
  return item.category === "entity"
    ? entityKey(connectionId, item.providerId)
    : componentKey(connectionId, item.providerId);
}

/** Whether the Cloud_Connection reads under a Reading_Cloud_Identity (design choice 7). */
function isQuickConnect(connection: CloudConnection): boolean {
  return connection.connectionKind === "quick-connect";
}

/** The availability; `noReader` is present only where true, so other statuses stay the same. */
function availabilityOf(entry: Entry, noReader: boolean): ConnectionAvailability {
  const connectionErrors = [...entry.errors];
  const reader = noReader ? { noReader: true as const } : {};
  if (connectionErrors.length === 0) {
    return { unavailable: false, ...reader, connectionErrors };
  }
  return {
    unavailable: true,
    unavailableError: connectionErrors.map(({ problem }) => problem).join(" "),
    ...reader,
    connectionErrors,
  };
}

function runtimeOf(entry: Entry, noReader: boolean): ConnectionRuntime {
  return {
    connection: entry.connection,
    capabilitySet: entry.adapter.capabilitySet,
    adapter: entry.adapter,
    readGate: entry.readGate,
    availability: availabilityOf(entry, noReader),
  };
}

/** The Cloud_Connection with the seed in effect, chosen where the settings configure none. */
function withSeed(connection: CloudConnection, choose: () => number): CloudConnection {
  const settings = connection.simSettings;
  if (settings === undefined || settings.seed !== undefined) {
    return connection;
  }
  return {
    ...connection,
    simSettings: { ...settings, seed: resolveSimulationSeed(settings, choose) },
  };
}

/** The answer of an adapter request; a rejection counts as a provider error, without its message. */
async function settled<T extends AuthResult | AdapterResult<unknown>>(
  request: () => Promise<T>,
  what: string,
): Promise<T | ProviderFailure> {
  try {
    return await request();
  } catch {
    return { outcome: "provider-error", problem: `The ${what} failed unexpectedly.` };
  }
}

/**
 * The `topology-entry-superseded` records of the superseded Topology_Definition items of one full
 * read (administration Req 5.13; administration design choice 15). The Data_Hall of an entry is
 * the Data_Hall of its Region: an entity's own Region, which the Topology_Parser requires to be its
 * file's Region; a Component's through its entity; a Link's through its first endpoint; a
 * membership's through its member. Each is looked up among the Topology_Definition items first and
 * the reported items next. A superseded item always resolves, because the reported item that
 * supersedes it has its key and so a Region; one that did not would have no Data_Hall to name and
 * is left out.
 */
function supersededRecords(
  connectionId: ConnectionId,
  superseded: readonly TopologyItem[],
  topology: readonly TopologyItem[],
  raw: RawInventory,
): TopologyEntrySuperseded[] {
  if (superseded.length === 0) {
    return [];
  }
  const regions = new Map<ProviderId, string>();
  const owners = new Map<ProviderId, ProviderId>();
  const firstEndpoints = new Map<ProviderId, ProviderId>();
  const learn = (item: TopologyItem | RawItem): void => {
    switch (item.category) {
      case "entity":
      case "fallback-resource":
        if (!regions.has(item.providerId)) regions.set(item.providerId, item.region);
        break;
      case "component":
        if (!owners.has(item.providerId)) owners.set(item.providerId, item.entityProviderId);
        break;
      case "link":
        if (!firstEndpoints.has(item.providerId)) {
          firstEndpoints.set(item.providerId, item.endpoints[0]);
        }
        break;
      case "membership":
        break;
    }
  };
  for (const item of topology) learn(item);
  for (const entity of raw.entities) learn({ ...entity, category: "entity" });
  for (const resource of raw.fallbackResources)
    learn({ ...resource, category: "fallback-resource" });
  for (const component of raw.components) learn({ ...component, category: "component" });
  for (const link of raw.links) learn({ ...link, category: "link" });

  // Entities, Components, and Links share one key space, so a provider identifier names one item.
  const regionOf = (providerId: ProviderId): string | undefined => {
    const component = firstEndpoints.get(providerId) ?? providerId;
    const entity = owners.get(component) ?? component;
    return regions.get(entity);
  };

  const records: TopologyEntrySuperseded[] = [];
  for (const item of superseded) {
    const providerId = item.category === "membership" ? item.memberProviderId : item.providerId;
    const region = regionOf(providerId);
    if (region === undefined) {
      continue;
    }
    const base = { connectionId, dataHall: dataHallId(connectionId, region) };
    switch (item.category) {
      case "entity":
        records.push({
          ...base,
          kind: "topology-entry-superseded",
          entryCategory: "entity",
          key: entityKey(connectionId, item.providerId),
          problem: `The Topology_Definition entity entry ${JSON.stringify(item.providerId)} is superseded by the entity that the Cloud_Adapter reports with its key.`,
        });
        break;
      case "component":
        records.push({
          ...base,
          kind: "topology-entry-superseded",
          entryCategory: "component",
          key: componentKey(connectionId, item.providerId),
          problem: `The Topology_Definition Component entry ${JSON.stringify(item.providerId)} is superseded by the Component that the Cloud_Adapter reports with its key.`,
        });
        break;
      case "link":
        records.push({
          ...base,
          kind: "topology-entry-superseded",
          entryCategory: "link",
          key: linkKey(connectionId, item.providerId),
          problem: `The Topology_Definition Link entry ${JSON.stringify(item.providerId)} is superseded by the Link that the Cloud_Adapter reports with its key.`,
        });
        break;
      case "membership":
        records.push({
          ...base,
          kind: "topology-entry-superseded",
          entryCategory: "membership",
          key: entityKey(connectionId, item.memberProviderId),
          associationKind: item.associationKind,
          groupEntityKey: entityKey(connectionId, item.groupEntityProviderId),
          problem: `The Topology_Definition membership entry of ${JSON.stringify(item.memberProviderId)} in ${JSON.stringify(item.groupEntityProviderId)} through ${item.associationKind} is superseded by the memberships of ${item.associationKind} that the Cloud_Adapter reports for the member.`,
        });
        break;
    }
  }
  return records;
}

function authenticationProblem(failure: Exclude<AuthResult, { outcome: "ok" }>): string {
  switch (failure.outcome) {
    case "authentication-error":
      return `The provider rejected the authentication of the Cloud_Connection: ${failure.problem}`;
    case "provider-error":
      return `The authentication attempt failed with a provider error: ${failure.problem}`;
    case "rate-limited":
      return `The authentication attempt was answered with a rate-limit response: ${failure.problem}`;
  }
}

// ---------------------------------------------------------------------------------------------
// The Inventory_Service
// ---------------------------------------------------------------------------------------------

export class InventoryService {
  readonly #registry: ExtensionRegistry;
  readonly #runtime: AdapterRuntime;
  readonly #secrets: Pick<SecretResolver, "resolveAll">;
  readonly #constructors: AdapterConstructors;
  readonly #cloudSignInFlows: CloudSignInFlows | undefined;
  readonly #chooseSeed: () => number;
  readonly #onSinkError: ((error: unknown) => void) | undefined;
  readonly #topology: (connectionId: ConnectionId) => readonly TopologyItem[];
  readonly #deploymentExternalId: (() => string) | undefined;
  readonly #readerSources: ReaderSources | undefined;
  readonly #hasReader: (connectionId: ConnectionId) => boolean;
  readonly #requestRefresh: ((connectionId: ConnectionId) => void) | undefined;
  readonly #entries = new Map<ConnectionId, Entry>();
  /** The sink of the activity reads; absent before `startActivity` (file header). */
  #activitySink: ActivitySink | undefined;
  #activityStopped = false;
  /** Every activity read that runs, including those whose results are dropped. */
  readonly #activityRunning = new Set<Promise<void>>();

  constructor(options: InventoryServiceOptions) {
    this.#registry = options.registry;
    this.#runtime = options.runtime;
    this.#secrets = options.secrets;
    this.#constructors = options.constructors ?? DEFAULT_ADAPTER_CONSTRUCTORS;
    this.#cloudSignInFlows = options.cloudSignInFlows;
    this.#chooseSeed = options.chooseSeed ?? chooseSimulationSeed;
    this.#onSinkError = options.onSinkError;
    this.#topology = options.topology ?? (() => []);
    this.#deploymentExternalId = options.deploymentExternalId;
    this.#readerSources = options.readerSources;
    this.#hasReader = options.hasReader ?? (() => false);
    this.#requestRefresh = options.requestRefresh;
  }

  /** Every registered Cloud_Connection by identifier, in registration order. */
  get connections(): ReadonlyMap<ConnectionId, ConnectionRuntime> {
    return new Map([...this.#entries].map(([id, entry]) => [id, this.#runtimeOf(entry)]));
  }

  /** One registered Cloud_Connection, or undefined. */
  connection(connectionId: ConnectionId): ConnectionRuntime | undefined {
    const entry = this.#entries.get(connectionId);
    return entry === undefined ? undefined : this.#runtimeOf(entry);
  }

  /**
   * A change of the Reading_Cloud_Identity of a Quick_Connect Cloud_Connection (keyless-connections
   * design choice 7), which the readers shell reports: the Cloud_Connection authenticates again
   * under the new reader before its next read, and an immediate refresh is asked for, so reading
   * resumes, or the No_Reader state shows, at once. Does nothing for an unknown identifier.
   */
  readerChanged(connectionId: ConnectionId): void {
    const entry = this.#entries.get(connectionId);
    if (entry === undefined) {
      return;
    }
    entry.authenticated = false;
    this.#requestRefresh?.(connectionId);
  }

  /**
   * Registers every Cloud_Connection of the Backend_Configuration, in its order (Req 1.1). Where any
   * has an adapter type that the build does not provide, it registers none and returns the faults,
   * which abort startup. An unreadable Secret_Reference marks only its Cloud_Connection Unavailable
   * (Req 1.23). Makes no provider request.
   */
  async load(connections: readonly CloudConnection[]): Promise<LoadResult> {
    const faults = adapterTypeFaults(connections, this.#constructors);
    if (faults.length > 0) {
      return { ok: false, faults };
    }
    const entries: Entry[] = [];
    for (const connection of connections) {
      const created = this.#create(connection);
      if (!created.ok) {
        return { ok: false, faults: [created.fault] };
      }
      entries.push(created.entry);
    }
    await Promise.all(entries.map((entry) => this.#readCredentials(entry)));
    for (const entry of entries) {
      this.#put(entry);
    }
    return { ok: true, connections: entries.map((entry) => this.#runtimeOf(entry)) };
  }

  /**
   * Registers one Cloud_Connection, in place of a registered one with the same identifier, by the
   * same path as `load`; administration's saving calls it (Req 1.3). Makes no provider request.
   */
  async register(connection: CloudConnection): Promise<RegisterResult> {
    const created = this.#create(connection);
    if (!created.ok) {
      return created;
    }
    await this.#readCredentials(created.entry);
    this.#put(created.entry);
    return { ok: true, connection: this.#runtimeOf(created.entry) };
  }

  /**
   * Drops the registered Cloud_Connection, so `tick` and `recordedProblems` no longer serve it;
   * administration's deletion calls it (administration Req 1.6; administration design choice 17).
   * Returns whether a Cloud_Connection with the identifier was registered. Makes no provider
   * request.
   */
  remove(connectionId: ConnectionId): boolean {
    const entry = this.#entries.get(connectionId);
    if (entry !== undefined) {
      cancelActivity(entry);
    }
    return this.#entries.delete(connectionId);
  }

  /**
   * Starts the activity reads of every registered Cloud_Connection, and of each one registered
   * later, each on its own timer, and hands each successful read to `sink` (file header,
   * "Activity reads"). Makes no provider request at once.
   *
   * @throws Error when the activity reads were started or stopped before.
   */
  startActivity(sink: ActivitySink): void {
    if (this.#activitySink !== undefined || this.#activityStopped) {
      throw new Error("The activity reads were started before");
    }
    this.#activitySink = sink;
    for (const entry of this.#entries.values()) {
      this.#scheduleActivity(entry);
    }
  }

  /** Cancels every activity timer and waits for the reads in flight, whose results are dropped. */
  async stopActivity(): Promise<void> {
    this.#activityStopped = true;
    for (const entry of this.#entries.values()) {
      cancelActivity(entry);
    }
    await Promise.all([...this.#activityRunning]);
  }

  /**
   * The failed activity read of the Cloud_Connection that stands for Administrators (Req 26.13):
   * at most one, the most recent since the last successful read. Empty for an unknown identifier.
   */
  activityProblems(connectionId: ConnectionId): ActivityReadFailed[] {
    const failure = this.#entries.get(connectionId)?.activity.failure;
    return failure === undefined ? [] : [failure];
  }

  /**
   * The problems that this service records for Administrators about the Cloud_Connection: the
   * errors of the Unavailable mark, then the `incomplete-data` and structure problems and the
   * `topology-entry-superseded` records of the last successful full read (administration
   * Req 5.13). Empty for an unknown identifier. No problem holds a credential value.
   */
  recordedProblems(connectionId: ConnectionId): RecordedProblem[] {
    const entry = this.#entries.get(connectionId);
    if (entry === undefined) {
      return [];
    }
    return [...entry.errors, ...entry.incompleteData, ...entry.structure, ...entry.superseded];
  }

  /**
   * The Cloud_Sign_In settings of the Cloud_Connection with the values last read through their
   * Secret_References, for its Cloud_Sign_In flow only (access-and-audit Req 3.12). Empty options
   * and secrets where the Backend_Configuration gives no Cloud_Sign_In settings. Undefined for an
   * unknown identifier and while a Secret_Reference of the Cloud_Connection cannot be read.
   */
  cloudSignInSettings(connectionId: ConnectionId): ResolvedCloudSignInSettings | undefined {
    return this.#entries.get(connectionId)?.signIn;
  }

  /**
   * The Cloud_Sign_In flow of the Cloud_Connection, whose `descriptor` its adapter reports as
   * `cloudSignIn`, or `null` where it has none (access-and-audit Req 3.1, 3.3). Undefined for an
   * unknown identifier.
   */
  cloudSignInFlow(connectionId: ConnectionId): CloudSignInFlow | null | undefined {
    return this.#entries.get(connectionId)?.cloudSignInFlow;
  }

  /**
   * One refresh step of the Cloud_Connection (file comment).
   *
   * @throws RangeError for an identifier that no registered Cloud_Connection has.
   */
  async tick(connectionId: ConnectionId): Promise<TickResult> {
    const entry = this.#entries.get(connectionId);
    if (entry === undefined) {
      throw new RangeError(
        `No Cloud_Connection with the identifier ${JSON.stringify(connectionId)} is registered`,
      );
    }
    if (entry.errors.length > 0 && !(await this.#readCredentials(entry))) {
      return this.#unavailable(entry);
    }
    if (this.#noReader(entry)) {
      // Nobody who can read is connected: no provider request (design choice 8).
      entry.authenticated = false;
      return { outcome: "no-reader", connectionId, availability: this.#availabilityOf(entry) };
    }
    if (!entry.authenticated) {
      const auth = await settled(() => entry.adapter.authenticate(), "authentication attempt");
      if (auth.outcome !== "ok") {
        this.#mark(entry, authenticationProblem(auth));
        return this.#unavailable(entry);
      }
      entry.authenticated = true;
      entry.errors = [];
    }

    const read = await settled(() => entry.adapter.retrieveInventory(), "read request");
    if (read.outcome === "authentication-error") {
      this.#mark(
        entry,
        `A read request was answered with an authentication error: ${read.problem}`,
      );
      return this.#unavailable(entry);
    }
    if (read.outcome !== "ok") {
      return {
        outcome: "read-failed",
        connectionId,
        failure: read,
        availability: this.#availabilityOf(entry),
      };
    }
    return this.#refreshed(entry, read.value);
  }

  // -------------------------------------------------------------------------------------------

  #create(
    given: CloudConnection,
  ): { ok: true; entry: Entry } | { ok: false; fault: AdapterFactoryFault } {
    const connection = withSeed(given, this.#chooseSeed);
    const held: Entry["held"] = { values: undefined };
    const source: CredentialSource = { current: () => held.values };
    const creation = createCloudAdapter(connection, {
      registry: this.#registry,
      runtime: this.#runtime,
      constructors: this.#constructors,
      ...(this.#cloudSignInFlows !== undefined ? { cloudSignInFlows: this.#cloudSignInFlows } : {}),
      credentialsOf: () => source,
      ...(this.#onSinkError !== undefined ? { onSinkError: this.#onSinkError } : {}),
      ...(this.#deploymentExternalId !== undefined
        ? { deploymentExternalId: this.#deploymentExternalId }
        : {}),
      ...(this.#readerSources !== undefined ? { readerSources: this.#readerSources } : {}),
    });
    if (!creation.ok) {
      return creation;
    }
    return {
      ok: true,
      entry: {
        connection,
        adapter: creation.created.adapter,
        readGate: creation.created.readGate,
        cloudSignInFlow: creation.created.cloudSignInFlow,
        held,
        signIn: undefined,
        authenticated: false,
        errors: [],
        structure: [],
        incompleteData: [],
        superseded: [],
        activity: {
          interval: activityIntervalSecondsOf(connection) * MS_PER_SECOND,
          values: new Map(),
          failure: undefined,
          cancel: undefined,
          inFlight: undefined,
        },
      },
    };
  }

  /** Registers the entry in place of the one with its identifier, whose activity timer stops. */
  #put(entry: Entry): void {
    const old = this.#entries.get(entry.connection.id);
    if (old !== undefined) {
      cancelActivity(old);
    }
    this.#entries.set(entry.connection.id, entry);
    this.#scheduleActivity(entry);
  }

  /**
   * Sets the timer of the entry's first activity read one Activity_Interval from now, where the
   * reads are started, not stopped, and on for the Cloud_Connection (file header).
   */
  #scheduleActivity(entry: Entry): void {
    const { interval } = entry.activity;
    if (
      this.#activitySink === undefined ||
      this.#activityStopped ||
      interval <= 0 ||
      entry.adapter.readActivity === undefined
    ) {
      return;
    }
    const due = this.#runtime.clock.now() + interval;
    entry.activity.cancel = this.#runtime.timers.setTimeout(
      () => this.#onActivity(entry, due),
      interval,
    );
  }

  /** One activity timer, standing for the boundary `due`: the next timer, then one read. */
  #onActivity(entry: Entry, due: number): void {
    const { activity } = entry;
    activity.cancel = undefined;
    if (this.#activityStopped || this.#entries.get(entry.connection.id) !== entry) {
      return;
    }
    const now = this.#runtime.clock.now();
    let next = due + activity.interval;
    while (next <= now) {
      next += activity.interval;
    }
    activity.cancel = this.#runtime.timers.setTimeout(
      () => this.#onActivity(entry, next),
      next - now,
    );
    const readActivity = entry.adapter.readActivity;
    if (
      readActivity === undefined ||
      activity.inFlight !== undefined ||
      entry.errors.length > 0 ||
      !entry.authenticated
    ) {
      return;
    }
    // Assigned before the body passes its first `await`, which is the only place it is read.
    let run!: Promise<void>;
    run = (async () => {
      const read = await settled(() => readActivity(), "activity read");
      this.#activityRunning.delete(run);
      activity.inFlight = undefined;
      const sink = this.#activitySink;
      if (
        sink === undefined ||
        this.#activityStopped ||
        this.#entries.get(entry.connection.id) !== entry
      ) {
        return; // Stopped, removed, or replaced while in flight: the result is dropped.
      }
      const at = this.#runtime.clock.now();
      if (read.outcome !== "ok") {
        activity.failure = {
          kind: "activity-read-failed",
          connectionId: entry.connection.id,
          outcome: read.outcome,
          failures: (activity.failure?.failures ?? 0) + 1,
          at,
          problem: activityProblem(read),
        };
        return;
      }
      activity.failure = undefined;
      const values = new Map<ItemKey, ActivityValues>();
      for (const item of read.value.items) {
        const key = activityKey(entry.connection.id, item);
        const folded: ActivityValues = { ...activity.values.get(key), ...item.values };
        activity.values.set(key, folded);
        values.set(key, folded);
      }
      try {
        sink.read(entry.connection.id, values, at);
      } catch {
        // The State_Sync records the failures of its own steps; the held values stay folded.
      }
    })();
    this.#activityRunning.add(run);
    activity.inFlight = run;
  }

  /**
   * Reads every Secret_Reference of the Cloud_Connection again (Req 1.17, 1.24), its own
   * credentials and the secrets among its Cloud_Sign_In settings (access-and-audit Req 3.12). On
   * success the adapter's credential source holds the new values of the own credentials and the
   * entry holds the resolved Cloud_Sign_In settings; otherwise neither holds any, and the
   * Cloud_Connection is marked Unavailable with one error per unreadable reference (Req 1.23).
   */
  async #readCredentials(entry: Entry): Promise<boolean> {
    const { connection } = entry;
    let errors: CloudConnectionError[];
    try {
      const signInConfig = connection.cloudSignIn;
      // A Quick_Connect Cloud_Connection has no read credentials of its own: it reads through
      // the reader source (keyless-connections design choice 7).
      const quickConnect = isQuickConnect(connection);
      const [own, signIn] = await Promise.all([
        quickConnect
          ? ({ ok: true, values: {} } as const)
          : this.#secrets.resolveAll(connection.credentials),
        this.#secrets.resolveAll(signInConfig?.credentials ?? {}, "Cloud_Sign_In credential"),
      ]);
      if (own.ok && signIn.ok) {
        entry.held.values = quickConnect ? undefined : own.values;
        entry.signIn = { options: { ...signInConfig?.options }, credentials: signIn.values };
        return true;
      }
      const failures: SecretReferenceError[] = [
        ...(own.ok ? [] : own.errors),
        ...(signIn.ok ? [] : signIn.errors),
      ];
      errors = failures.map((error) => ({
        kind: "connection-error",
        connectionId: connection.id,
        cause: "secret-reference",
        secretReference: error.reference,
        problem: error.message,
      }));
    } catch {
      errors = [
        {
          kind: "connection-error",
          connectionId: connection.id,
          cause: "secret-reference",
          problem: "The credentials of the Cloud_Connection could not be read.",
        },
      ];
    }
    entry.held.values = undefined;
    entry.signIn = undefined;
    entry.authenticated = false;
    entry.errors = errors;
    return false;
  }

  /** Marks the Cloud_Connection Unavailable with one authentication error (Req 1.4). */
  #mark(entry: Entry, problem: string): void {
    entry.authenticated = false;
    entry.errors = [
      {
        kind: "connection-error",
        connectionId: entry.connection.id,
        cause: "authentication",
        problem,
      },
    ];
  }

  /** Whether the entry is a Quick_Connect Cloud_Connection without a Reading_Cloud_Identity. */
  #noReader(entry: Entry): boolean {
    return isQuickConnect(entry.connection) && !this.#hasReader(entry.connection.id);
  }

  #availabilityOf(entry: Entry): ConnectionAvailability {
    return availabilityOf(entry, this.#noReader(entry));
  }

  #runtimeOf(entry: Entry): ConnectionRuntime {
    return runtimeOf(entry, this.#noReader(entry));
  }

  #unavailable(entry: Entry): TickResult {
    return {
      outcome: "unavailable",
      connectionId: entry.connection.id,
      availability: this.#availabilityOf(entry),
    };
  }

  #refreshed(entry: Entry, raw: RawInventory): TickResult {
    const connectionId = entry.connection.id;
    const topology = this.#topology(connectionId);
    const normalized = normalize({
      raw,
      topology,
      registry: this.#registry,
      capabilitySet: entry.adapter.capabilitySet,
      connectionId,
      receivedAt: this.#runtime.clock.now(),
    });
    entry.structure = normalized.problems;
    entry.incompleteData = normalized.incompleteData;
    entry.superseded = supersededRecords(connectionId, normalized.superseded, topology, raw);
    return {
      outcome: "refreshed",
      connectionId,
      refresh: {
        inventory: normalized.inventory,
        order: raw.order,
        problems: normalized.problems,
        incompleteData: normalized.incompleteData,
      },
      superseded: normalized.superseded,
      availability: this.#availabilityOf(entry),
    };
  }
}
