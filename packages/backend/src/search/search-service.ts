// The Search_Service (design.md, "HallDataService and Search_Service"; design choice 2; Req 8.15,
// 8.24, 9.22). It runs in the Rackwalk_Backend and indexes the displayed state of every Data_Hall
// of every Cloud_Connection, so a search spans Data_Halls that a Rackwalk_Client does not have open
// (decisions.md item 13). hall-view adds the result order, the first 100 results, the count of all
// matches, and the paging (hall-view Requirement 2, criteria 6, 10, and 11); this service answers a
// term with every matching record, in no particular order.
//
// The index. One record per entity and per Component of every Data_Hall (`SearchRecord` in the
// contract), as the hall data holds them: an entity lies in the Data_Hall of its Region, and a
// Component in the Data_Hall of its entity, as `diff` places them (`sync/diff.ts`). Each record
// carries the kind, the name, the identifier, the Data_Hall, and the values of the search fields
// that the Extension_Declaration names for the kind (Req 9.22), by field name, where the item has a
// value for the field. An entity record also carries the Row, the Rack, and the first and last
// Rack_Slot of the entity's Equipment; an entity without Equipment, such as a group entity, has
// none of the three (decisions.md item 38). A Component record carries its Panel_Face and the key
// of its entity, through which hall-view locates it. Links are not indexed.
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
// they name, so a step costs time in proportion to its changes rather than to the Inventory. A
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
//   on the term and no cap on the results; hall-view's route returns the first 100 in its order.
//
// Performance. A search is a linear scan of the folded texts of every record. At the scale target
// (22,000 Servers and 130,000 Components per Data_Hall, about 150,000 records with two to four
// texts each), one search of one such Data_Hall took 12 to 21 ms on the development machine
// (measured once with the built output and synthetic records), well inside the 1 second of
// hall-view Requirement 2, criterion 6, so no n-gram index is built. Indexing such a Data_Hall
// whole (`load`, also at a Cloud_Connection's first emission) took about 0.75 s, once; the
// incremental `apply` of a step costs time in proportion to the step's changes.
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
  SearchRecord,
  StateSyncUpdate,
  WireComponent,
  WireEntity,
  WirePlacement,
} from "@rackwalk/contract";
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
  /** The folded name, identifier, and search-field values of the record. */
  readonly folded: readonly string[];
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
}

function emptyHall(id: DataHallId, connectionId: ConnectionId): HallIndex {
  return {
    id,
    connectionId,
    rackRows: new Map(),
    placements: new Map(),
    entities: new Map(),
    components: new Map(),
  };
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

function matches(entry: IndexEntry<SearchRecord>, term: string): boolean {
  for (const text of entry.folded) {
    if (text.includes(term)) {
      return true;
    }
  }
  return false;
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
  return { record: { ...base, ...locationOf(hall, base.key) }, folded: entry.folded };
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
        index.entities.set(entity.key, this.#entityEntry(index, entity));
        hallOfEntity.set(entity.key, index);
      }
    }
    for (const component of state.inventory.components) {
      const index = hallOfEntity.get(component.entityKey);
      if (index !== undefined) {
        index.components.set(component.key, this.#componentEntry(index, component));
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
   * The records whose name, identifier, or search-field value contains the term, compared
   * case-insensitively (file header, "Matching"), in no particular order. Nothing for a term that
   * is empty or white space only.
   */
  search(term: string): SearchRecord[] {
    const folded = foldForSearch(term.trim());
    if (folded.length === 0) {
      return [];
    }
    const results: SearchRecord[] = [];
    for (const hall of this.#sortedHalls()) {
      for (const entry of hall.entities.values()) {
        if (matches(entry, folded)) {
          results.push(entry.record);
        }
      }
      for (const entry of hall.components.values()) {
        if (matches(entry, folded)) {
          results.push(entry.record);
        }
      }
    }
    return results;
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
          hall.entities.set(change.entity.key, this.#entityEntry(hall, change.entity));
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
          hall.components.set(change.component.key, this.#componentEntry(hall, change.component));
          break;
        case "component-removed":
          hall.components.delete(change.key);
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
    return { record, folded: foldedTexts(entity.name, entity.providerId, searchFields) };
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
      panelFace: component.panelFace,
    };
    return { record, folded: foldedTexts(component.name, component.providerId, searchFields) };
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
