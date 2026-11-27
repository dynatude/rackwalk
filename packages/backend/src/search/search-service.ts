// The Search_Service (design.md, "HallDataService and Search_Service"; design choice 2; Req 8.15,
// 8.24, 9.22). It runs in the Rackwalk_Backend and indexes the displayed state of every Data_Hall
// of every Cloud_Connection, so a search spans Data_Halls that a Rackwalk_Client does not have open
// (decisions.md item 13). `searchPage` answers a term with one page of at most `SEARCH_PAGE_SIZE`
// matching records in the order of hall-view Requirement 2, criterion 10, the count of all matches,
// and the cursor of the next page (hall-view Requirement 2, criteria 6 and 11; hall-view design
// choice 24; "Order and paging" below).
//
// The index. One record per entity and per Component of every Data_Hall (`SearchRecord` in the
// contract), as the hall data holds them: an entity lies in the Data_Hall of its Region, and a
// Component in the Data_Hall of its entity, as `diff` places them (`sync/diff.ts`). Each record
// carries the kind, the name, the identifier, the Data_Hall, and the values of the search fields
// that the Extension_Declaration names for the kind (Req 9.22), by field name, where the item has a
// value for the field. An entity record also carries the Row, the Rack, and the first and last
// Rack_Slot of the entity's Equipment; an entity without Equipment, such as a group entity, has
// none of the three (decisions.md item 38). A Component record carries its Panel_Face and the key
// of its entity, through which hall-view locates it, and the entity's name, with which hall-view
// labels the result also in a Data_Hall that it does not have open (hall-view Req 2.6). The
// entity's name is not matched and is no part of the sort key. Links are not indexed.
//
// The identifier is the provider identifier (`providerId`), the identifier that the Cloud_Adapter
// reports or the Topology_Definition gives (contract `SearchRecordBase`; Req 2.7, 9.20), and not
// the key, which only prefixes it with the Cloud_Connection's encoded identifier.
//
// Currency. The State_Sync hands every step's `{ update, state }` to its sink (`StateSyncEmission`);
// the composition root (task 16.4) calls `apply` with each emission before it hands it on to the
// update hub, and `removeConnection` when it removes a Cloud_Connection from the State_Sync, which
// emits nothing for the removal. `apply` updates the index incrementally from the update's `hall`
// parts: each part's entity, placement, Rack, and Component changes touch only the records that
// they name, so a step costs time in proportion to its changes rather than to the Inventory. An
// entity change that renames the entity also rewrites the records of the entity's Components in
// its Data_Hall, which the index finds through its Components by entity, so a rename costs time in
// proportion to that entity's Components. A Component change that arrives before its entity's
// change in the same part gets the entity's name when the entity change follows. A
// Data_Hall that the `data-hall-list` part removes is dropped after its `hall` part, which removes
// everything in it. The first emission of a Cloud_Connection that the index does not hold yet
// indexes the emission's whole state (`load`), so the index never depends on having seen the
// Cloud_Connection's earlier steps. A step whose update has no part changed nothing that the
// clients receive, and the State_Sync does not call the sink for it.
//
// Matching. A record matches a term when its name, its identifier, or one of its search-field
// values contains the term, compared case-insensitively (hall-view Requirement 2, criterion 6).
// - Both sides go through `foldForSearch`: Unicode NFC, then the locale-independent default
//   Unicode case mappings `toUpperCase` and then `toLowerCase`, then the final sigma ς as σ. The
//   round trip through upper case gives the full case mappings that `toLowerCase` alone leaves
//   out, so "STRASSE" finds "straße" and "ﬁ" finds "fi", much as Unicode full case folding does.
//   No locale applies: "I" folds to "i" and "İ" (U+0130) to "i̇" (i with U+0307), as full case
//   folding gives, so the Turkish dotted capital finds only the dotted form. Accents count: "e"
//   does not find "é".
// - A number or boolean value matches through its JavaScript text (`String`), so 1200 is found by
//   "120"; a list value matches through each of its elements.
// - The term is trimmed of leading and trailing white space. A term that is empty after trimming
//   matches nothing, since every text contains the empty term. The contract sets no length limit
//   on the term.
//
// Order and paging (hall-view Requirement 2, criteria 10 and 11; design choice 24). Each match has
// a sort key, the `SearchCursor` of the contract: whether its folded name, folded identifier, or a
// folded search-field value equals the folded trimmed term (true first), whether it lies in the
// request's current Data_Hall (true first), its folded name, its folded identifier, and its key,
// each string in code-unit order (`compareSortKeys`). No two records share a key, so the order is
// total. A page holds the matches whose sort key is strictly greater than the request's cursor, or
// all matches without one, and of these the `SEARCH_PAGE_SIZE` smallest, in order. The `total`
// counts every match of the term, on every page. The `nextCursor`, the sort key of the page's last
// record, is present exactly when more matches follow it. Because the cursor is a sort key and not
// an offset, a record that is present and unchanged in the index before and after a change between
// two requests is neither repeated nor skipped. The cursor is only meaningful with the term and the
// current Data_Hall of the request that returned it.
//
// Performance. A search is one linear scan of the folded texts of every record; the matches after
// the cursor go through a bounded max-heap that keeps the `SEARCH_PAGE_SIZE` smallest sort keys, so
// a short term that matches most records costs a heap comparison per match and a heap insertion
// only for a match smaller than the largest kept, never a sort of all matches. A match's sort key
// is compared with the cursor and the heap without being allocated. At the scale target (22,000
// Servers and 130,000 Components per Data_Hall, about 150,000 records with two to four texts each),
// one page took 13 to 28 ms on the development machine, the first page and the pages after a
// cursor alike, also for a term that matches all 152,000 records (measured once with the built
// output and synthetic records, five consecutive pages per term), well inside the 1 second of
// hall-view Requirement 2, criteria 6 and 11, so no n-gram index is built. Indexing such a Data_Hall whole (`load`, also at a
// Cloud_Connection's first emission) took about 0.75 s, once; the incremental `apply` of a step
// costs time in proportion to the step's changes.
import type {
  ComponentKey,
  ComponentSearchRecord,
  ConnectionId,
  DataHallId,
  EntityKey,
  EntitySearchRecord,
  FieldValue,
  FieldValues,
  HallPart,
  KindName,
  RackId,
  RowId,
  SearchCursor,
  SearchRecord,
  SearchResponse,
  StateSyncUpdate,
  WireComponent,
  WireEntity,
  WirePlacement,
} from "@rackwalk/contract";
import { SEARCH_PAGE_SIZE } from "@rackwalk/contract";
import { dataHallId } from "../core/keys.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import type { WorldState } from "../sync/world-state.js";

/**
 * The text that matching compares (file header, "Matching"): NFC, the default Unicode upper case
 * mapping and then the lower case mapping, and the final sigma as σ. Locale-independent. hall-view
 * uses it for its "equals the term" order, so both compare text alike.
 */
export function foldForSearch(text: string): string {
  const folded = text.normalize("NFC").toUpperCase().toLowerCase();
  return folded.includes("ς") ? folded.replaceAll("ς", "σ") : folded;
}

/** One record with the folded texts that a term is matched against. */
interface IndexEntry<R extends SearchRecord> {
  readonly record: R;
  /** The folded name of the record, a part of its sort key. */
  readonly foldedName: string;
  /** The folded identifier (`providerId`) of the record, a part of its sort key. */
  readonly foldedProviderId: string;
  /** The folded name, identifier, and search-field values of the record. */
  readonly folded: readonly string[];
}

/** The parameters of one search page request (file header, "Order and paging"). */
export interface SearchPageRequest {
  /** The search term, as the User entered it. */
  readonly term: string;
  /** The current Data_Hall of the User, whose matches come before those of other Data_Halls. */
  readonly currentDataHall?: DataHallId | undefined;
  /** The `nextCursor` of the previous page; without it, the first page. */
  readonly after?: SearchCursor | undefined;
}

/**
 * Compares two sort keys in the order of hall-view Requirement 2, criterion 10 (file header,
 * "Order and paging"): `equalsTerm` true first, then `inCurrentDataHall` true first, then the
 * folded name, the folded identifier, and the key, each in code-unit order. Negative when `a`
 * comes first.
 */
export function compareSortKeys(a: SearchCursor, b: SearchCursor): number {
  return compareParts(a.equalsTerm, a.inCurrentDataHall, a.name, a.providerId, a.key, b);
}

/** `compareSortKeys` of a sort key given by its parts, so that no object is allocated per match. */
function compareParts(
  equalsTerm: boolean,
  inCurrentDataHall: boolean,
  name: string,
  providerId: string,
  key: string,
  other: SearchCursor,
): number {
  if (equalsTerm !== other.equalsTerm) {
    return equalsTerm ? -1 : 1;
  }
  if (inCurrentDataHall !== other.inCurrentDataHall) {
    return inCurrentDataHall ? -1 : 1;
  }
  return (
    compareCodeUnits(name, other.name) ||
    compareCodeUnits(providerId, other.providerId) ||
    compareCodeUnits(key, other.key)
  );
}

/** One kept match of a page: its sort key and its record. */
interface Candidate {
  readonly sortKey: SearchCursor;
  readonly record: SearchRecord;
}

/**
 * A max-heap of at most `capacity` candidates by sort key, which keeps the `capacity` smallest of
 * the candidates offered (file header, "Performance").
 */
class BoundedSelection {
  readonly #capacity: number;
  readonly #heap: Candidate[] = [];

  constructor(capacity: number) {
    this.#capacity = capacity;
  }

  /** Whether a match with these sort key parts would be kept. */
  admits(
    equalsTerm: boolean,
    inCurrentDataHall: boolean,
    name: string,
    providerId: string,
    key: string,
  ): boolean {
    const largest = this.#heap[0];
    return (
      this.#heap.length < this.#capacity ||
      (largest !== undefined &&
        compareParts(equalsTerm, inCurrentDataHall, name, providerId, key, largest.sortKey) < 0)
    );
  }

  /** Keeps the candidate, dropping the largest kept where the selection is full; call after `admits`. */
  add(candidate: Candidate): void {
    const heap = this.#heap;
    if (heap.length < this.#capacity) {
      heap.push(candidate);
      this.#siftUp(heap.length - 1);
    } else {
      heap[0] = candidate;
      this.#siftDown(0);
    }
  }

  /** The kept candidates, smallest sort key first. */
  sorted(): Candidate[] {
    return [...this.#heap].sort((a, b) => compareSortKeys(a.sortKey, b.sortKey));
  }

  #larger(i: number, j: number): boolean {
    const a = this.#heap[i];
    const b = this.#heap[j];
    return a !== undefined && b !== undefined && compareSortKeys(a.sortKey, b.sortKey) > 0;
  }

  #swap(i: number, j: number): void {
    const heap = this.#heap;
    const a = heap[i] as Candidate;
    heap[i] = heap[j] as Candidate;
    heap[j] = a;
  }

  #siftUp(index: number): void {
    let child = index;
    while (child > 0) {
      const parent = (child - 1) >> 1;
      if (!this.#larger(child, parent)) {
        return;
      }
      this.#swap(child, parent);
      child = parent;
    }
  }

  #siftDown(index: number): void {
    const size = this.#heap.length;
    let parent = index;
    for (;;) {
      const left = 2 * parent + 1;
      const right = left + 1;
      let largest = parent;
      if (left < size && this.#larger(left, largest)) {
        largest = left;
      }
      if (right < size && this.#larger(right, largest)) {
        largest = right;
      }
      if (largest === parent) {
        return;
      }
      this.#swap(parent, largest);
      parent = largest;
    }
  }
}

/** The index of one Data_Hall. */
interface HallIndex {
  readonly id: DataHallId;
  readonly connectionId: ConnectionId;
  /** The Row of every Rack of the Data_Hall. */
  readonly rackRows: Map<RackId, RowId>;
  /** The placement of every Equipment item, by the key of the entity that it represents. */
  readonly placements: Map<EntityKey, WirePlacement>;
  readonly entities: Map<EntityKey, IndexEntry<EntitySearchRecord>>;
  readonly components: Map<ComponentKey, IndexEntry<ComponentSearchRecord>>;
  /** The Components of the Data_Hall by the key of their entity, so a rename finds them. */
  readonly componentsOfEntity: Map<EntityKey, Set<ComponentKey>>;
}

function emptyHall(id: DataHallId, connectionId: ConnectionId): HallIndex {
  return {
    id,
    connectionId,
    rackRows: new Map(),
    placements: new Map(),
    entities: new Map(),
    components: new Map(),
    componentsOfEntity: new Map(),
  };
}

/** Indexes the Component's entry, in place of an earlier entry of the same key. */
function setComponent(hall: HallIndex, entry: IndexEntry<ComponentSearchRecord>): void {
  const { key, entityKey } = entry.record;
  const previous = hall.components.get(key);
  if (previous !== undefined && previous.record.entityKey !== entityKey) {
    unlinkComponent(hall, previous.record);
  }
  hall.components.set(key, entry);
  let keys = hall.componentsOfEntity.get(entityKey);
  if (keys === undefined) {
    keys = new Set();
    hall.componentsOfEntity.set(entityKey, keys);
  }
  keys.add(key);
}

/** Drops the Component's entry; does nothing for a key that the Data_Hall does not hold. */
function deleteComponent(hall: HallIndex, key: ComponentKey): void {
  const previous = hall.components.get(key);
  if (previous !== undefined) {
    hall.components.delete(key);
    unlinkComponent(hall, previous.record);
  }
}

function unlinkComponent(hall: HallIndex, record: ComponentSearchRecord): void {
  const keys = hall.componentsOfEntity.get(record.entityKey);
  keys?.delete(record.key);
  if (keys?.size === 0) {
    hall.componentsOfEntity.delete(record.entityKey);
  }
}

/**
 * Indexes the entity's entry and, where the entity's name differs from the one that its
 * Components' records carry, rewrites those records; the folded texts stay, since the entity's
 * name is not matched.
 */
function setEntity(hall: HallIndex, entry: IndexEntry<EntitySearchRecord>): void {
  const { key, name } = entry.record;
  const previous = hall.entities.get(key);
  hall.entities.set(key, entry);
  if (previous?.record.name === name) {
    return;
  }
  for (const componentKey of hall.componentsOfEntity.get(key) ?? []) {
    const component = hall.components.get(componentKey);
    if (component !== undefined && component.record.entityName !== name) {
      hall.components.set(componentKey, {
        ...component,
        record: { ...component.record, entityName: name },
      });
    }
  }
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The folded texts of a record: name, identifier, and every search-field value. */
function foldedTexts(name: string, providerId: string, searchFields: FieldValues): string[] {
  const texts = [foldForSearch(name), foldForSearch(providerId)];
  for (const value of Object.values(searchFields)) {
    for (const scalar of Array.isArray(value) ? value : [value]) {
      const text = foldForSearch(String(scalar));
      if (text.length > 0) {
        texts.push(text);
      }
    }
  }
  return texts;
}

/** The entry of a record, with its folded texts. */
function entryOf<R extends SearchRecord>(record: R): IndexEntry<R> {
  const folded = foldedTexts(record.name, record.providerId, record.searchFields);
  return {
    record,
    foldedName: folded[0] ?? "",
    foldedProviderId: folded[1] ?? "",
    folded,
  };
}

/** How a folded term matches an entry: not at all, by containment, or by an equal text. */
type Match = "none" | "contains" | "equals";

function matchOf(entry: IndexEntry<SearchRecord>, term: string): Match {
  let match: Match = "none";
  for (const text of entry.folded) {
    if (text === term) {
      return "equals";
    }
    if (match === "none" && text.includes(term)) {
      match = "contains";
    }
  }
  return match;
}

/** The Row, Rack, and Rack_Slots of an entity's Equipment in the Data_Hall, where it has any. */
function locationOf(
  hall: HallIndex,
  key: EntityKey,
): Pick<EntitySearchRecord, "row" | "rack" | "slots"> {
  const placement = hall.placements.get(key);
  const row = placement === undefined ? undefined : hall.rackRows.get(placement.rack);
  if (placement === undefined || row === undefined) {
    return {};
  }
  return {
    row,
    rack: placement.rack,
    slots: [placement.firstSlot, placement.firstSlot + placement.slotSpan - 1],
  };
}

/** The entry with the record's location as the Data_Hall now gives it; the folded texts stay. */
function relocated(
  hall: HallIndex,
  entry: IndexEntry<EntitySearchRecord>,
): IndexEntry<EntitySearchRecord> {
  const { row: _row, rack: _rack, slots: _slots, ...base } = entry.record;
  return { ...entry, record: { ...base, ...locationOf(hall, base.key) } };
}

/** The Search_Service of the Rackwalk_Backend (file header). */
export class SearchService {
  readonly #registry: ExtensionRegistry;
  /** The index of every Data_Hall, by identifier. */
  readonly #halls = new Map<DataHallId, HallIndex>();
  /** The Cloud_Connections whose state the index holds. */
  readonly #connections = new Set<ConnectionId>();
  /** The names of the search fields of each kind, as the declarations name them (Req 9.22). */
  readonly #searchFieldNames = new Map<KindName, readonly string[]>();

  constructor(registry: ExtensionRegistry) {
    this.#registry = registry;
  }

  /**
   * Indexes every Data_Hall of the WorldState anew, in place of what the index held for its
   * Cloud_Connection, for example at startup or after a gap in the emissions.
   */
  load(state: WorldState): void {
    const { connectionId } = state;
    this.removeConnection(connectionId);
    const halls = new Map<DataHallId, HallIndex>();
    for (const hall of state.layout.dataHalls) {
      const index = emptyHall(hall.id, connectionId);
      for (const row of hall.rows) {
        for (const { placements, ...rack } of row.racks) {
          index.rackRows.set(rack.id, row.id);
          for (const placement of placements) {
            index.placements.set(placement.entityKey, { ...placement, rack: rack.id });
          }
        }
      }
      halls.set(hall.id, index);
    }
    const hallOfEntity = new Map<EntityKey, HallIndex>();
    for (const entity of state.inventory.entities) {
      const index = halls.get(dataHallId(connectionId, entity.region));
      if (index !== undefined) {
        setEntity(index, this.#entityEntry(index, entity));
        hallOfEntity.set(entity.key, index);
      }
    }
    for (const component of state.inventory.components) {
      const index = hallOfEntity.get(component.entityKey);
      if (index !== undefined) {
        setComponent(index, this.#componentEntry(index, component));
      }
    }
    for (const [id, index] of halls) {
      this.#halls.set(id, index);
    }
    this.#connections.add(connectionId);
  }

  /**
   * Updates the index after one State_Sync step from the step's update (file header,
   * "Currency"). The first emission of a Cloud_Connection that the index does not hold indexes the
   * emission's whole state instead.
   *
   * @throws RangeError when the update and the state are of different Cloud_Connections.
   */
  apply(emission: { readonly update: StateSyncUpdate; readonly state: WorldState }): void {
    const { update, state } = emission;
    if (update.connectionId !== state.connectionId) {
      throw new RangeError(
        `The update of ${update.connectionId} does not belong to the state of ${state.connectionId}`,
      );
    }
    if (!this.#connections.has(state.connectionId)) {
      this.load(state);
      return;
    }
    const removedHalls: DataHallId[] = [];
    for (const part of update.parts) {
      if (part.kind === "hall") {
        this.#applyHallPart(state.connectionId, part);
      } else if (part.kind === "data-hall-list") {
        removedHalls.push(...part.removed);
      }
    }
    for (const id of removedHalls) {
      this.#halls.delete(id);
    }
  }

  /** Drops every record of the Cloud_Connection; does nothing for one that the index does not hold. */
  removeConnection(connectionId: ConnectionId): void {
    if (!this.#connections.delete(connectionId)) {
      return;
    }
    for (const [id, hall] of this.#halls) {
      if (hall.connectionId === connectionId) {
        this.#halls.delete(id);
      }
    }
  }

  /**
   * One page of the records whose name, identifier, or search-field value contains the term,
   * compared case-insensitively (file header, "Matching"): of the matches after the request's
   * cursor, the `SEARCH_PAGE_SIZE` first in the order of hall-view Requirement 2, criterion 10,
   * with the count of all matches and, where more matches follow the page, the cursor of its last
   * record (file header, "Order and paging"). Nothing for a term that is empty or white space only.
   */
  searchPage(request: SearchPageRequest): SearchResponse {
    const term = foldForSearch(request.term.trim());
    if (term.length === 0) {
      return { results: [], total: 0 };
    }
    const { currentDataHall, after } = request;
    const selection = new BoundedSelection(SEARCH_PAGE_SIZE);
    let total = 0;
    let remaining = 0;
    const consider = (entry: IndexEntry<SearchRecord>, inCurrentDataHall: boolean): void => {
      const match = matchOf(entry, term);
      if (match === "none") {
        return;
      }
      total += 1;
      const equalsTerm = match === "equals";
      const { foldedName, foldedProviderId, record } = entry;
      if (
        after !== undefined &&
        compareParts(
          equalsTerm,
          inCurrentDataHall,
          foldedName,
          foldedProviderId,
          record.key,
          after,
        ) <= 0
      ) {
        return;
      }
      remaining += 1;
      if (
        selection.admits(equalsTerm, inCurrentDataHall, foldedName, foldedProviderId, record.key)
      ) {
        selection.add({
          sortKey: {
            equalsTerm,
            inCurrentDataHall,
            name: foldedName,
            providerId: foldedProviderId,
            key: record.key,
          },
          record,
        });
      }
    };
    for (const hall of this.#halls.values()) {
      const inCurrentDataHall = hall.id === currentDataHall;
      for (const entry of hall.entities.values()) {
        consider(entry, inCurrentDataHall);
      }
      for (const entry of hall.components.values()) {
        consider(entry, inCurrentDataHall);
      }
    }
    const page = selection.sorted();
    const response: SearchResponse = { results: page.map(({ record }) => record), total };
    const last = page.at(-1);
    if (remaining > page.length && last !== undefined) {
      response.nextCursor = last.sortKey;
    }
    return response;
  }

  /** Every record of the index, in no particular order (Property 36 reads it). */
  records(): SearchRecord[] {
    return this.#sortedHalls().flatMap((hall) => [
      ...[...hall.entities.values()].map(({ record }) => record),
      ...[...hall.components.values()].map(({ record }) => record),
    ]);
  }

  // -------------------------------------------------------------------------------------------

  #sortedHalls(): HallIndex[] {
    return [...this.#halls.values()].sort((a, b) => compareCodeUnits(a.id, b.id));
  }

  /** Applies the changes of one `hall` part to the index of its Data_Hall. */
  #applyHallPart(connectionId: ConnectionId, part: HallPart): void {
    let hall = this.#halls.get(part.dataHall);
    if (hall === undefined) {
      hall = emptyHall(part.dataHall, connectionId);
      this.#halls.set(part.dataHall, hall);
    }
    // The entities whose location may have changed, and the Racks that changed.
    const moved = new Set<EntityKey>();
    const changedRacks = new Set<RackId>();
    for (const change of part.changes) {
      switch (change.change) {
        case "rack":
          hall.rackRows.set(change.rack.id, change.rack.row);
          changedRacks.add(change.rack.id);
          break;
        case "rack-removed":
          hall.rackRows.delete(change.id);
          changedRacks.add(change.id);
          break;
        case "entity":
          setEntity(hall, this.#entityEntry(hall, change.entity));
          break;
        case "entity-removed":
          hall.entities.delete(change.key);
          break;
        case "placement":
          hall.placements.set(change.placement.entityKey, change.placement);
          moved.add(change.placement.entityKey);
          break;
        case "placement-removed":
          hall.placements.delete(change.entityKey);
          moved.add(change.entityKey);
          break;
        case "component":
          setComponent(hall, this.#componentEntry(hall, change.component));
          break;
        case "component-removed":
          deleteComponent(hall, change.key);
          break;
        default:
          // Rows, Links, Health_States, the Cloud_Connection_Status, and the Capability_Set do
          // not reach a record: a Rack names its Row, and a placement names its Rack.
          break;
      }
    }
    if (changedRacks.size > 0) {
      for (const [entityKey, placement] of hall.placements) {
        if (changedRacks.has(placement.rack)) {
          moved.add(entityKey);
        }
      }
    }
    for (const key of moved) {
      const entry = hall.entities.get(key);
      if (entry !== undefined) {
        hall.entities.set(key, relocated(hall, entry));
      }
    }
  }

  #entityEntry(hall: HallIndex, entity: WireEntity): IndexEntry<EntitySearchRecord> {
    const searchFields = this.#searchFieldsOf(entity.kind, entity.fields);
    const record: EntitySearchRecord = {
      category: "entity",
      key: entity.key,
      kind: entity.kind,
      name: entity.name,
      providerId: entity.providerId,
      dataHall: hall.id,
      searchFields,
      ...locationOf(hall, entity.key),
    };
    return entryOf(record);
  }

  #componentEntry(hall: HallIndex, component: WireComponent): IndexEntry<ComponentSearchRecord> {
    const searchFields = this.#searchFieldsOf(component.kind, component.fields);
    const record: ComponentSearchRecord = {
      category: "component",
      key: component.key,
      kind: component.kind,
      name: component.name,
      providerId: component.providerId,
      dataHall: hall.id,
      searchFields,
      entityKey: component.entityKey,
      // The hall data places a Component in its entity's Data_Hall, so the entity is there once
      // the part is applied; an entity change later in the same part sets the name (`setEntity`).
      entityName: hall.entities.get(component.entityKey)?.record.name ?? "",
      panelFace: component.panelFace,
    };
    return entryOf(record);
  }

  /** The values of the kind's search fields that the item has, by field name (Req 9.22). */
  #searchFieldsOf(kind: KindName, fields: FieldValues): FieldValues {
    const entries: [string, FieldValue][] = [];
    for (const name of this.#searchFieldNamesOf(kind)) {
      const value = Object.hasOwn(fields, name) ? fields[name] : undefined;
      if (value !== undefined) {
        entries.push([name, value]);
      }
    }
    // `fromEntries` defines own properties, so no field name reaches the prototype.
    return Object.fromEntries(entries);
  }

  #searchFieldNamesOf(kind: KindName): readonly string[] {
    let names = this.#searchFieldNames.get(kind);
    if (names === undefined) {
      const resolved = this.#registry.kind(kind);
      names =
        resolved?.category === "entity" || resolved?.category === "component"
          ? resolved.decl.fields
              .filter((field) => field.searchField === true)
              .map(({ name }) => name)
          : [];
      this.#searchFieldNames.set(kind, names);
    }
    return names;
  }
}
