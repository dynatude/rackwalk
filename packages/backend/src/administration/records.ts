// The checks of uploaded Layout_Definition and Topology_Definition files that need the registry,
// the keys, or the Inventory (administration design, "Layout_Parser and Layout_Printer" and
// "Topology_Parser and Topology_Printer"; Req 3.4 to 3.8, 3.23, 3.24, 5.7, 5.9). Pure functions,
// no I/O. The contract parsers check the files' own content first; the AdministrationService runs
// these on a parsed file and reports their errors in the same upload result.
//
// What a Layout_Definition gives (administration Introduction):
// - A listed Rack has the Rack_Kind that the file lists for it; where the file lists two Racks at
//   one position of a Row, the first counts, as in the Layout_Mapper, and criterion 24 rejects the
//   file. A Rack that the file does not list, but that an entry names, has the one Rack_Kind of the
//   enabled declarations that lists the Equipment_Kinds of all entries in the Rack, and no
//   Rack_Kind where no Rack_Kind or more than one does (decisions.md item 23).
// - The numbers of Rack_Slots and the Racks_Per_Row are the values that the file sets, else the
//   values in effect without a Layout_Definition (decisions.md item 24). They come from
//   `withLayoutDefinitionOptions`, called without Equipment_Kinds: its rule that sets aside a value
//   below the height of every Rack_Kind of an Equipment_Kind is the Layout_Mapper's answer to the
//   case that criterion 23 rejects here, so the check reads the values before that rule.
//
// Choices where the criteria are silent:
// - An entry whose Equipment_Kind no enabled declaration declares has no height, so it takes part
//   in criteria 5 and 6 only; the Layout_Parser already rejects its kind (criterion 22).
// - Criterion 8 counts and checks every Rack that the file places in a Row: each listed Rack and
//   each Rack that an entry names.
// - An error that concerns several entries carries the field path of the later one and names the
//   earlier one in its reason.
//
// The file also holds the records collector (administration design choice 15, "AdministratorRecords";
// Req 1.11, 1.13, 1.14, 1.15, 1.18, 3.15, 3.16, 3.25, 5.13): `collectRecords` gathers, per
// Cloud_Connection, the problems that the running components already hold, wrapped in the
// `AdministratorRecord` union, and re-derives none.
import {
  type ActivityReadFailed,
  type AdminRecord,
  type AdminRecordsResponse,
  COMPUTE_KINDS,
  type Component,
  type ComponentKey,
  type ConnectionId,
  type ConsoleLinkRefused,
  type Entity,
  type EntityKey,
  type ExpectTrue,
  isDerivedProviderId,
  type KindName,
  type LayoutDefinition,
  type LayoutDefinitionEntry,
  type LayoutEntrySkipped,
  type LayoutFileError,
  type LayoutIdentifierUnmatched,
  type LayoutOptions,
  type LayoutRePlaced,
  type Link,
  type LinkKey,
  type ProductionAdapterType,
  type ProviderId,
  type RecordedProblem,
  type TopologyDefinitionFile,
  type TopologyFileError,
  type UnmatchedHealthSignals,
} from "@rackwalk/contract";
import { componentKey, entityKey, linkKey } from "../core/keys.js";
import type { ExtensionRegistry, ResolvedRackKind } from "../extensions/registry.js";
import { slotCountIn, withLayoutDefinitionOptions } from "../layout/options.js";
import type { StoredLayoutProblem } from "../storage/storage.js";
import type { StateSyncProblem } from "../sync/state-sync.js";

type Path = (string | number)[];

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** A field path as text, as the contract parsers write it: `entries[3].firstSlot`. */
function pathText(path: Path): string {
  let text = "";
  for (const part of path) {
    if (typeof part === "number") {
      text += `[${part}]`;
    } else if (IDENTIFIER.test(part)) {
      text += text === "" ? part : `.${part}`;
    } else {
      text += `[${JSON.stringify(part)}]`;
    }
  }
  return text;
}

function quoted(name: string): string {
  return JSON.stringify(name);
}

function slotRangeText(first: number, last: number): string {
  return first === last ? `Rack_Slot ${first}` : `Rack_Slots ${first} to ${last}`;
}

// ---------------------------------------------------------------------------------------------
// Layout_Definition files
// ---------------------------------------------------------------------------------------------

/** What `checkLayoutFile` reads of the registry: the enabled declarations' kinds. */
export type LayoutCheckRegistry = Pick<ExtensionRegistry, "declarations">;

function rackText(rowPosition: number, rackPosition: number): string {
  return `the Rack at position ${rackPosition} of Row ${rowPosition}`;
}

function rackId(rowPosition: number, rackPosition: number): string {
  return `${rowPosition}/${rackPosition}`;
}

/** A Rack that the file places: a listed Rack, or a Rack that an entry names. */
interface PlacedRack {
  readonly rowPosition: number;
  readonly position: number;
  /** The index in `racks` of the first listing, or undefined for a Rack that the file does not list. */
  listedAt: number | undefined;
  /** The indexes in `entries` of the entries that name the Rack, in file order. */
  readonly entries: number[];
}

/** An entry with the Rack_Slot range that its Equipment_Kind's height gives it. */
interface RangedEntry {
  readonly index: number;
  readonly entry: LayoutDefinitionEntry;
  readonly last: number;
}

/**
 * The errors of criteria 4 to 8, 23, and 24 of Requirement 3 that a parsed Layout_Definition has.
 *
 * @param definition A Layout_Definition that the Layout_Parser accepted.
 * @param registry The registry of the enabled Extensions.
 * @param options The layout options in effect without a Layout_Definition (`resolveLayoutOptions`
 *   with no Layout_Definition), over which the file's own values apply.
 */
export function checkLayoutFile(
  definition: LayoutDefinition,
  registry: LayoutCheckRegistry,
  options: LayoutOptions,
): LayoutFileError[] {
  const { declarations } = registry;
  const rackKinds = declarations.flatMap((declaration) => declaration.rackKinds);
  const equipmentKinds = declarations.flatMap((declaration) => declaration.equipmentKinds);
  const rackKindByName = new Map(rackKinds.map((kind) => [kind.name, kind]));
  const heightOf = new Map(equipmentKinds.map((kind) => [kind.name, kind.decl.height]));

  // The values that the file gives: its own values over those in effect without it.
  const given = withLayoutDefinitionOptions(
    options,
    definition,
    declarations.map((declaration) => ({
      rackKinds: declaration.rackKinds,
      equipmentKinds: [],
    })),
  );
  const slotsOf = (kind: ResolvedRackKind): number =>
    slotCountIn(given, kind.name) ?? kind.slotCount;

  const errors: LayoutFileError[] = [];

  // Criterion 24: two Rows, or two Racks of one Row, at one position.
  const rowAt = new Map<number, number>();
  definition.rows.forEach((row, index) => {
    const first = rowAt.get(row.position);
    if (first === undefined) {
      rowAt.set(row.position, index);
      return;
    }
    errors.push({
      reason: `The Rows rows[${first}] and rows[${index}] are both at position ${row.position} in the Data_Hall`,
      path: ["rows", index, "position"],
    });
  });
  const racks = new Map<string, PlacedRack>();
  const placedRack = (rowPosition: number, position: number): PlacedRack => {
    const id = rackId(rowPosition, position);
    let rack = racks.get(id);
    if (rack === undefined) {
      rack = { rowPosition, position, listedAt: undefined, entries: [] };
      racks.set(id, rack);
    }
    return rack;
  };
  definition.racks.forEach((listed, index) => {
    const rack = placedRack(listed.rowPosition, listed.position);
    if (rack.listedAt === undefined) {
      rack.listedAt = index;
      return;
    }
    errors.push({
      reason: `The Racks racks[${rack.listedAt}] and racks[${index}] are both at position ${listed.position} of Row ${listed.rowPosition}`,
      path: ["racks", index, "position"],
    });
  });
  definition.entries.forEach((entry, index) => {
    placedRack(entry.rowPosition, entry.rackPosition).entries.push(index);
  });

  // Criterion 8: more Racks in a Row than Racks_Per_Row, or a Rack at a position beyond it.
  const { racksPerRow } = given;
  const racksOfRow = new Map<number, PlacedRack[]>();
  for (const rack of racks.values()) {
    const list = racksOfRow.get(rack.rowPosition) ?? [];
    list.push(rack);
    racksOfRow.set(rack.rowPosition, list);
  }
  for (const [rowPosition, list] of racksOfRow) {
    const rowIndex = rowAt.get(rowPosition);
    if (list.length > racksPerRow) {
      errors.push({
        reason: `Row ${rowPosition} holds ${list.length} Racks, more than the Racks_Per_Row of ${racksPerRow} that the Layout_Definition gives`,
        ...(rowIndex === undefined ? {} : { path: ["rows", rowIndex] }),
      });
    }
    for (const rack of list) {
      if (rack.position <= racksPerRow) {
        continue;
      }
      const path: Path =
        rack.listedAt !== undefined
          ? ["racks", rack.listedAt, "position"]
          : ["entries", rack.entries[0] ?? 0, "rackPosition"];
      errors.push({
        reason: `Row ${rowPosition} has a Rack at position ${rack.position}, beyond the Racks_Per_Row of ${racksPerRow} that the Layout_Definition gives`,
        path,
      });
    }
  }

  // Criterion 5: several entries for one entity.
  const entriesOfEntity = new Map<ProviderId, number[]>();
  definition.entries.forEach((entry, index) => {
    const list = entriesOfEntity.get(entry.providerId) ?? [];
    list.push(index);
    entriesOfEntity.set(entry.providerId, list);
  });
  for (const [providerId, indexes] of entriesOfEntity) {
    if (indexes.length < 2) {
      continue;
    }
    const places = indexes.map((index) => {
      const entry = definition.entries[index] as LayoutDefinitionEntry;
      const height = heightOf.get(entry.equipmentKind) ?? 1;
      return `${slotRangeText(entry.firstSlot, entry.firstSlot + height - 1)} of ${rackText(entry.rowPosition, entry.rackPosition)} (entries[${index}])`;
    });
    errors.push({
      reason: `The entity ${quoted(providerId)} has ${indexes.length} entries: ${places.join("; ")}`,
      path: ["entries", indexes[1] as number, "providerId"],
    });
  }

  // Criteria 6, 7, and 4, Rack by Rack.
  for (const rack of racks.values()) {
    if (rack.entries.length === 0) {
      continue;
    }
    const where = rackText(rack.rowPosition, rack.position);
    const entries = rack.entries.map(
      (index) => [index, definition.entries[index] as LayoutDefinitionEntry] as const,
    );
    const listedKind =
      rack.listedAt === undefined ? undefined : definition.racks[rack.listedAt]?.rackKind;
    let kind: ResolvedRackKind | undefined;
    if (listedKind !== undefined) {
      kind = rackKindByName.get(listedKind);
      // A Rack_Kind that no enabled declaration declares is the Layout_Parser's error (criterion 22).
      if (kind === undefined) {
        continue;
      }
    } else {
      const holders = rackKinds.filter((candidate) =>
        entries.every(([, entry]) => candidate.decl.equipmentKinds.includes(entry.equipmentKind)),
      );
      kind = holders.length === 1 ? holders[0] : undefined;
    }

    const ranged: RangedEntry[] = [];
    for (const [index, entry] of entries) {
      if (kind === undefined) {
        errors.push({
          reason: `The entry entries[${index}] places Equipment of the Equipment_Kind ${quoted(entry.equipmentKind)} in ${where}, to which the Layout_Definition gives no Rack_Kind`,
          path: ["entries", index, "rackPosition"],
        });
        continue;
      }
      if (!kind.decl.equipmentKinds.includes(entry.equipmentKind)) {
        errors.push({
          reason: `The entry entries[${index}] places Equipment of the Equipment_Kind ${quoted(entry.equipmentKind)} in ${where}, whose Rack_Kind ${quoted(kind.name)} does not list that Equipment_Kind`,
          path: ["entries", index, "equipmentKind"],
        });
      }
      const height = heightOf.get(entry.equipmentKind);
      if (height === undefined) {
        continue;
      }
      const last = entry.firstSlot + height - 1;
      const slotCount = slotsOf(kind);
      if (last > slotCount) {
        errors.push({
          reason: `The entry entries[${index}] places the entity ${quoted(entry.providerId)} in ${slotRangeText(entry.firstSlot, last)} of ${where}, beyond the ${slotCount} Rack_Slots that the Layout_Definition gives its Rack_Kind ${quoted(kind.name)}`,
          path: ["entries", index, "firstSlot"],
        });
      }
      ranged.push({ index, entry, last });
    }

    // Criterion 4, by a sweep over the ranges in order of their first Rack_Slot.
    ranged.sort((a, b) => a.entry.firstSlot - b.entry.firstSlot || a.index - b.index);
    ranged.forEach((current, at) => {
      for (let next = at + 1; next < ranged.length; next += 1) {
        const other = ranged[next] as RangedEntry;
        if (other.entry.firstSlot > current.last) {
          break;
        }
        const [earlier, later] = current.index < other.index ? [current, other] : [other, current];
        const shared = slotRangeText(other.entry.firstSlot, Math.min(current.last, other.last));
        errors.push({
          reason: `The entries entries[${earlier.index}] and entries[${later.index}] share ${shared} of ${where}: the entities ${quoted(earlier.entry.providerId)} and ${quoted(later.entry.providerId)}`,
          path: ["entries", later.index, "firstSlot"],
        });
      }
    });
  }

  // Criterion 23: an Equipment_Kind taller than every Rack_Kind that lists it.
  for (const equipment of equipmentKinds) {
    const { height } = equipment.decl;
    const holders = rackKinds.filter((kind) => kind.decl.equipmentKinds.includes(equipment.name));
    if (holders.length === 0 || holders.some((kind) => slotsOf(kind) >= height)) {
      continue;
    }
    const numbers = holders.map((kind) => `${slotsOf(kind)} for ${quoted(kind.name)}`);
    const path = holders.map((kind) => optionPath(definition, kind.name)).find(Boolean);
    errors.push({
      reason: `The Equipment_Kind ${quoted(equipment.name)} has the height ${height}, more than the numbers of Rack_Slots that the Layout_Definition gives each Rack_Kind that lists it: ${numbers.join(", ")}`,
      ...(path === undefined ? {} : { path }),
    });
  }

  return errors;
}

/** The path of the file's own value of a Rack_Kind's number of Rack_Slots, where it sets one. */
function optionPath(definition: LayoutDefinition, rackKind: KindName): Path | undefined {
  const set = definition.options;
  if (set === undefined) {
    return undefined;
  }
  if (rackKind === COMPUTE_KINDS.hostRack && set.hostSlotsPerRack !== undefined) {
    return ["options", "hostSlotsPerRack"];
  }
  if (rackKind === COMPUTE_KINDS.vmRack && set.vmSlotsPerRack !== undefined) {
    return ["options", "vmSlotsPerRack"];
  }
  return set.rackKindSlots !== undefined && Object.hasOwn(set.rackKindSlots, rackKind)
    ? ["options", "rackKindSlots", rackKind]
    : undefined;
}

// ---------------------------------------------------------------------------------------------
// Topology_Definition files
// ---------------------------------------------------------------------------------------------

/**
 * The errors of Requirement 5, criterion 7: two entity, Component, or Link entries that the
 * Inventory_Service would identify by the same key. Entities, Components, and Links share one key
 * space (hall-model Req 2.7), so an entity and a Component with one identifier collide.
 */
export function checkTopologyKeys(file: TopologyDefinitionFile): TopologyFileError[] {
  const errors: TopologyFileError[] = [];
  const firstPath = new Map<string, Path>();
  const offer = (key: EntityKey | ComponentKey | LinkKey, path: Path): void => {
    const first = firstPath.get(key);
    if (first === undefined) {
      firstPath.set(key, path);
      return;
    }
    errors.push({
      reason: `The entries ${pathText(first)} and ${pathText(path)} have the same key ${quoted(key)}`,
      path: [...path, "id"],
    });
  };
  file.entities.forEach((entry, index) => {
    offer(entityKey(file.connectionId, entry.id), ["entities", index]);
  });
  file.components.forEach((entry, index) => {
    offer(componentKey(file.connectionId, entry.id), ["components", index]);
  });
  file.links.forEach((entry, index) => {
    offer(linkKey(file.connectionId, entry.id), ["links", index]);
  });
  return errors;
}

/**
 * What `checkTopologyReferences` reads of the reported Inventory; an `Inventory` is one. Only the
 * items of the Data_Hall that the file names count: the entities of its Region, their Components,
 * and the Links between those Components.
 */
export interface ReportedHallItems {
  readonly entities: readonly Pick<Entity, "key" | "region">[];
  readonly components: readonly Pick<Component, "key" | "entityKey">[];
  readonly links: readonly Pick<Link, "key" | "endpoints">[];
}

/**
 * The errors of Requirement 5, criterion 9: each Component entity, Link Component, membership
 * member, or Group_Entity that neither the file nor the reported Inventory of the named Data_Hall
 * holds, naming the entry and the missing identifier.
 *
 * @param reportedInventory The reported Inventory of the file's Cloud_Connection, without the items
 *   that Topology_Definitions add.
 */
export function checkTopologyReferences(
  file: TopologyDefinitionFile,
  reportedInventory: ReportedHallItems,
): TopologyFileError[] {
  const { connectionId } = file;
  const entities = new Set<string>();
  for (const entity of reportedInventory.entities) {
    if (entity.region === file.regionName) {
      entities.add(entity.key);
    }
  }
  const components = new Set<string>();
  for (const component of reportedInventory.components) {
    if (entities.has(component.entityKey)) {
      components.add(component.key);
    }
  }
  const links = new Set<string>();
  for (const link of reportedInventory.links) {
    if (link.endpoints.every((endpoint) => components.has(endpoint))) {
      links.add(link.key);
    }
  }
  for (const entry of file.entities) {
    entities.add(entityKey(connectionId, entry.id));
  }
  for (const entry of file.components) {
    components.add(componentKey(connectionId, entry.id));
  }
  for (const entry of file.links) {
    links.add(linkKey(connectionId, entry.id));
  }

  const errors: TopologyFileError[] = [];
  const missing = (path: Path, entryText: string, what: string, id: ProviderId): void => {
    errors.push({
      reason: `The entry ${pathText(path.slice(0, 2))}, ${entryText}, names as ${what} ${quoted(id)}, which neither the Topology_Definition nor the reported Inventory of the Data_Hall holds`,
      path,
    });
  };
  file.components.forEach((entry, index) => {
    if (!entities.has(entityKey(connectionId, entry.entityId))) {
      missing(
        ["components", index, "entityId"],
        `the ${entry.kind} ${quoted(entry.id)}`,
        "its entity",
        entry.entityId,
      );
    }
  });
  file.links.forEach((entry, index) => {
    entry.componentIds.forEach((id, end) => {
      if (!components.has(componentKey(connectionId, id))) {
        missing(
          ["links", index, "componentIds", end],
          `the ${entry.kind} ${quoted(entry.id)}`,
          "one of its two Components",
          id,
        );
      }
    });
  });
  file.memberships.forEach((entry, index) => {
    const text = `a membership of the Association_Kind ${entry.associationKind}`;
    const member = entityKey(connectionId, entry.memberId);
    if (!entities.has(member) && !components.has(member) && !links.has(member)) {
      missing(["memberships", index, "memberId"], text, "its member", entry.memberId);
    }
    if (!entities.has(entityKey(connectionId, entry.groupEntityId))) {
      missing(
        ["memberships", index, "groupEntityId"],
        text,
        "its Group_Entity",
        entry.groupEntityId,
      );
    }
  });
  return errors;
}

/**
 * The errors of network-topology design choice 23 (Requirement 9, criteria 7 to 9): one for each
 * entry identifier, Component entity identifier, Link Component identifier, membership member, and
 * membership Group_Entity that `isDerivedProviderId` accepts, at that value's path. A Cloud_Adapter
 * derives such items, so a Topology_Definition cannot claim or add to them. Names no kind and
 * reads no Inventory.
 */
export function checkDerivedReferences(file: TopologyDefinitionFile): TopologyFileError[] {
  const errors: TopologyFileError[] = [];
  const check = (path: Path, entryText: string, what: string, id: ProviderId): void => {
    if (!isDerivedProviderId(id)) return;
    errors.push({
      reason: `The entry ${pathText(path.slice(0, 2))}, ${entryText}, names as ${what} ${quoted(id)}, which is the identifier of an item that a Cloud_Adapter derives, so a Topology_Definition cannot add to it`,
      path,
    });
  };
  file.entities.forEach((entry, index) => {
    check(
      ["entities", index, "id"],
      `the ${entry.kind} ${quoted(entry.id)}`,
      "its identifier",
      entry.id,
    );
  });
  file.components.forEach((entry, index) => {
    const text = `the ${entry.kind} ${quoted(entry.id)}`;
    check(["components", index, "id"], text, "its identifier", entry.id);
    check(["components", index, "entityId"], text, "its entity", entry.entityId);
  });
  file.links.forEach((entry, index) => {
    const text = `the ${entry.kind} ${quoted(entry.id)}`;
    check(["links", index, "id"], text, "its identifier", entry.id);
    entry.componentIds.forEach((id, end) => {
      check(["links", index, "componentIds", end], text, "one of its two Components", id);
    });
  });
  file.memberships.forEach((entry, index) => {
    const text = `a membership of the Association_Kind ${entry.associationKind}`;
    check(["memberships", index, "memberId"], text, "its member", entry.memberId);
    check(["memberships", index, "groupEntityId"], text, "its Group_Entity", entry.groupEntityId);
  });
  return errors;
}

// ---------------------------------------------------------------------------------------------
// Records shown to Administrators
// ---------------------------------------------------------------------------------------------

/**
 * One record shown to Administrators, by the component that holds it (design choice 15). The
 * contract's `AdminRecord` is its wire shape; the compile-time check below keeps the two in step.
 */
export type AdministratorRecord =
  | { source: "inventory"; problem: RecordedProblem }
  | { source: "health"; problem: UnmatchedHealthSignals }
  | { source: "layout"; problem: LayoutEntrySkipped | LayoutIdentifierUnmatched }
  | { source: "stored-layout"; problem: StoredLayoutProblem }
  | { source: "state-sync"; problem: StateSyncProblem }
  | { source: "console-link"; problem: ConsoleLinkRefused }
  | { source: "re-placed"; problem: LayoutRePlaced }
  | { source: "activity"; problem: ActivityReadFailed };

/** The records of every Cloud_Connection, as `GET /api/admin/records` sends them. */
export interface AdministratorRecords {
  byConnection: {
    connectionId: ConnectionId;
    connectionName: string;
    records: AdministratorRecord[];
  }[];
}

/** What the collector reads of a WorldState: the problems that only the WorldState holds. */
export interface RecordsWorldState {
  readonly health: { readonly unmatched: readonly UnmatchedHealthSignals[] };
  readonly problems: {
    readonly layout: readonly (LayoutEntrySkipped | LayoutIdentifierUnmatched)[];
    /**
     * The one-time re-placements of the Data_Halls (hall-polish Req 24.5); none where absent. A
     * re-placement on a Rack_Slot count change names each Rack with its old and new counts in
     * `slotCountChanges` and in the problem text (Req 40.3).
     */
    readonly rePlaced?: readonly LayoutRePlaced[];
  };
}

/** The running components that hold the records; `collectRecords` reads them and changes none. */
export interface RecordSources {
  /** The configured and saved Cloud_Connections, in the order in which the records list them. */
  readonly connections: readonly { readonly id: ConnectionId; readonly name: string }[];
  /**
   * The Inventory_Service, with the `topology-entry-superseded` records in its problems and, where
   * it has them, the failed activity reads (hall-polish Req 26.13).
   */
  readonly inventory: {
    recordedProblems(connectionId: ConnectionId): readonly RecordedProblem[];
    activityProblems?(connectionId: ConnectionId): readonly ActivityReadFailed[];
  };
  /** The State_Sync: the WorldState of each Cloud_Connection and the State_Sync's own problems. */
  readonly stateSync: {
    state(connectionId: ConnectionId): RecordsWorldState | undefined;
    recordedProblems(connectionId: ConnectionId): readonly StateSyncProblem[];
  };
  /** The stored rows that were not used as a Previous_Layout at startup, of every Cloud_Connection. */
  readonly storedLayoutProblems: readonly StoredLayoutProblem[];
  /**
   * The addresses that Provider_Supports built outside the Console_Link rules (hall-polish
   * Req 19.6), as the Console_Link route recorded them; none where absent.
   */
  readonly consoleLinks?: {
    recordedProblems(connectionId: ConnectionId): readonly ConsoleLinkRefused[];
  };
}

/**
 * The records shown to Administrators, per Cloud_Connection (design choice 15). Each group holds,
 * in this order, the Inventory_Service's `recordedProblems` (the Unavailable errors, the
 * `incomplete-data` records, the skipped items, memberships, and pair relationships, and the
 * `topology-entry-superseded` records), its failed activity reads (hall-polish Req 26.13), the
 * WorldState's `health.unmatched`, `problems.layout`, and
 * `problems.rePlaced` (the one-time re-placements of hall-polish Req 24.5),
 * the stored-Layout problems, the State_Sync's `recordedProblems`, and the Console_Link records
 * (hall-polish Req 19.6), each in the order its owner gives. The WorldState's copies of the Inventory_Service's problems are not read again, so no
 * problem appears twice. `AuditLogProblem`s are left out (design choice 15).
 *
 * Every listed Cloud_Connection has a group, empty where nothing is recorded. A stored-Layout
 * problem of a Cloud_Connection that is no longer listed, such as a row left by a removed
 * Cloud_Connection, gets a group of its own after the listed ones, named by the identifier, so
 * that no recorded problem is dropped.
 */
export function collectRecords(sources: RecordSources): AdministratorRecords {
  const storedByConnection = new Map<ConnectionId, StoredLayoutProblem[]>();
  for (const problem of sources.storedLayoutProblems) {
    const list = storedByConnection.get(problem.connectionId) ?? [];
    list.push(problem);
    storedByConnection.set(problem.connectionId, list);
  }

  const byConnection: AdministratorRecords["byConnection"] = [];
  const listed = new Set<ConnectionId>();
  for (const connection of sources.connections) {
    if (listed.has(connection.id)) {
      continue;
    }
    listed.add(connection.id);
    const records: AdministratorRecord[] = [];
    for (const problem of sources.inventory.recordedProblems(connection.id)) {
      records.push({ source: "inventory", problem });
    }
    for (const problem of sources.inventory.activityProblems?.(connection.id) ?? []) {
      records.push({ source: "activity", problem });
    }
    const state = sources.stateSync.state(connection.id);
    if (state !== undefined) {
      for (const problem of state.health.unmatched) {
        records.push({ source: "health", problem });
      }
      for (const problem of state.problems.layout) {
        records.push({ source: "layout", problem });
      }
      for (const problem of state.problems.rePlaced ?? []) {
        records.push({ source: "re-placed", problem });
      }
    }
    for (const problem of storedByConnection.get(connection.id) ?? []) {
      records.push({ source: "stored-layout", problem });
    }
    for (const problem of sources.stateSync.recordedProblems(connection.id)) {
      records.push({ source: "state-sync", problem });
    }
    for (const problem of sources.consoleLinks?.recordedProblems(connection.id) ?? []) {
      records.push({ source: "console-link", problem });
    }
    byConnection.push({ connectionId: connection.id, connectionName: connection.name, records });
  }
  for (const [connectionId, problems] of storedByConnection) {
    if (listed.has(connectionId)) {
      continue;
    }
    byConnection.push({
      connectionId,
      connectionName: connectionId,
      records: problems.map((problem) => ({ source: "stored-layout", problem })),
    });
  }
  return { byConnection };
}

// ---------------------------------------------------------------------------------------------
// Console_Links built outside the rules (hall-polish Req 19.6)
// ---------------------------------------------------------------------------------------------

/** What the Console_Link route reports of one address that `allowedConsoleLink` refused. */
export interface RefusedConsoleLink {
  readonly connectionId: ConnectionId;
  readonly itemKey: EntityKey | ComponentKey;
  readonly itemKind: KindName;
  readonly adapterType: ProductionAdapterType;
  readonly region: string;
  /** The address as the builder returned it; only its scheme and host are kept. */
  readonly address: string;
  /** Epoch milliseconds. */
  readonly at: number;
}

/** The scheme and host of an address, where it parses as a URL; nothing else of it. */
function schemeAndHost(address: string): { scheme?: string; host?: string } {
  let parsed: URL;
  try {
    parsed = new URL(address);
  } catch {
    return {};
  }
  return {
    scheme: parsed.protocol,
    ...(parsed.hostname !== "" ? { host: parsed.hostname } : {}),
  };
}

/**
 * The records of the addresses that Provider_Supports built outside the Console_Link rules: one
 * per kind of each Cloud_Connection, for the most recent address, with their count, so that a
 * builder that keeps building such addresses adds no record per request. A record keeps the
 * scheme and host of the address and never the address itself, which can carry a user name, a
 * password, or a query (`ConsoleLinkRefused`).
 */
export class ConsoleLinkRecords {
  readonly #byConnection = new Map<ConnectionId, Map<KindName, ConsoleLinkRefused>>();

  /** Records one address that `allowedConsoleLink` refused. */
  record(refused: RefusedConsoleLink): void {
    let byKind = this.#byConnection.get(refused.connectionId);
    if (byKind === undefined) {
      byKind = new Map();
      this.#byConnection.set(refused.connectionId, byKind);
    }
    const count = (byKind.get(refused.itemKind)?.count ?? 0) + 1;
    const { scheme, host } = schemeAndHost(refused.address);
    byKind.set(refused.itemKind, {
      kind: "console-link-refused",
      connectionId: refused.connectionId,
      problem:
        `The ${refused.adapterType} Provider_Support of the kind ${quoted(refused.itemKind)} ` +
        `built a Console_Link${host !== undefined ? ` for the host ${quoted(host)}` : ""} ` +
        "outside the rules for Console_Links, so no Console_Link was returned",
      itemKey: refused.itemKey,
      itemKind: refused.itemKind,
      adapterType: refused.adapterType,
      region: refused.region,
      ...(scheme !== undefined ? { scheme } : {}),
      ...(host !== undefined ? { host } : {}),
      count,
      at: refused.at,
    });
  }

  /** The records of one Cloud_Connection, in the order in which their kinds were first recorded. */
  recordedProblems(connectionId: ConnectionId): readonly ConsoleLinkRefused[] {
    return [...(this.#byConnection.get(connectionId)?.values() ?? [])];
  }

  /** Drops the records of a Cloud_Connection that was removed. */
  removeConnection(connectionId: ConnectionId): void {
    this.#byConnection.delete(connectionId);
  }
}

// The backend records are the wire records of the contract.
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type RecordIsWireRecord = ExpectTrue<AdministratorRecord extends AdminRecord ? true : false>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type RecordsAreWireResponse = ExpectTrue<
  AdministratorRecords extends AdminRecordsResponse ? true : false
>;
