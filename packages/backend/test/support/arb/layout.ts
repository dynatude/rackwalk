// fast-check arbitraries for the inputs of the Layout_Mapper (tasks.md, task 6.4; design.md,
// "Layout_Mapper", design choices 5, 6, and 10, and Testing Strategy; Req 3.12, 3.15, 3.22, 3.23,
// 3.31).
//
// - `arbLayoutOptions(registry)` gives the layout options of one mapping: Host_Slots_Per_Rack,
//   VM_Slots_Per_Rack, Racks_Per_Row, and the number of Rack_Slots of every other Rack_Kind of the
//   registry, each in its allowed range and weighted toward small values, so that Racks and Rows
//   overflow often. No number of Rack_Slots lies below the height of an Equipment_Kind that the
//   Rack_Kind holds (`minimumSlotCount`), so every Equipment item fits a Rack of its kind, as the
//   startup check of Req 9.8 ensures for the values of the Backend_Configuration.
// - `arbPreviousLayout(mapper)` builds the Previous_Layout from earlier mappings with the mapper it
//   receives; the Layout properties pass the real `mapLayout`. It draws one Inventory and derives
//   from it a sequence of states, each an Inventory, layout options, and a `hostsAbsent` flag. It
//   maps the earlier states in order, each with the Layout of the mapping before as its
//   Previous_Layout and the first with an empty one, and returns the last state as the input of the
//   current mapping. From one state to the next, entities with Equipment are removed and added
//   again, all Hosts disappear at times, entities move to another Availability_Zone (to another one
//   of the Region, to `"none"` for Extension entities, or to a new one), Availability_Zones without
//   entities stop being reported, and the numbers of Rack_Slots and Racks_Per_Row shrink or grow, so
//   that earlier placements lie outside the allowed Rows or past the in-effect ranges (Req 3.14,
//   3.23).
// - `arbHandBuiltPreviousLayout()` gives the same cases with a Previous_Layout built directly for
//   the state before the current one (`arbHandBuiltLayout`), so it needs no mapper.
// - `arbHandBuiltLayout` builds a Layout that is valid for one Inventory and one set of options:
//   Rows of the Data_Hall's Availability_Zones and Rows of none, with unique, increasing positions
//   that may have gaps, as Rows and Racks keep their positions when others are removed
//   (`decisions.md` item 24); Racks at positions from 1 to Racks_Per_Row with the in-effect number of
//   Rack_Slots; and a part of the entities placed in allowed Rows, in Racks of a Rack_Kind that
//   lists their Equipment_Kind, in free consecutive Rack_Slots. Identifiers come from `rowId` and
//   `rackId`. Some Data_Halls are left out, as a Data_Hall without a stored Layout (Req 3.20).
// - `arbLayoutDefinition` gives a Layout_Definition of one Data_Hall of an Inventory with labeled
//   entries: valid entries and entries that the Layout_Mapper skips, of each of the kinds of
//   Req 3.16, 3.17, and 3.31 (`LAYOUT_ENTRY_FAULT_LABELS`). Each entry fails for its own reason
//   only: the entity of an invalid entry exists unless it is `missing-entity`, its Row is allowed
//   unless it is `out-of-zone`, and so on, and no two entries share a Rack_Slot unless both are
//   `overlapping`, the two entries of one overlapping pair, which share a Rack_Slot with each other
//   and with no other entry. Each entity has at most one entry. The Layout_Definition sets option
//   values at times, some of them outside their allowed range, which count as not set (options.ts).
//   After it come, at times, Layout_Definitions that the mapping ignores: one of another
//   Cloud_Connection, and one more of the same Data_Hall with another Racks_Per_Row, which the
//   first shadows (task 20.4; Req 3.22, 8.2).
// - `arbLayoutInput` puts these together into the whole input of `mapLayout`.
//
// The `hostsAbsent` flag of each state is set only while the state's Inventory holds no Host, as
// the full-refresh reducer sets it (design.md, "State_Sync"; Req 3.35). It is also clear in some
// states without a Host, as after a Change_Event that removes the last Host.
//
// The choices of each case are read from a generated list of numbers (`Tape` of inventory.ts), so
// fast-check shrinks a failing case toward fewer changes: an empty tape keeps every entity in every
// state, changes no Availability_Zone and no option, and gives an empty Layout_Definition. The
// sizes are small by default and `size` raises them.
import {
  type AvailabilityZone,
  COMPUTE_KINDS,
  CORE_SETTING_RANGES,
  type ConnectionId,
  type DataHall,
  type DataHallId,
  type Entity,
  type EntityKey,
  type EquipmentPlacement,
  type Inventory,
  type KindName,
  type Layout,
  type LayoutDefinition,
  type LayoutDefinitionEntry,
  type LayoutDefinitionRack,
  type LayoutDefinitionRow,
  type LayoutOptions,
  type PairAssociations,
  type ProviderId,
  RACK_SLOT_COUNT_RANGE,
  type Rack,
  type Row,
} from "@rackwalk/contract";
import fc from "fast-check";
import { dataHallId, rackId, rowId } from "../../../src/core/keys.js";
import type {
  ExtensionRegistry,
  ResolvedDeclaration,
  ResolvedEquipmentKind,
  ResolvedRackKind,
} from "../../../src/extensions/registry.js";
import { isAllowedSlotCount } from "../../../src/extensions/validate-declarations.js";
import {
  type AllowedRowsRule,
  allowedRowsRuleOf,
  dataHallAvailabilityZones,
  equipmentKindOf,
  isAllowedRow,
  isRowAllowedBy,
} from "../../../src/layout/allowed-rows.js";
import { isAllowedRacksPerRow, slotCountIn } from "../../../src/layout/options.js";
import { arbInventory, FIXTURE_REGISTRY, type InventorySize, TAPE_MAX, Tape } from "./inventory.js";

// ---------------------------------------------------------------------------------------------
// The input of the Layout_Mapper
// ---------------------------------------------------------------------------------------------

/**
 * The input of the design's `mapLayout` (design.md, "Layout_Mapper"). `declarations` is a mutable
 * array, so that a mapper that takes a mutable or a readonly array accepts the input.
 */
export interface LayoutMapperInput {
  readonly inventory: Inventory;
  /**
   * The first one names the Data_Hall in effect; the arbitraries add after it only definitions
   * that the mapping ignores (`LayoutDefinitionCase.ignored`).
   */
  readonly layoutDefinitions: readonly LayoutDefinition[];
  readonly previousLayout: Layout;
  /** The options of the mapping without the Layout_Definition's values. */
  readonly options: LayoutOptions;
  readonly declarations: ResolvedDeclaration[];
  readonly hostsAbsent: boolean;
  /**
   * The Data_Halls of the Previous_Layout that carry the Middle_Out_Order marker (hall-polish
   * design choice 24); absent where every one carries it, as `mapLayout` takes it.
   */
  readonly previousMiddleOut?: ReadonlySet<DataHallId> | undefined;
}

/**
 * The Layout_Definition in effect of an input that the arbitraries give, the first one, or null
 * where it has none; the definitions after it are ignored by the mapping.
 */
export function soleLayoutDefinition(
  input: Pick<LayoutMapperInput, "layoutDefinitions">,
): LayoutDefinition | null {
  return input.layoutDefinitions[0] ?? null;
}

/** The `layoutDefinitions` of a mapping input with the given Layout_Definition or none. */
export function layoutDefinitionsOf(
  definition: LayoutDefinition | null | undefined,
): readonly LayoutDefinition[] {
  return definition === null || definition === undefined ? [] : [definition];
}

/** What a mapper returns: a Layout, or the design's `{ layout, skipped }`. */
export type LayoutMapperResult = Layout | { readonly layout: Layout };

/** A pure mapping function, such as `mapLayout`. */
export type LayoutMapper = (input: LayoutMapperInput) => LayoutMapperResult;

/** The Layout of a mapper's result. */
export function layoutOf(result: LayoutMapperResult): Layout {
  return "dataHalls" in result ? result : result.layout;
}

/** An empty Layout, the Previous_Layout when none is stored (Req 3.20). */
export function emptyLayout(): Layout {
  return { dataHalls: [] };
}

// ---------------------------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------------------------

/** The sizes that bound the generated cases. */
export interface LayoutArbSize {
  /** The counts of the Inventory, passed to `arbInventory`. */
  readonly inventory: Partial<InventorySize>;
  /** The number of earlier mappings that build a Previous_Layout in `arbPreviousLayout`. */
  readonly maxEarlierMappings: number;
  /** Rows of each Availability_Zone, and Rows of none, in hand-built Layouts and Layout_Definitions. */
  readonly maxRowsPerZone: number;
  /** Racks of each Row, at most Racks_Per_Row, in hand-built Layouts and Layout_Definitions. */
  readonly maxRacksPerRow: number;
  /** `missing-entity` entries of a Layout_Definition. */
  readonly maxMissingEntries: number;
  /** Pairs of `overlapping` entries of a Layout_Definition. */
  readonly maxOverlapPairs: number;
}

export const DEFAULT_LAYOUT_ARB_SIZE: LayoutArbSize = {
  inventory: {},
  maxEarlierMappings: 2,
  maxRowsPerZone: 2,
  maxRacksPerRow: 4,
  maxMissingEntries: 2,
  maxOverlapPairs: 1,
};

/** One state of a Cloud_Connection that a mapping maps. */
export interface LayoutState {
  readonly inventory: Inventory;
  readonly options: LayoutOptions;
  /** Set only while `inventory` holds no Host (Req 3.35). */
  readonly hostsAbsent: boolean;
}

/** A state with the Layout held after it: the mapper's output, or a hand-built Layout for it. */
export interface LayoutHistoryStep extends LayoutState {
  readonly layout: Layout;
}

/**
 * What changed between the Previous_Layout and the current mapping. Each list holds entity keys
 * once, in code-unit order.
 */
export interface LayoutChanges {
  /** Entities that the Previous_Layout places and the current Inventory holds no longer. */
  readonly removed: readonly EntityKey[];
  /** Entities with Equipment of the current Inventory that the Previous_Layout does not place. */
  readonly added: readonly EntityKey[];
  /**
   * Entities of the last state of the history and of the current Inventory whose
   * `availabilityZone` differs.
   */
  readonly zoneChanged: readonly EntityKey[];
  /**
   * Entities of the current Inventory that the Previous_Layout places in a Row outside their
   * allowed Rows in the current Inventory (Req 3.14).
   */
  readonly outOfZone: readonly EntityKey[];
  /**
   * Entities of the current Inventory that the Previous_Layout places past the number of Rack_Slots
   * in effect for the Rack's Rack_Kind, or in a Rack whose position exceeds the Racks_Per_Row in
   * effect, under the current options without a Layout_Definition (Req 3.23).
   */
  readonly pastRange: readonly EntityKey[];
}

/** The current mapping's input with a Previous_Layout and what changed since it. */
export interface PreviousLayoutCase {
  readonly registry: ExtensionRegistry;
  /** Whether the Previous_Layout comes from earlier mappings or was built directly. */
  readonly source: "mapper" | "hand-built";
  /** The input of the current mapping, without a Layout_Definition. */
  readonly input: LayoutMapperInput;
  /**
   * The states from which the Previous_Layout was built, oldest first, each with the Layout held
   * after it; the last Layout is `input.previousLayout`. Empty when nothing was mapped or stored
   * before, so that the Previous_Layout is empty.
   */
  readonly history: readonly LayoutHistoryStep[];
  readonly changes: LayoutChanges;
}

export interface PreviousLayoutOptions {
  /** The registry whose kinds the Inventories hold; `FIXTURE_REGISTRY` by default. */
  readonly registry?: ExtensionRegistry;
  readonly size?: Partial<LayoutArbSize>;
}

/** The kinds of Layout_Definition entries that the Layout_Mapper skips (Req 3.16, 3.17, 3.31). */
export const LAYOUT_ENTRY_FAULT_LABELS = [
  /** The entry names an entity that the Inventory does not hold (Req 3.16). */
  "missing-entity",
  /** The entry's Row is outside the entity's allowed Rows (Req 3.17). */
  "out-of-zone",
  /** The entry's Rack has a Rack_Kind that does not list the Equipment_Kind (Req 3.31). */
  "wrong-rack-kind",
  /** The entry's Rack_Slots pass the last Rack_Slot of the Rack (Req 3.31). */
  "past-last-slot",
  /** The entry's Rack_Slots share a Rack_Slot with the other entry of its pair (Req 3.31). */
  "overlapping",
] as const;

export type LayoutEntryFaultLabel = (typeof LAYOUT_ENTRY_FAULT_LABELS)[number];

/** `valid` for an entry that the Layout_Mapper honors (Req 3.15). */
export type LayoutEntryLabel = "valid" | LayoutEntryFaultLabel;

/** One entry of a generated Layout_Definition with its label. */
export interface LabeledLayoutEntry {
  readonly label: LayoutEntryLabel;
  /** The identifier of the entity that the entry names. */
  readonly providerId: ProviderId;
  /** The key of the entity, or undefined for a `missing-entity` entry. */
  readonly entityKey: EntityKey | undefined;
  /** The entry, the same object as in the Layout_Definition's `entries`. */
  readonly entry: LayoutDefinitionEntry;
}

/** A generated Layout_Definition with its labeled entries. */
export interface LayoutDefinitionCase {
  readonly layoutDefinition: LayoutDefinition;
  /** One per entry, in the order of `layoutDefinition.entries`. */
  readonly entries: readonly LabeledLayoutEntry[];
  /**
   * The options in effect when mapping with the Layout_Definition: the options of the mapping with
   * each value that the Layout_Definition sets in its allowed range in place (Req 3.22). The labels
   * of the entries hold under these options. Applying the Layout_Definition to them again changes
   * nothing, so a mapper may receive them or the options without the Layout_Definition.
   */
  readonly inEffectOptions: LayoutOptions;
  /**
   * The options that the Layout_Definition sets outside their allowed range: `hostSlotsPerRack`,
   * `vmSlotsPerRack`, `racksPerRow`, or `rackKindSlots.<Rack_Kind>`.
   */
  readonly outOfRangeOptions: readonly string[];
  /**
   * Layout_Definitions that the mapping ignores, which come after `layoutDefinition` in the input:
   * one of another Cloud_Connection for the same Region, and one more of the same Data_Hall with
   * another Racks_Per_Row, which `layoutDefinition` shadows because the first definition of a
   * Data_Hall is the one in effect (Req 3.22; `layoutDefinitionFor`). Empty on an empty tape.
   */
  readonly ignored: readonly IgnoredLayoutDefinition[];
  /** `layoutDefinition` followed by the `ignored` ones: the `layoutDefinitions` of a mapping. */
  readonly layoutDefinitions: readonly LayoutDefinition[];
}

/** Why the mapping ignores a generated Layout_Definition. */
export type IgnoredLayoutDefinitionLabel = "other-connection" | "shadowed";

export interface IgnoredLayoutDefinition {
  readonly label: IgnoredLayoutDefinitionLabel;
  readonly layoutDefinition: LayoutDefinition;
}

export interface LayoutDefinitionParams {
  readonly inventory: Inventory;
  readonly registry: ExtensionRegistry;
  /** The options of the mapping without a Layout_Definition. */
  readonly options: LayoutOptions;
  /** The Region whose Data_Hall the Layout_Definition names; by default one of the Inventory's. */
  readonly regionName?: string;
  readonly size?: Partial<LayoutArbSize>;
}

export interface LayoutInputOptions extends PreviousLayoutOptions {
  /** Builds the Previous_Layout from earlier mappings; without one, it is hand-built. */
  readonly mapper?: LayoutMapper;
  /** Whether the input may carry a Layout_Definition; true by default. */
  readonly layoutDefinition?: boolean;
}

/** The whole input of one mapping. */
export interface LayoutInputCase {
  readonly registry: ExtensionRegistry;
  /** The input, with `definition`'s Layout_Definition or null. */
  readonly input: LayoutMapperInput;
  readonly previous: PreviousLayoutCase;
  readonly definition: LayoutDefinitionCase | undefined;
}

/** One Equipment item of a Layout with the Data_Hall, Row, and Rack that hold it. */
export interface PlacedEquipment {
  readonly dataHall: DataHall;
  readonly row: Row;
  readonly rack: Rack;
  readonly placement: EquipmentPlacement;
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** The value of `availabilityZone` for an entity of no single Availability_Zone. */
const NO_ZONE = "none";

/** The name of the Availability_Zone to which entities move when they move to a new one. */
const ADDED_ZONE = "zone-added-later";

/** The Region of a Layout_Definition for an Inventory without Regions. */
const REGION_WITHOUT_DATA_HALL = "region-without-data-hall";

const tapeArb = fc.array(fc.nat({ max: TAPE_MAX }), { maxLength: 256, size: "max" });

function sizeOf(size: Partial<LayoutArbSize> | undefined): LayoutArbSize {
  return { ...DEFAULT_LAYOUT_ARB_SIZE, ...size };
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedKeys(keys: Iterable<EntityKey>): EntityKey[] {
  return [...new Set(keys)].sort(compareCodeUnits);
}

function ownValue<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
}

/** A name from `prefix` that `isTaken` does not take. */
function freshName(prefix: string, isTaken: (name: string) => boolean): string {
  let name = prefix;
  for (let suffix = 2; isTaken(name); suffix += 1) {
    name = `${prefix}-${suffix}`;
  }
  return name;
}

function positionsUpTo(count: number): number[] {
  return Array.from({ length: count }, (_, index) => index + 1);
}

/** The names of the Regions of an Inventory, each once, in code-unit order. */
function regionNamesOf(inventory: Pick<Inventory, "regions">): string[] {
  return [...new Set(inventory.regions.map(({ name }) => name))].sort(compareCodeUnits);
}

function hasZone(entity: Entity): entity is Entity & { availabilityZone: string } {
  return entity.availabilityZone !== undefined && entity.availabilityZone !== NO_ZONE;
}

function isComputeKind(kind: KindName): boolean {
  return kind === COMPUTE_KINDS.host || kind === COMPUTE_KINDS.vm;
}

function rackKindsOf(registry: ExtensionRegistry): ResolvedRackKind[] {
  return registry.declarations.flatMap(({ rackKinds }) => rackKinds);
}

/** The Rack_Kinds other than Host_Rack and VM_Rack, which `rackKindSlots` holds. */
function otherRackKindsOf(registry: ExtensionRegistry): ResolvedRackKind[] {
  return rackKindsOf(registry).filter(
    ({ name }) => name !== COMPUTE_KINDS.hostRack && name !== COMPUTE_KINDS.vmRack,
  );
}

/**
 * The smallest number of Rack_Slots that `arbLayoutOptions` gives a Rack_Kind: the height of the
 * tallest Equipment_Kind that the Rack_Kind holds, at least 1. Smaller numbers are in the allowed
 * range but leave that Equipment no Rack.
 */
export function minimumSlotCount(registry: ExtensionRegistry, rackKind: KindName): number {
  const kind = registry.kind(rackKind);
  let minimum: number = RACK_SLOT_COUNT_RANGE.min;
  if (kind?.category === "rack") {
    for (const name of kind.decl.equipmentKinds) {
      const equipment = registry.kind(name);
      if (equipment?.category === "equipment") {
        minimum = Math.max(minimum, equipment.decl.height);
      }
    }
  }
  return Math.min(minimum, RACK_SLOT_COUNT_RANGE.max);
}

/** An entity with Equipment, its Equipment_Kind, and the rule of its allowed Rows. */
interface PlaceableEntity {
  readonly entity: Entity;
  readonly equipmentKind: ResolvedEquipmentKind;
  readonly height: number;
  readonly rule: AllowedRowsRule;
}

/** The entities with Equipment of one Region, in key order. */
function placeableIn(
  inventory: Inventory,
  registry: ExtensionRegistry,
  regionName: string,
): PlaceableEntity[] {
  const zones = dataHallAvailabilityZones(inventory, regionName);
  const placeable: PlaceableEntity[] = [];
  for (const entity of inventory.entities) {
    if (entity.region !== regionName) {
      continue;
    }
    const equipmentKind = equipmentKindOf(entity, registry);
    const rule = allowedRowsRuleOf(entity, registry, zones);
    if (equipmentKind !== undefined && rule !== undefined) {
      placeable.push({ entity, equipmentKind, height: equipmentKind.decl.height, rule });
    }
  }
  return placeable.sort((a, b) => compareCodeUnits(a.entity.key, b.entity.key));
}

function listsEquipment(rackKind: ResolvedRackKind, equipmentKind: KindName): boolean {
  return rackKind.decl.equipmentKinds.includes(equipmentKind);
}

/** The Rack_Kinds of which a Row of the Availability_Zone, or of none, can hold an entity's Equipment. */
function usableRackKinds(
  rackKinds: readonly ResolvedRackKind[],
  placeable: readonly PlaceableEntity[],
  availabilityZone: string | null,
): ResolvedRackKind[] {
  return rackKinds.filter((kind) =>
    placeable.some(
      (item) =>
        isRowAllowedBy(item.rule, { availabilityZone }) &&
        listsEquipment(kind, item.equipmentKind.name),
    ),
  );
}

/** Whether Rack_Slots `first` to `first + height - 1` are all free; slots past the end count as free. */
function isFree(occupied: readonly boolean[], first: number, height: number): boolean {
  for (let slot = first; slot < first + height; slot += 1) {
    if (occupied[slot - 1] === true) {
      return false;
    }
  }
  return true;
}

/** The first Rack_Slots of every free run of `height` Rack_Slots within the Rack. */
function freeStarts(occupied: readonly boolean[], height: number): number[] {
  const starts: number[] = [];
  for (let first = 1; first + height - 1 <= occupied.length; first += 1) {
    if (isFree(occupied, first, height)) {
      starts.push(first);
    }
  }
  return starts;
}

/** The first Rack_Slots of every run of `height` that passes the last Rack_Slot, free where in range. */
function pastEndStarts(occupied: readonly boolean[], height: number): number[] {
  const last = occupied.length;
  return positionsUpTo(last + 1)
    .filter((first) => first >= last - height + 2)
    .filter((first) => isFree(occupied, first, height));
}

/** Marks the Rack_Slots of a run as occupied, as far as they lie within the Rack. */
function occupy(occupied: boolean[], first: number, height: number): void {
  for (let slot = first; slot < first + height && slot <= occupied.length; slot += 1) {
    occupied[slot - 1] = true;
  }
}

/** Every Equipment item of a Layout with the Data_Hall, Row, and Rack that hold it. */
export function placementsIn(layout: Layout): PlacedEquipment[] {
  return layout.dataHalls.flatMap((dataHall) =>
    dataHall.rows.flatMap((row) =>
      row.racks.flatMap((rack) =>
        rack.placements.map((placement) => ({ dataHall, row, rack, placement })),
      ),
    ),
  );
}

function inputOf(
  registry: ExtensionRegistry,
  state: LayoutState,
  previousLayout: Layout,
  layoutDefinition: LayoutDefinition | null,
): LayoutMapperInput {
  return {
    inventory: state.inventory,
    layoutDefinitions: layoutDefinitionsOf(layoutDefinition),
    previousLayout,
    options: state.options,
    declarations: [...registry.declarations],
    hostsAbsent: state.hostsAbsent,
  };
}

// ---------------------------------------------------------------------------------------------
// Layout options
// ---------------------------------------------------------------------------------------------

/** A whole number from `min` to `max`, mostly near `min`, at times `typical`. */
function arbCount(min: number, max: number, typical: number): fc.Arbitrary<number> {
  return fc.oneof(
    { arbitrary: fc.integer({ min, max: Math.min(max, min + 3) }), weight: 3 },
    { arbitrary: fc.integer({ min, max }), weight: 1 },
    { arbitrary: fc.constant(Math.min(max, Math.max(min, typical))), weight: 1 },
  );
}

/**
 * The layout options of one mapping for the registry's kinds: every value in its allowed range,
 * mostly small, and no number of Rack_Slots below `minimumSlotCount`. `rackKindSlots` holds every
 * Rack_Kind of the registry other than Host_Rack and VM_Rack, as `resolveLayoutOptions` gives it.
 */
export function arbLayoutOptions(
  registry: ExtensionRegistry = FIXTURE_REGISTRY,
): fc.Arbitrary<LayoutOptions> {
  const slots = (rackKind: KindName, typical: number): fc.Arbitrary<number> =>
    arbCount(minimumSlotCount(registry, rackKind), RACK_SLOT_COUNT_RANGE.max, typical);
  const racksPerRow = CORE_SETTING_RANGES.racksPerRow;
  return fc.record({
    hostSlotsPerRack: slots(
      COMPUTE_KINDS.hostRack,
      registry.rackKindSlots(COMPUTE_KINDS.hostRack) ??
        CORE_SETTING_RANGES.hostSlotsPerRack.default,
    ),
    vmSlotsPerRack: slots(
      COMPUTE_KINDS.vmRack,
      registry.rackKindSlots(COMPUTE_KINDS.vmRack) ?? CORE_SETTING_RANGES.vmSlotsPerRack.default,
    ),
    racksPerRow: arbCount(racksPerRow.min, racksPerRow.max, racksPerRow.default),
    rackKindSlots: fc.record(
      Object.fromEntries(
        otherRackKindsOf(registry).map((kind): [KindName, fc.Arbitrary<number>] => [
          kind.name,
          slots(kind.name, kind.slotCount),
        ]),
      ),
    ),
  });
}

/**
 * The options in effect when mapping with a Layout_Definition: each value that the
 * Layout_Definition sets in its allowed range replaces the value of `options`, and every other
 * value, including a `rackKindSlots` value for a Rack_Kind that `options` does not hold, has no
 * effect (Req 3.22; options.ts).
 */
export function optionsWithDefinition(
  options: LayoutOptions,
  definition: Pick<LayoutDefinition, "options"> | null,
): LayoutOptions {
  const set = definition?.options;
  if (set === undefined) {
    return options;
  }
  const slots = (value: number | undefined, otherwise: number): number =>
    value !== undefined && isAllowedSlotCount(value) ? value : otherwise;
  return {
    hostSlotsPerRack: slots(set.hostSlotsPerRack, options.hostSlotsPerRack),
    vmSlotsPerRack: slots(set.vmSlotsPerRack, options.vmSlotsPerRack),
    racksPerRow:
      set.racksPerRow !== undefined && isAllowedRacksPerRow(set.racksPerRow)
        ? set.racksPerRow
        : options.racksPerRow,
    rackKindSlots: Object.fromEntries(
      Object.entries(options.rackKindSlots).map(([name, otherwise]): [string, number] => [
        name,
        slots(ownValue(set.rackKindSlots, name), otherwise),
      ]),
    ),
  };
}

/** A value kept, shrunk, or grown a little within `min` to `max`; kept on an empty tape. */
function changedCount(value: number, min: number, max: number, tape: Tape): number {
  const choice = tape.below(6);
  if (choice >= 3 && choice <= 4 && value > min) {
    return tape.between(min, value - 1);
  }
  if (choice === 5 && value < max) {
    return tape.between(value + 1, Math.min(max, value + 4));
  }
  return value;
}

/** The options of the next state: each value kept, shrunk, or grown within its range. */
function changedOptions(
  options: LayoutOptions,
  registry: ExtensionRegistry,
  tape: Tape,
): LayoutOptions {
  const slots = (value: number, rackKind: KindName): number =>
    changedCount(value, minimumSlotCount(registry, rackKind), RACK_SLOT_COUNT_RANGE.max, tape);
  const racksPerRow = CORE_SETTING_RANGES.racksPerRow;
  return {
    hostSlotsPerRack: slots(options.hostSlotsPerRack, COMPUTE_KINDS.hostRack),
    vmSlotsPerRack: slots(options.vmSlotsPerRack, COMPUTE_KINDS.vmRack),
    racksPerRow: changedCount(options.racksPerRow, racksPerRow.min, racksPerRow.max, tape),
    rackKindSlots: Object.fromEntries(
      Object.entries(options.rackKindSlots).map(([name, value]): [string, number] => [
        name,
        slots(value, name as KindName),
      ]),
    ),
  };
}

// ---------------------------------------------------------------------------------------------
// States derived from one Inventory
// ---------------------------------------------------------------------------------------------

/** One Inventory of `arbInventory`. */
function arbSingleInventory(
  registry: ExtensionRegistry,
  size: LayoutArbSize,
): fc.Arbitrary<Inventory> {
  return arbInventory({ registry, minConnections: 1, maxConnections: 1, size: size.inventory }).map(
    ({ inventories }) => {
      const [inventory] = inventories;
      if (inventory === undefined) {
        throw new Error("arbInventory gave no Cloud_Connection");
      }
      return inventory;
    },
  );
}

function prunedPairs(pairs: PairAssociations, gone: ReadonlySet<string>): PairAssociations {
  const kept: PairAssociations = {};
  for (const [kind, keys] of Object.entries(pairs)) {
    const remaining = keys.filter((key) => !gone.has(key));
    if (remaining.length > 0) {
      kept[kind as KindName] = remaining;
    }
  }
  return kept;
}

/**
 * The Inventory without the entities, with their Components, the Links of those Components, and
 * every membership and pair relationship that names a removed item, as a removal removes them
 * (Req 5.7).
 */
export function withoutEntities(inventory: Inventory, removed: ReadonlySet<EntityKey>): Inventory {
  if (removed.size === 0) {
    return inventory;
  }
  const gone = new Set<string>(removed);
  for (const component of inventory.components) {
    if (removed.has(component.entityKey)) {
      gone.add(component.key);
    }
  }
  for (const link of inventory.links) {
    if (gone.has(link.endpoints[0]) || gone.has(link.endpoints[1])) {
      gone.add(link.key);
    }
  }
  const groups = (keys: readonly EntityKey[]): EntityKey[] => keys.filter((key) => !gone.has(key));
  return {
    ...inventory,
    entities: inventory.entities
      .filter(({ key }) => !gone.has(key))
      .map((entity) => ({
        ...entity,
        ...(entity.groupEntities !== undefined
          ? { groupEntities: groups(entity.groupEntities) }
          : {}),
        ...(entity.pairAssociations !== undefined
          ? { pairAssociations: prunedPairs(entity.pairAssociations, gone) }
          : {}),
      })),
    components: inventory.components
      .filter(({ key }) => !gone.has(key))
      .map((component) => ({
        ...component,
        groupEntities: groups(component.groupEntities),
        ...(component.pairAssociations !== undefined
          ? { pairAssociations: prunedPairs(component.pairAssociations, gone) }
          : {}),
      })),
    links: inventory.links
      .filter(({ key }) => !gone.has(key))
      .map((link) => ({
        ...link,
        ...(link.groupEntities !== undefined ? { groupEntities: groups(link.groupEntities) } : {}),
      })),
  };
}

function zoneId(region: string, zone: string): string {
  return `${region}\u0000${zone}`;
}

/**
 * The Availability_Zones of a state: those of the base Inventory, less some that no entity of the
 * state belongs to, which the Cloud_Adapter no longer reports, plus the new ones that entities moved
 * to, so that every entity's Availability_Zone stays listed (Req 2.10).
 */
function zonesOfState(
  base: Inventory,
  entities: readonly Entity[],
  tape: Tape,
): AvailabilityZone[] {
  const used = new Set<string>();
  for (const entity of entities) {
    if (hasZone(entity)) {
      used.add(zoneId(entity.region, entity.availabilityZone));
    }
  }
  const listed = new Set<string>();
  const zones: AvailabilityZone[] = [];
  for (const zone of base.availabilityZones) {
    const id = zoneId(zone.region, zone.name);
    if (listed.has(id) || (!used.has(id) && tape.chance(1, 4))) {
      continue;
    }
    listed.add(id);
    zones.push(zone);
  }
  for (const entity of entities) {
    if (hasZone(entity) && !listed.has(zoneId(entity.region, entity.availabilityZone))) {
      listed.add(zoneId(entity.region, entity.availabilityZone));
      zones.push({ name: entity.availabilityZone, region: entity.region });
    }
  }
  return zones;
}

/**
 * The Availability_Zone to which an entity moves: another one of its Region, `"none"` for an
 * Extension entity of a zone, or a new one.
 */
function movedZone(
  entity: Entity,
  current: string | undefined,
  regionZones: readonly string[],
  tape: Tape,
): string | undefined {
  const inNoZone = current === undefined || current === NO_ZONE;
  const candidates = regionZones.filter((zone) => zone !== current);
  if (!isComputeKind(entity.kind) && !inNoZone) {
    candidates.push(NO_ZONE);
  }
  if (candidates.length === 0 || tape.chance(1, 4)) {
    return freshName(ADDED_ZONE, (name) => regionZones.includes(name));
  }
  return tape.pick(candidates);
}

/** The state's Inventory: the base Inventory without the absent entities, with the moved zones. */
function inventoryOfState(
  base: Inventory,
  absent: ReadonlySet<EntityKey>,
  zones: ReadonlyMap<EntityKey, string | undefined>,
  tape: Tape,
): Inventory {
  const pruned = withoutEntities(base, absent);
  const entities = pruned.entities.map((entity) => {
    const zone = zones.get(entity.key);
    return zone === undefined || zone === entity.availabilityZone
      ? entity
      : { ...entity, availabilityZone: zone };
  });
  return { ...pruned, entities, availabilityZones: zonesOfState(base, entities, tape) };
}

/**
 * `count` states derived from one Inventory, the first with `firstOptions`. Each later state changes
 * the options and moves some entities to another Availability_Zone, and every state leaves out some
 * entities with Equipment and, at times, every Host.
 */
function deriveStates(
  base: Inventory,
  registry: ExtensionRegistry,
  firstOptions: LayoutOptions,
  count: number,
  tape: Tape,
): LayoutState[] {
  const placeable = base.entities
    .filter((entity) => equipmentKindOf(entity, registry) !== undefined)
    .sort((a, b) => compareCodeUnits(a.key, b.key));
  const regionZones = new Map(
    regionNamesOf(base).map((region): [string, string[]] => [
      region,
      dataHallAvailabilityZones(base, region),
    ]),
  );
  const zones = new Map(
    placeable.map((entity): [EntityKey, string | undefined] => [
      entity.key,
      entity.availabilityZone,
    ]),
  );
  const hostKind = registry.kind(COMPUTE_KINDS.host) !== undefined;
  const states: LayoutState[] = [];
  let options = firstOptions;
  for (let index = 0; index < count; index += 1) {
    if (index > 0) {
      options = changedOptions(options, registry, tape);
      for (const entity of placeable) {
        if (tape.chance(1, 8)) {
          const zonesOfRegion = regionZones.get(entity.region) ?? [];
          zones.set(entity.key, movedZone(entity, zones.get(entity.key), zonesOfRegion, tape));
        }
      }
    }
    const hostsGone = hostKind && tape.chance(1, 6);
    const absent = new Set<EntityKey>();
    for (const entity of placeable) {
      if ((hostsGone && entity.kind === COMPUTE_KINDS.host) || tape.chance(1, 7)) {
        absent.add(entity.key);
      }
    }
    const inventory = inventoryOfState(base, absent, zones, tape);
    const noHost = !inventory.entities.some(({ kind }) => kind === COMPUTE_KINDS.host);
    states.push({ inventory, options, hostsAbsent: noHost && !tape.chance(1, 4) });
  }
  return states;
}

// ---------------------------------------------------------------------------------------------
// Changes and cases
// ---------------------------------------------------------------------------------------------

function changesOf(
  registry: ExtensionRegistry,
  previous: LayoutState | undefined,
  current: LayoutState,
  previousLayout: Layout,
): LayoutChanges {
  const currentEntities = new Map(
    current.inventory.entities
      .filter((entity) => equipmentKindOf(entity, registry) !== undefined)
      .map((entity): [EntityKey, Entity] => [entity.key, entity]),
  );
  const previousEntities = new Map(
    (previous?.inventory.entities ?? []).map((entity): [EntityKey, Entity] => [entity.key, entity]),
  );
  const hallZones = new Map<string, string[]>();
  const zonesOfHall = (regionName: string): string[] => {
    const cached = hallZones.get(regionName);
    if (cached !== undefined) {
      return cached;
    }
    const zones = dataHallAvailabilityZones(current.inventory, regionName);
    hallZones.set(regionName, zones);
    return zones;
  };

  const placed = new Set<EntityKey>();
  const removed: EntityKey[] = [];
  const outOfZone: EntityKey[] = [];
  const pastRange: EntityKey[] = [];
  for (const { dataHall, row, rack, placement } of placementsIn(previousLayout)) {
    placed.add(placement.entityKey);
    const entity = currentEntities.get(placement.entityKey);
    if (entity === undefined) {
      removed.push(placement.entityKey);
      continue;
    }
    const hall = {
      regionName: dataHall.regionName,
      availabilityZones: zonesOfHall(dataHall.regionName),
    };
    if (!isAllowedRow(entity, registry, hall, row)) {
      outOfZone.push(entity.key);
    }
    const slotCount = slotCountIn(current.options, rack.rackKind);
    const lastSlot = placement.firstSlot + placement.slotSpan - 1;
    if (
      rack.position > current.options.racksPerRow ||
      (slotCount !== undefined && lastSlot > slotCount)
    ) {
      pastRange.push(entity.key);
    }
  }
  const zoneChanged = [...currentEntities.values()]
    .filter((entity) => {
      const before = previousEntities.get(entity.key);
      return before !== undefined && before.availabilityZone !== entity.availabilityZone;
    })
    .map(({ key }) => key);
  return {
    removed: sortedKeys(removed),
    added: sortedKeys([...currentEntities.keys()].filter((key) => !placed.has(key))),
    zoneChanged: sortedKeys(zoneChanged),
    outOfZone: sortedKeys(outOfZone),
    pastRange: sortedKeys(pastRange),
  };
}

function caseOf(
  registry: ExtensionRegistry,
  source: PreviousLayoutCase["source"],
  history: readonly LayoutHistoryStep[],
  current: LayoutState,
): PreviousLayoutCase {
  const last = history.at(-1);
  const previousLayout = last?.layout ?? emptyLayout();
  return {
    registry,
    source,
    input: inputOf(registry, current, previousLayout, null),
    history,
    changes: changesOf(registry, last, current, previousLayout),
  };
}

function arbEarlierMappings(max: number): fc.Arbitrary<number> {
  return max < 1
    ? fc.constant(0)
    : fc.oneof(
        { arbitrary: fc.integer({ min: 1, max }), weight: 4 },
        { arbitrary: fc.constant(0), weight: 1 },
      );
}

/**
 * The current mapping's input with a Previous_Layout from 0 to `maxEarlierMappings` earlier
 * mappings with `mapper`, and the changes since the last of them. The file header describes how the
 * states change. The mapper runs while the case is generated, so an exception it throws fails the
 * property without a shrunk case.
 */
export function arbPreviousLayout(
  mapper: LayoutMapper,
  options: PreviousLayoutOptions = {},
): fc.Arbitrary<PreviousLayoutCase> {
  const registry = options.registry ?? FIXTURE_REGISTRY;
  const size = sizeOf(options.size);
  return fc
    .record({
      inventory: arbSingleInventory(registry, size),
      firstOptions: arbLayoutOptions(registry),
      earlierMappings: arbEarlierMappings(size.maxEarlierMappings),
      tape: tapeArb,
    })
    .map(({ inventory, firstOptions, earlierMappings, tape }) => {
      const states = deriveStates(
        inventory,
        registry,
        firstOptions,
        earlierMappings + 1,
        new Tape(tape),
      );
      const current = states.at(-1);
      if (current === undefined) {
        throw new Error("no current state");
      }
      const history: LayoutHistoryStep[] = [];
      let previousLayout = emptyLayout();
      for (const state of states.slice(0, -1)) {
        const layout = layoutOf(mapper(inputOf(registry, state, previousLayout, null)));
        history.push({ ...state, layout });
        previousLayout = layout;
      }
      return caseOf(registry, "mapper", history, current);
    });
}

// ---------------------------------------------------------------------------------------------
// Hand-built Layouts
// ---------------------------------------------------------------------------------------------

/** The Availability_Zones of the Rows of a Data_Hall: 0 or more Rows of each zone and of none. */
function rowZones(zones: readonly string[], size: LayoutArbSize, tape: Tape): (string | null)[] {
  const rows: (string | null)[] = [];
  for (const zone of [...zones, null]) {
    for (let count = tape.below(size.maxRowsPerZone + 1); count > 0; count -= 1) {
      rows.push(zone);
    }
  }
  return tape.shuffle(rows);
}

function handBuiltHall(
  inventory: Inventory,
  registry: ExtensionRegistry,
  options: LayoutOptions,
  size: LayoutArbSize,
  tape: Tape,
  regionName: string,
): DataHall {
  const id = dataHallId(inventory.connectionId, regionName);
  const placeable = placeableIn(inventory, registry, regionName);
  const rackKinds = rackKindsOf(registry);

  const rows: Row[] = [];
  let position = 0;
  for (const availabilityZone of rowZones(
    dataHallAvailabilityZones(inventory, regionName),
    size,
    tape,
  )) {
    const usable = usableRackKinds(rackKinds, placeable, availabilityZone);
    if (usable.length === 0) {
      continue;
    }
    position += tape.chance(1, 5) ? tape.between(2, 3) : 1;
    const row = rowId(id, position);
    const rackCount = tape.between(1, Math.min(size.maxRacksPerRow, options.racksPerRow));
    const rackPositions = tape
      .sample(positionsUpTo(options.racksPerRow), rackCount)
      .sort((a, b) => a - b);
    const racks = rackPositions.map((rackPosition): Rack => {
      const kind = tape.pick(usable);
      return {
        id: rackId(row, rackPosition),
        position: rackPosition,
        rackKind: kind.name,
        slotCount: slotCountIn(options, kind.name) ?? kind.slotCount,
        placements: [],
      };
    });
    rows.push({ id: row, position, availabilityZone, racks });
  }

  const occupied = new Map(
    rows.flatMap(({ racks }) =>
      racks.map((rack): [Rack, boolean[]] => [
        rack,
        new Array<boolean>(rack.slotCount).fill(false),
      ]),
    ),
  );
  const rackKindByName = new Map(
    rackKinds.map((kind): [KindName, ResolvedRackKind] => [kind.name, kind]),
  );
  for (const item of tape.shuffle([...placeable])) {
    if (!tape.chance(4, 5)) {
      continue;
    }
    const candidates = rows
      .filter((row) => isRowAllowedBy(item.rule, row))
      .flatMap(({ racks }) => racks)
      .filter((rack) => {
        const kind = rackKindByName.get(rack.rackKind);
        return kind !== undefined && listsEquipment(kind, item.equipmentKind.name);
      });
    for (const rack of tape.shuffle(candidates)) {
      const slots = occupied.get(rack) ?? [];
      const starts = freeStarts(slots, item.height);
      if (starts.length === 0) {
        continue;
      }
      const firstSlot = tape.pick(starts);
      occupy(slots, firstSlot, item.height);
      rack.placements.push({
        entityKey: item.entity.key,
        equipmentKind: item.equipmentKind.name,
        firstSlot,
        slotSpan: item.height,
      });
      break;
    }
  }
  for (const rack of occupied.keys()) {
    rack.placements.sort((a, b) => a.firstSlot - b.firstSlot);
  }
  return { id, connectionId: inventory.connectionId, regionName, rows };
}

function handBuiltLayout(
  inventory: Inventory,
  registry: ExtensionRegistry,
  options: LayoutOptions,
  size: LayoutArbSize,
  tape: Tape,
): Layout {
  const dataHalls: DataHall[] = [];
  for (const regionName of regionNamesOf(inventory)) {
    // Some Data_Halls have no stored Layout (Req 3.20).
    if (!tape.chance(1, 6)) {
      dataHalls.push(handBuiltHall(inventory, registry, options, size, tape, regionName));
    }
  }
  return { dataHalls };
}

export interface HandBuiltLayoutParams {
  readonly inventory: Inventory;
  readonly registry: ExtensionRegistry;
  /** The options for which the Layout is valid. */
  readonly options: LayoutOptions;
  readonly size?: Partial<LayoutArbSize>;
}

/**
 * A Layout valid for the Inventory and the options: unique Row and Rack positions, Racks within
 * Racks_Per_Row with the in-effect number of Rack_Slots, and a part of the entities placed in
 * allowed Rows, in Racks of a Rack_Kind that lists their Equipment_Kind, in free consecutive
 * Rack_Slots within the Rack. Rows and Racks of which no entity of the Data_Hall could use a Rack
 * are left out, and every Row holds a Rack.
 */
export function arbHandBuiltLayout(params: HandBuiltLayoutParams): fc.Arbitrary<Layout> {
  const size = sizeOf(params.size);
  return tapeArb.map((values) =>
    handBuiltLayout(params.inventory, params.registry, params.options, size, new Tape(values)),
  );
}

/**
 * The current mapping's input with a hand-built Previous_Layout, valid for the state before the
 * current one, or, at times, an empty one, and the changes since it. The states change as in
 * `arbPreviousLayout`.
 */
export function arbHandBuiltPreviousLayout(
  options: PreviousLayoutOptions = {},
): fc.Arbitrary<PreviousLayoutCase> {
  const registry = options.registry ?? FIXTURE_REGISTRY;
  const size = sizeOf(options.size);
  return fc
    .record({
      inventory: arbSingleInventory(registry, size),
      firstOptions: arbLayoutOptions(registry),
      tape: tapeArb,
    })
    .map(({ inventory, firstOptions, tape: values }) => {
      const tape = new Tape(values);
      const [previous, current] = deriveStates(inventory, registry, firstOptions, 2, tape);
      if (previous === undefined || current === undefined) {
        throw new Error("fewer than two states");
      }
      const history = tape.chance(1, 8)
        ? []
        : [
            {
              ...previous,
              layout: handBuiltLayout(previous.inventory, registry, previous.options, size, tape),
            },
          ];
      return caseOf(registry, "hand-built", history, current);
    });
}

// ---------------------------------------------------------------------------------------------
// Layout_Definitions
// ---------------------------------------------------------------------------------------------

/** Numbers of Rack_Slots outside 1 to 48, and one that is no whole number. */
const BAD_SLOT_COUNTS = [0, -1, 49, 100, 2.5] as const;

/** Values of Racks_Per_Row outside 1 to 50 (0, negative, 51, and larger), and one that is no whole number. */
const BAD_RACKS_PER_ROW = [0, -2, 51, 120, 1.5] as const;

/** The options that a Layout_Definition sets, or none, with the names of those out of range. */
function definitionOptions(
  registry: ExtensionRegistry,
  tape: Tape,
): { readonly options: Partial<LayoutOptions> | undefined; readonly outOfRange: string[] } {
  const outOfRange: string[] = [];
  if (!tape.chance(1, 2)) {
    return { options: undefined, outOfRange };
  }
  const optionValue = (
    name: string,
    min: number,
    max: number,
    bad: readonly number[],
  ): number | undefined => {
    if (!tape.chance(1, 3)) {
      return undefined;
    }
    if (tape.chance(1, 4)) {
      outOfRange.push(name);
      return tape.pick(bad);
    }
    return tape.chance(3, 4) ? tape.between(min, Math.min(max, min + 3)) : tape.between(min, max);
  };
  const slots = (name: string, rackKind: KindName): number | undefined =>
    optionValue(
      name,
      minimumSlotCount(registry, rackKind),
      RACK_SLOT_COUNT_RANGE.max,
      BAD_SLOT_COUNTS,
    );

  const options: Partial<LayoutOptions> = {};
  const host = slots("hostSlotsPerRack", COMPUTE_KINDS.hostRack);
  if (host !== undefined) {
    options.hostSlotsPerRack = host;
  }
  const vm = slots("vmSlotsPerRack", COMPUTE_KINDS.vmRack);
  if (vm !== undefined) {
    options.vmSlotsPerRack = vm;
  }
  const { min, max } = CORE_SETTING_RANGES.racksPerRow;
  const racksPerRow = optionValue("racksPerRow", min, max, BAD_RACKS_PER_ROW);
  if (racksPerRow !== undefined) {
    options.racksPerRow = racksPerRow;
  }
  const rackKindSlots: Record<KindName, number> = {};
  for (const kind of otherRackKindsOf(registry)) {
    const value = slots(`rackKindSlots.${kind.name}`, kind.name);
    if (value !== undefined) {
      rackKindSlots[kind.name] = value;
    }
  }
  if (Object.keys(rackKindSlots).length > 0) {
    options.rackKindSlots = rackKindSlots;
  }
  return { options, outOfRange };
}

/** A Rack that a generated Layout_Definition lists, with its Row and the Rack_Slots its entries take. */
interface ListedRack {
  readonly row: LayoutDefinitionRow;
  readonly rack: LayoutDefinitionRack;
  readonly kind: ResolvedRackKind;
  readonly slotCount: number;
  readonly occupied: boolean[];
}

type EntityEntryLabel = Exclude<LayoutEntryLabel, "missing-entity" | "overlapping">;

/** What each entity gets: no entry twice in ten, a valid entry five times in ten. */
const ENTITY_LABEL_CHOICES: readonly (EntityEntryLabel | "none")[] = [
  "none",
  "none",
  "valid",
  "valid",
  "valid",
  "valid",
  "valid",
  "out-of-zone",
  "wrong-rack-kind",
  "past-last-slot",
];

function labeledEntry(
  label: LayoutEntryLabel,
  item: PlaceableEntity,
  rack: ListedRack,
  firstSlot: number,
): LabeledLayoutEntry {
  const providerId = item.entity.providerId;
  return {
    label,
    providerId,
    entityKey: item.entity.key,
    entry: {
      providerId,
      equipmentKind: item.equipmentKind.name,
      rowPosition: rack.rack.rowPosition,
      rackPosition: rack.rack.position,
      firstSlot,
    },
  };
}

function fits(item: PlaceableEntity, rack: ListedRack): boolean {
  return isRowAllowedBy(item.rule, rack.row) && listsEquipment(rack.kind, item.equipmentKind.name);
}

/** The Rack and first Rack_Slot of an entity's entry that fails only for `label`, or undefined. */
function placeEntry(
  label: EntityEntryLabel,
  item: PlaceableEntity,
  racks: readonly ListedRack[],
  tape: Tape,
): { readonly rack: ListedRack; readonly firstSlot: number } | undefined {
  const allowed = (rack: ListedRack): boolean => isRowAllowedBy(item.rule, rack.row);
  const lists = (rack: ListedRack): boolean => listsEquipment(rack.kind, item.equipmentKind.name);
  const inRange = (rack: ListedRack): number[] => freeStarts(rack.occupied, item.height);
  const [candidates, starts] = ((): [ListedRack[], (rack: ListedRack) => number[]] => {
    switch (label) {
      case "valid":
        return [racks.filter((rack) => allowed(rack) && lists(rack)), inRange];
      case "out-of-zone":
        return [racks.filter((rack) => !allowed(rack) && lists(rack)), inRange];
      case "wrong-rack-kind":
        return [racks.filter((rack) => allowed(rack) && !lists(rack)), inRange];
      case "past-last-slot":
        return [
          racks.filter((rack) => allowed(rack) && lists(rack)),
          (rack) => pastEndStarts(rack.occupied, item.height),
        ];
    }
  })();
  for (const rack of tape.shuffle(candidates)) {
    const options = starts(rack);
    if (options.length > 0) {
      const firstSlot = tape.pick(options);
      occupy(rack.occupied, firstSlot, item.height);
      return { rack, firstSlot };
    }
  }
  return undefined;
}

/**
 * Two entries of two entities, each valid on its own, whose Rack_Slots share at least one Rack_Slot
 * of one Rack and no Rack_Slot of another entry.
 */
function overlappingPair(
  free: readonly PlaceableEntity[],
  racks: readonly ListedRack[],
  tape: Tape,
): [LabeledLayoutEntry, LabeledLayoutEntry] | undefined {
  for (let attempt = 0; attempt < 4 && free.length >= 2; attempt += 1) {
    const [a, b] = tape.sample(free, 2);
    if (a === undefined || b === undefined) {
      return undefined;
    }
    for (const rack of tape.shuffle(racks.filter((r) => fits(a, r) && fits(b, r)))) {
      for (const startA of tape.shuffle(freeStarts(rack.occupied, a.height))) {
        const startsB: number[] = [];
        const lowest = Math.max(1, startA - b.height + 1);
        const highest = Math.min(rack.slotCount - b.height + 1, startA + a.height - 1);
        for (let startB = lowest; startB <= highest; startB += 1) {
          if (isFree(rack.occupied, startB, b.height)) {
            startsB.push(startB);
          }
        }
        if (startsB.length === 0) {
          continue;
        }
        const startB = tape.pick(startsB);
        occupy(rack.occupied, startA, a.height);
        occupy(rack.occupied, startB, b.height);
        return [
          labeledEntry("overlapping", a, rack, startA),
          labeledEntry("overlapping", b, rack, startB),
        ];
      }
    }
  }
  return undefined;
}

/** An entry for an absent entity, in free Rack_Slots of a Rack whose Rack_Kind lists its kind. */
function missingEntry(
  providerId: ProviderId,
  registry: ExtensionRegistry,
  racks: readonly ListedRack[],
  tape: Tape,
): LabeledLayoutEntry | undefined {
  for (const rack of tape.shuffle([...racks])) {
    const kinds = rack.kind.decl.equipmentKinds.flatMap((name) => {
      const kind = registry.kind(name);
      return kind?.category === "equipment" &&
        freeStarts(rack.occupied, kind.decl.height).length > 0
        ? [kind]
        : [];
    });
    if (kinds.length === 0) {
      continue;
    }
    const kind = tape.pick(kinds);
    const firstSlot = tape.pick(freeStarts(rack.occupied, kind.decl.height));
    occupy(rack.occupied, firstSlot, kind.decl.height);
    return {
      label: "missing-entity",
      providerId,
      entityKey: undefined,
      entry: {
        providerId,
        equipmentKind: kind.name,
        rowPosition: rack.rack.rowPosition,
        rackPosition: rack.rack.position,
        firstSlot,
      },
    };
  }
  return undefined;
}

function providerIdsOf(inventory: Inventory): Set<string> {
  return new Set([
    ...inventory.entities.map(({ providerId }) => providerId),
    ...inventory.components.map(({ providerId }) => providerId),
    ...inventory.links.map(({ providerId }) => providerId),
  ]);
}

function buildLayoutDefinition(
  params: LayoutDefinitionParams,
  size: LayoutArbSize,
  tape: Tape,
): LayoutDefinitionCase {
  const { inventory, registry } = params;
  const regions = regionNamesOf(inventory);
  const regionName =
    params.regionName ?? (regions.length > 0 ? tape.pick(regions) : REGION_WITHOUT_DATA_HALL);
  const set = definitionOptions(registry, tape);
  const optionsPart = set.options === undefined ? {} : { options: set.options };
  const inEffectOptions = optionsWithDefinition(params.options, optionsPart);
  const placeable = placeableIn(inventory, registry, regionName);
  const rackKinds = rackKindsOf(registry);

  const rows: LayoutDefinitionRow[] = rowZones(
    dataHallAvailabilityZones(inventory, regionName),
    size,
    tape,
  ).map((availabilityZone, index) => ({ position: index + 1, availabilityZone }));
  const racks: ListedRack[] = [];
  for (const row of rows) {
    const usable = usableRackKinds(rackKinds, placeable, row.availabilityZone);
    const count = tape.between(0, Math.min(size.maxRacksPerRow, inEffectOptions.racksPerRow));
    for (let position = 1; position <= count; position += 1) {
      const pool = usable.length > 0 && tape.chance(3, 4) ? usable : rackKinds;
      if (pool.length === 0) {
        break;
      }
      const kind = tape.pick(pool);
      const slotCount = slotCountIn(inEffectOptions, kind.name) ?? kind.slotCount;
      racks.push({
        row,
        rack: { rowPosition: row.position, position, rackKind: kind.name },
        kind,
        slotCount,
        occupied: new Array<boolean>(slotCount).fill(false),
      });
    }
  }

  const labeled: LabeledLayoutEntry[] = [];
  const used = new Set<EntityKey>();
  const pool = tape.shuffle([...placeable]);
  for (let count = tape.below(size.maxOverlapPairs + 1); count > 0; count -= 1) {
    const pair = overlappingPair(
      pool.filter(({ entity }) => !used.has(entity.key)),
      racks,
      tape,
    );
    if (pair === undefined) {
      break;
    }
    for (const entry of pair) {
      labeled.push(entry);
      if (entry.entityKey !== undefined) {
        used.add(entry.entityKey);
      }
    }
  }
  for (const item of pool) {
    if (used.has(item.entity.key)) {
      continue;
    }
    const label = tape.pick(ENTITY_LABEL_CHOICES);
    if (label === "none") {
      continue;
    }
    const placed = placeEntry(label, item, racks, tape);
    if (placed !== undefined) {
      used.add(item.entity.key);
      labeled.push(labeledEntry(label, item, placed.rack, placed.firstSlot));
    }
  }
  const taken = providerIdsOf(inventory);
  for (let index = 1, count = tape.below(size.maxMissingEntries + 1); index <= count; index += 1) {
    const providerId = freshName(`absent-entity-${index}`, (name) => taken.has(name));
    const entry = missingEntry(providerId, registry, racks, tape);
    if (entry !== undefined) {
      labeled.push(entry);
    }
  }
  tape.shuffle(labeled);

  const layoutDefinition: LayoutDefinition = {
    connectionId: inventory.connectionId,
    regionName,
    ...optionsPart,
    rows,
    racks: racks.map(({ rack }) => rack),
    entries: labeled.map(({ entry }) => entry),
  };
  const ignored = ignoredDefinitions(layoutDefinition, inEffectOptions.racksPerRow, tape);
  return {
    layoutDefinition,
    entries: labeled,
    inEffectOptions,
    outOfRangeOptions: set.outOfRange,
    ignored,
    layoutDefinitions: [layoutDefinition, ...ignored.map((item) => item.layoutDefinition)],
  };
}

/** A Racks_Per_Row other than `value`: in its allowed range mostly, at times outside it. */
function otherRacksPerRow(value: number, tape: Tape): number {
  if (tape.chance(1, 4)) {
    return tape.pick(BAD_RACKS_PER_ROW);
  }
  const { min, max } = CORE_SETTING_RANGES.racksPerRow;
  const other = tape.between(min, max - 1);
  return other >= value ? other + 1 : other;
}

/**
 * The Layout_Definitions after the one in effect that the mapping ignores: at times one of another
 * Cloud_Connection for the same Region with the same Rows, Racks, and entries, and at times one more
 * of the same Data_Hall without Rows, whose Racks_Per_Row differs from the one in effect.
 */
function ignoredDefinitions(
  inEffect: LayoutDefinition,
  racksPerRow: number,
  tape: Tape,
): IgnoredLayoutDefinition[] {
  const ignored: IgnoredLayoutDefinition[] = [];
  if (tape.chance(1, 3)) {
    ignored.push({
      label: "shadowed",
      layoutDefinition: {
        connectionId: inEffect.connectionId,
        regionName: inEffect.regionName,
        options: { racksPerRow: otherRacksPerRow(racksPerRow, tape) },
        rows: [],
        racks: [],
        entries: [],
      },
    });
  }
  if (tape.chance(1, 3)) {
    ignored.push({
      label: "other-connection",
      layoutDefinition: {
        ...inEffect,
        connectionId: `${inEffect.connectionId}-other` as ConnectionId,
        options: { ...inEffect.options, racksPerRow: otherRacksPerRow(racksPerRow, tape) },
      },
    });
  }
  tape.shuffle(ignored);
  return ignored;
}

/**
 * A Layout_Definition of one Data_Hall of the Inventory with valid and labeled invalid entries and,
 * at times, option values, some outside their allowed range. The file header describes the entries.
 */
export function arbLayoutDefinition(
  params: LayoutDefinitionParams,
): fc.Arbitrary<LayoutDefinitionCase> {
  const size = sizeOf(params.size);
  return tapeArb.map((values) => buildLayoutDefinition(params, size, new Tape(values)));
}

// ---------------------------------------------------------------------------------------------
// The whole input
// ---------------------------------------------------------------------------------------------

/**
 * The whole input of one mapping: a current state with a Previous_Layout from earlier mappings with
 * `mapper` or hand-built, and, two times in three, a Layout_Definition of one of its Data_Halls.
 */
export function arbLayoutInput(options: LayoutInputOptions = {}): fc.Arbitrary<LayoutInputCase> {
  const { mapper, layoutDefinition = true, ...previousOptions } = options;
  const previousArb =
    mapper === undefined
      ? arbHandBuiltPreviousLayout(previousOptions)
      : arbPreviousLayout(mapper, previousOptions);
  return previousArb.chain((previous) => {
    const definitionArb: fc.Arbitrary<LayoutDefinitionCase | undefined> = layoutDefinition
      ? fc.oneof(
          { arbitrary: fc.constant(undefined), weight: 1 },
          {
            arbitrary: arbLayoutDefinition({
              inventory: previous.input.inventory,
              registry: previous.registry,
              options: previous.input.options,
              ...(previousOptions.size !== undefined ? { size: previousOptions.size } : {}),
            }),
            weight: 2,
          },
        )
      : fc.constant(undefined);
    return definitionArb.map(
      (definition): LayoutInputCase => ({
        registry: previous.registry,
        input: {
          ...previous.input,
          layoutDefinitions: definition?.layoutDefinitions ?? [],
        },
        previous,
        definition,
      }),
    );
  });
}
