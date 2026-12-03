// The HallDataService (design.md, "HallDataService and Search_Service", "HTTP and WebSocket
// server", and "Performance and scale budget"; Data Models, "Wire contract"; Req 7.1, 8.1 to 8.7,
// 8.19 to 8.23, 9.21). It serves the hall data that a Rackwalk_Client requests over HTTP: the
// Data_Hall list with the public Extension_Declaration parts, and the Layout and state of one
// Data_Hall. It reads the WorldStates that the State_Sync holds and holds no state of its own
// beside the memoized responses. The HTTP routes (task 16.3) call it.
//
// Agreement with the updates. A client loads the Layout and state of a Data_Hall and then applies
// the `hall` parts of the State_Sync updates, so the response must hold exactly what those parts
// add and remove. `layoutAndStateOf` therefore reads the Data_Hall through the functions of `diff`:
// the same contents (`hallContentsOf`), the same wire records without `pairAssociations`
// (`toWireEntity`, `toWireComponent`), the same relationships (`hallRelationshipsOf`: the holders'
// own `pairAssociations` plus those that the reverse index finds whose holder lies in another
// Data_Hall, each only while the state holds both ends, Req 8.21), and the same Data_Hall list
// entries (`summaryOf`). Memberships travel per member, in each entity's, Component's, and Link's
// `groupEntities`, and not in `associations` (Req 9.21). Every list and map of the response is in
// code-unit order of its keys, so one WorldState always gives the same bytes.
//
// Memoization (Req 7.1). The response of a Data_Hall within the scale target is about 45 MB of
// JSON. The service keeps each Data_Hall's response serialized, together with a gzip copy, and
// hands the same two Buffers to every request until the Data_Hall changes, so later requests cost
// a copy. Callers must not modify the Buffers. The State_Sync's emissions tell what changed: the
// service is an update sink (`sink`, combined with the hub's through `fanOut`), and each `hall`
// part, and each Data_Hall that a `data-hall-list` part adds, removes, or changes, drops that
// Data_Hall's memoized response. Every change to what the response holds comes with a `hall` part
// of its Data_Hall, the Cloud_Connection_Status and the Capability_Set among them, because `diff`
// sends those in the part of every Data_Hall. The other Data_Halls keep theirs.
//
// Built lazily, once per change. The response is built at the first request after a change, not
// in the sink, and every later request until the next change shares that one build, including
// requests that arrive while it is compressed. Building in the sink would run inside every
// State_Sync step: about 0.1 to 0.3 s of serialization for each Data_Hall of the scale target that
// changed, whether or not any client has it open, before the hub sends the step's update, which
// Req 7.2 bounds to 2 seconds. A first request after a change pays the
// serialization and the compression, about 0.6 to 1.8 s by the performance budget, within the 3
// seconds of Req 7.1.
//
// Serialization and gzip. The JSON is written synchronously at the request, from the WorldState
// current at that moment, so the response is never older than the request. The gzip copy is made
// with the asynchronous `zlib.gzip` at the default level, which runs in the libuv thread pool and
// keeps the event loop free for the State_Sync and the other requests while it runs. A change
// that arrives while a build is compressed drops the build from the memo; the requests already
// waiting for it receive it, and the next request builds anew. A failed compression drops the
// build too, so the next request tries again.
//
// What `diff` leaves out. `diff` compares records without the receipt stamps (`reportedAt`) of
// their Health_Signals, so a step that only renews stamps sends no part and keeps the memoized
// response, which holds the stamps of its build. That is what a client holds that applied the
// updates, and the Health_States, which the stamps feed, are compared and sent in full.
//
// Cloud_Connections that come and go outside a step. `StateSync.addConnection` and
// `removeConnection` send no update. A request for a Data_Hall of a Cloud_Connection that the
// State_Sync no longer holds is a not-found result and drops the memoized response; a caller that
// replaces a Cloud_Connection's WorldState outside a step (administration, when it saves a
// Cloud_Connection) calls `invalidateConnection`. A not-found result is not memoized, so requests
// for identifiers of no Data_Hall do not grow the memo.
//
// No secret. The WorldState holds no credential: the Inventory_Service keeps the resolved values
// to itself and hands the State_Sync secret-free records only, and the Unavailable error of the
// Cloud_Connection_Status names a Secret_Reference, never its value (Req 1.18, 1.23). The service
// serves nothing but the WorldState and the registry's public parts.
//
// Views (access-and-audit design choice 9, Req 2.6). The error recorded with a Cloud_Connection's
// Unavailable mark reaches Administrators only. `layoutAndState(id, view)` serves the
// `administrator` view as the response that `layoutAndStateOf` assembles, and the `member` view as
// that response with `redactStatus` applied to its `connectionStatus`. Each memo records whether
// the status of its build carries an `unavailableError`. Where it does not, both views are the
// same bytes and share the one build of the `administrator` view, so the common case costs
// nothing extra. Where it does, each view is built lazily at its first request, as above, and
// kept until the Data_Hall's next change; the two builds read the same WorldState, because every
// change of the state drops the memo. A failed compression drops only the build of its view.
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type {
  ConnectionId,
  DataHallId,
  DataHallListResponse,
  DataHallSummary,
  EntityKey,
  HallHealth,
  HealthEntry,
  ItemKey,
  LayoutAndState,
  RackId,
  RowId,
  StateSyncPart,
} from "@rackwalk/contract";
import { dataHallId } from "../core/keys.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import {
  hallContentsOf,
  hallRelationshipsOf,
  summaryOf,
  toWireComponent,
  toWireEntity,
} from "../sync/diff.js";
import { type HallDataView, redactStatus } from "../sync/project.js";
import type { StateSync, StateSyncEmission, UpdateSink } from "../sync/state-sync.js";
import type { WorldState } from "../sync/world-state.js";

const gzipAsync = promisify(gzip);

// ---------------------------------------------------------------------------------------------
// The assembly (pure)
// ---------------------------------------------------------------------------------------------

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The values of the map in code-unit order of their keys. */
function sortedValues<K extends string, V>(map: ReadonlyMap<K, V>): V[] {
  return [...map.keys()].sort(compareCodeUnits).map((key) => map.get(key) as V);
}

/**
 * The Health_State of a Data_Hall whose state holds none. `recompute` gives every Data_Hall of the
 * Layout a Health_State (Req 4.16), so this stands only where that invariant fails.
 */
const UNKNOWN_DATA_HALL: HealthEntry = { state: "Unknown", reason: { inputs: [] } };

/**
 * The entries of the health map for the keys, in the order of the keys. A key without a
 * Health_State is left out, as `diff` leaves it out of its updates.
 */
function healthRecord<K extends string>(
  keys: Iterable<K>,
  healthOf: (key: K) => HealthEntry | undefined,
): Record<K, HealthEntry> {
  const entries: [K, HealthEntry][] = [];
  for (const key of keys) {
    const health = healthOf(key);
    if (health !== undefined) {
      entries.push([key, health]);
    }
  }
  return Object.fromEntries(entries) as Record<K, HealthEntry>;
}

/**
 * The entry of every Data_Hall of every WorldState in the Data_Hall list (Req 8.1), in code-unit
 * order of the Data_Hall identifiers.
 */
export function dataHallSummaries(states: Iterable<WorldState>): DataHallSummary[] {
  const summaries: DataHallSummary[] = [];
  for (const state of states) {
    for (const { id } of state.layout.dataHalls) {
      const contents = hallContentsOf(state, id);
      if (contents !== undefined) {
        summaries.push(summaryOf(state, contents));
      }
    }
  }
  return summaries.sort((a, b) => compareCodeUnits(a.id, b.id));
}

/**
 * The Layout and state of one Data_Hall of the WorldState (Req 8.2 to 8.6, 8.19 to 8.22, 9.21), or
 * undefined where the state's Layout holds no Data_Hall with the identifier. Pure.
 */
export function layoutAndStateOf(state: WorldState, id: DataHallId): LayoutAndState | undefined {
  const dataHall = state.layout.dataHalls.find((hall) => hall.id === id);
  const contents = hallContentsOf(state, id);
  if (dataHall === undefined || contents === undefined) {
    return undefined;
  }
  const { health } = state;
  const rowIds: RowId[] = dataHall.rows.map((row) => row.id);
  const rackIds: RackId[] = dataHall.rows.flatMap((row) => row.racks.map((rack) => rack.id));
  const placementKeys: EntityKey[] = [...contents.placements.keys()].sort(compareCodeUnits);
  const itemKeys: ItemKey[] = [
    ...contents.entities.keys(),
    ...contents.components.keys(),
    ...contents.links.keys(),
  ].sort(compareCodeUnits);

  const hallHealth: HallHealth = {
    dataHall: health.dataHalls.get(id) ?? UNKNOWN_DATA_HALL,
    rows: healthRecord(rowIds, (rowId) => health.rows.get(rowId)),
    racks: healthRecord(rackIds, (rackId) => health.racks.get(rackId)),
    equipment: healthRecord(placementKeys, (entityKey) => health.equipment.get(entityKey)),
    items: healthRecord(itemKeys, (itemKey) => health.items.get(itemKey)),
  };

  return {
    // First, so the serialized JSON begins with `{"racksPerRow":` (Req 8.2).
    racksPerRow: contents.racksPerRow,
    dataHall,
    entities: sortedValues(contents.entities).map(toWireEntity),
    components: sortedValues(contents.components).map(toWireComponent),
    links: sortedValues(contents.links),
    associations: hallRelationshipsOf(state, contents),
    health: hallHealth,
    capabilitySet: state.capabilitySet,
    connectionStatus: state.connectionStatus,
    // The active Operations whose targets the Data_Hall holds (vm-operations Req 5.17); the
    // entities and Components above carry their pending overlay (design choice 4).
    operations: sortedValues(contents.operations),
  };
}

/**
 * The Layout and state as the view receives it (access-and-audit Req 2.6): the given object for
 * the `administrator` view and wherever the status carries no `unavailableError`, else a copy whose
 * `connectionStatus` is without it. Pure; never changes the given object.
 */
export function layoutAndStateForView(data: LayoutAndState, view: HallDataView): LayoutAndState {
  const connectionStatus = redactStatus(data.connectionStatus, view);
  return connectionStatus === data.connectionStatus ? data : { ...data, connectionStatus };
}

// ---------------------------------------------------------------------------------------------
// The service
// ---------------------------------------------------------------------------------------------

/** The Layout and state of one Data_Hall, serialized (file header, "Memoization"). */
export interface SerializedLayoutAndState {
  /** The `LayoutAndState` as compact JSON in UTF-8. */
  readonly json: Buffer;
  /** The gzip copy of `json`, for a request that accepts gzip. */
  readonly gzip: Buffer;
}

/** The result of `layoutAndState`. */
export type LayoutAndStateLookup =
  | { readonly found: true; readonly response: SerializedLayoutAndState }
  /** No Cloud_Connection that the State_Sync holds has a Data_Hall with the identifier. */
  | { readonly found: false };

export interface HallDataServiceOptions {
  /** Where the WorldState of every Cloud_Connection is read: the `StateSync`. */
  readonly source: Pick<StateSync, "connectionIds" | "state">;
  /** The registry of the enabled Extensions, whose public parts the Data_Hall list carries. */
  readonly registry: Pick<ExtensionRegistry, "publicParts">;
}

/** The memoized builds of a Data_Hall's response since its last change (file header, "Views"). */
interface Memo {
  /** The Cloud_Connection whose WorldState the builds read. */
  readonly connectionId: ConnectionId;
  /**
   * Whether the Cloud_Connection_Status of the builds carries an `unavailableError`: then each
   * view has a build of its own, else every view shares the `administrator` build.
   */
  readonly split: boolean;
  /** The build of each view requested so far, keyed by `buildKey`. */
  readonly builds: Map<HallDataView, Promise<SerializedLayoutAndState>>;
}

/** The key of the build that serves the view in the memo. */
function buildKey(memo: Memo, view: HallDataView): HallDataView {
  return memo.split ? view : "administrator";
}

const NOT_FOUND: LayoutAndStateLookup = Object.freeze({ found: false });

export class HallDataService {
  readonly #source: HallDataServiceOptions["source"];
  readonly #registry: HallDataServiceOptions["registry"];
  /** The memoized build of each Data_Hall requested since its last change. */
  readonly #memos = new Map<DataHallId, Memo>();

  /**
   * The update sink to give the `StateSync`, through `fanOut` before the hub's: it drops the
   * memoized response of every Data_Hall that the update changes (file header).
   */
  readonly sink: UpdateSink = (emission: StateSyncEmission) =>
    this.#invalidateParts(emission.update.parts);

  constructor(options: HallDataServiceOptions) {
    this.#source = options.source;
    this.#registry = options.registry;
  }

  /**
   * The Data_Hall list: every Data_Hall of every Cloud_Connection with its identifier, Region name,
   * Cloud_Connection identifier and name, and Health_State, in code-unit order of the identifiers
   * (Req 8.1), and the public parts of every enabled Extension_Declaration (Req 8.23).
   */
  dataHallList(): DataHallListResponse {
    const states: WorldState[] = [];
    for (const connectionId of this.#source.connectionIds) {
      const state = this.#source.state(connectionId);
      if (state !== undefined) {
        states.push(state);
      }
    }
    return {
      dataHalls: dataHallSummaries(states),
      extensions: [...this.#registry.publicParts()],
    };
  }

  /**
   * The Layout and state of one Data_Hall as the view receives it, serialized with its gzip copy
   * (Req 7.1, 8.2 to 8.7, 8.19 to 8.22; access-and-audit Req 2.6), or a not-found result for an
   * identifier of no current Data_Hall. Every request of a view until the Data_Hall's next change
   * receives the same Buffers, and both views receive the same Buffers while the
   * Cloud_Connection_Status carries no `unavailableError` (file header, "Views").
   */
  async layoutAndState(id: DataHallId, view: HallDataView): Promise<LayoutAndStateLookup> {
    const connectionId = this.#connectionOf(id);
    if (connectionId === undefined) {
      this.#memos.delete(id);
      return NOT_FOUND;
    }
    const current = this.#memos.get(id);
    let memo = current !== undefined && current.connectionId === connectionId ? current : undefined;
    let response = memo === undefined ? undefined : memo.builds.get(buildKey(memo, view));
    if (memo === undefined || response === undefined) {
      const data = this.#assemble(connectionId, id);
      if (data === undefined) {
        this.#memos.delete(id);
        return NOT_FOUND;
      }
      if (memo === undefined) {
        memo = {
          connectionId,
          split: data.connectionStatus.unavailableError !== undefined,
          builds: new Map(),
        };
        this.#memos.set(id, memo);
      }
      const key = buildKey(memo, view);
      response = this.#build(id, memo, key, layoutAndStateForView(data, key));
    }
    return { found: true, response: await response };
  }

  /**
   * Drops the memoized response of every Data_Hall of the Cloud_Connection. A caller that replaces
   * a Cloud_Connection's WorldState outside a State_Sync step calls it (file header).
   */
  invalidateConnection(connectionId: ConnectionId): void {
    for (const [id, memo] of this.#memos) {
      if (memo.connectionId === connectionId) {
        this.#memos.delete(id);
      }
    }
  }

  // -------------------------------------------------------------------------------------------

  /** The Cloud_Connection whose Data_Halls the identifier would name, of those the source holds. */
  #connectionOf(id: DataHallId): ConnectionId | undefined {
    // The encoded Cloud_Connection identifier holds no `:`, so at most one prefix matches.
    return this.#source.connectionIds.find((connectionId) =>
      id.startsWith(dataHallId(connectionId, "")),
    );
  }

  /** The Data_Hall's response assembled from the current WorldState, or undefined. */
  #assemble(connectionId: ConnectionId, id: DataHallId): LayoutAndState | undefined {
    const state = this.#source.state(connectionId);
    return state === undefined ? undefined : layoutAndStateOf(state, id);
  }

  /**
   * Serializes the view's response now, starts its compression, and keeps the build in the memo
   * under the key.
   */
  #build(
    id: DataHallId,
    memo: Memo,
    key: HallDataView,
    data: LayoutAndState,
  ): Promise<SerializedLayoutAndState> {
    const json = Buffer.from(JSON.stringify(data), "utf8");
    const response = gzipAsync(json).then((compressed) => ({ json, gzip: compressed }));
    memo.builds.set(key, response);
    // A failed compression is not kept, so the next request tries again; the requests that wait
    // for this build receive the error.
    response.catch(() => {
      if (this.#memos.get(id) === memo && memo.builds.get(key) === response) {
        memo.builds.delete(key);
      }
    });
    return response;
  }

  /** Drops the memoized response of every Data_Hall that the parts change. */
  #invalidateParts(parts: readonly StateSyncPart[]): void {
    for (const part of parts) {
      if (part.kind === "hall") {
        this.#memos.delete(part.dataHall);
      } else if (part.kind === "data-hall-list") {
        for (const summary of [...part.added, ...part.changed]) {
          this.#memos.delete(summary.id);
        }
        for (const id of part.removed) {
          this.#memos.delete(id);
        }
      }
    }
  }
}
