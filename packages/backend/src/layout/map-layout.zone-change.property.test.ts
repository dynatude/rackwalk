// Feature: hall-model, Property 13: Availability_Zone change relocates Equipment.
// For all entities whose Availability_Zone differs between the Previous_Layout's placement and the
// current Inventory, the entity's Equipment in the produced Layout is placed in a Rack of the
// correct Rack_Kind within one of the entity's new allowed Rows.
//
// **Validates: Requirements 3.14**
//
// (tasks.md, task 6.10; design.md, "Layout_Mapper (pure)" and design choice 10; the allowed Rows of
// the hall-model Introduction; the exceptions of Req 3.21 and 3.23 and of administration
// Requirement 3, criterion 27.)
//
// Cases. Each case is one input of `arbLayoutInput` (task 6.4), with larger Inventories and
// hand-built Layouts than its defaults (`SIZE`): a Previous_Layout from earlier mappings with
// `mapLayout` or hand-built, and, in about one case in three, a Layout_Definition of one Data_Hall.
// Between the last earlier state and the current Inventory, entities move to another
// Availability_Zone of their Region, to `"none"` (Extension entities only), or to a new
// Availability_Zone, and Availability_Zones without entities stop being reported. The registries
// are the fixture registry, a registry of `arbInventoryRegistry`, and this test's
// `TWO_RACK_KINDS_REGISTRY`. In the fixture registry and in the generated declaration sets each
// Equipment_Kind has one Rack_Kind, so there "a Rack of the same Rack_Kind" and "a Rack whose
// Rack_Kind lists the Equipment_Kind" are the same. `TWO_RACK_KINDS_REGISTRY` enables one test-only
// Extension, the Compute_Extension disabled, with two Equipment_Kinds, one of each row placement of
// design choice 10, that two Rack_Kinds hold. A hand-built Previous_Layout puts them in Racks of
// either Rack_Kind, so the mapper must keep the Rack_Kind when it moves them, and a Rack of the
// Rack_Kind that a new Rack would have does not do.
//
// The tracked entities are those of `changes.zoneChanged`, whose `availabilityZone` differs between
// the last earlier state and the current Inventory, and those that the Previous_Layout places in a
// Row outside their allowed Rows under the current Inventory (Req 3.14). The test works out the
// second list with its own oracle and checks that it equals the arbitrary's `changes.outOfZone`.
//
// The oracle reads the allowed Rows from the requirements text, as the Property 10 test does, not
// from allowed-rows.ts, and reads each entity's Equipment_Kind, its row placement, and the Rack_Kinds
// from the enabled Extension_Declarations themselves: the Rows of the entity's Availability_Zone
// (Req 3.4, 3.5, 3.26); for an Extension entity of no single Availability_Zone, the Rows of the
// Data_Hall's Availability_Zones where its Equipment_Kind declares `rows-of-availability-zones`
// (Req 3.27), else the Rows of no Availability_Zone (Req 3.28). It adopts the choices that
// allowed-rows.ts records where the requirements are silent: the Data_Hall's Availability_Zones are
// those that the Inventory lists for its Region, `rows-of-availability-zones` Equipment of a
// Data_Hall without Availability_Zones takes the Rows of none, and an absent `availabilityZone`
// counts as `"none"`.
//
// For each tracked entity the test checks that
// (a) its Equipment is placed exactly once, in the Data_Hall of its Region, with its Equipment_Kind;
// (b) in a Rack whose Rack_Kind lists its Equipment_Kind;
// (c) in a Row that the oracle allows under its current Availability_Zone, judged with the Row's
//     Availability_Zone in the produced Layout.
// Where the Previous_Layout places the entity, its old Row's Availability_Zone in effect is that of
// the Previous_Layout, or the listed one where the Layout_Definition lists a Row at the old Row's
// position that stands in the Layout (map-layout.ts header: such a Row is the old Row with the
// listed Availability_Zone). Then:
// (d) Where the old Row is outside the entity's allowed Rows, the Equipment is no longer in that Row
//     (Req 3.14), and its Rack has the Rack_Kind of its previous Rack, unless the Previous_Layout is
//     disregarded for it: an applied (`valid`) Layout_Definition entry places it (Req 3.21), its
//     previous Rack's Rack_Kind is not available, as Host_Rack while `hostsAbsent` is set
//     (Req 3.35), its previous Rack's position exceeds the Racks_Per_Row in effect or its Rack_Slots
//     pass the number in effect (Req 3.23), or a listed Rack of another Rack_Kind that stands in the
//     Layout replaces its previous Rack (administration Req 3.27). Where one of these applies, (b)
//     is what remains of the Rack_Kind rule.
// (e) Where the zone changed and the old Row stays an allowed Row, as for `rows-of-availability-zones`
//     Equipment that moves between an Availability_Zone and `"none"`, Req 3.14 does not require a
//     move, and the test does not require one. In a Data_Hall without a Layout_Definition, where
//     Req 3.23 does not apply, the Equipment keeps its Data_Hall, Row, Rack, and Rack_Slots
//     (Req 3.12), so the mapper does not move what Req 3.14 leaves in place.
// Counters at the end show that the cases held many zone changes and that each branch occurred.
import {
  COMPUTE_KINDS,
  type DataHall,
  type Entity,
  type EntityKey,
  type ExtensionModule,
  type FeatureId,
  type KindName,
  type Layout,
  type LayoutDefinition,
  type LayoutDefinitionRack,
  type LayoutDefinitionRow,
  type LayoutOptions,
  type RackPosition,
  type Row,
  type RowPlacement,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbInventoryRegistry, FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import {
  arbLayoutInput,
  type LayoutArbSize,
  type LayoutDefinitionCase,
  type LayoutInputCase,
  type PlacedEquipment,
  placementsIn,
} from "../../test/support/arb/layout.js";
import { dataHallId } from "../core/keys.js";
import { COMPUTE_EXTENSION_NAME, computeExtension } from "../extensions/compute.js";
import {
  buildExtensionRegistry,
  type ExtensionRegistry,
  type ResolvedDeclaration,
} from "../extensions/registry.js";
import { mapLayout } from "./map-layout.js";

// ---------------------------------------------------------------------------------------------
// A registry whose Equipment_Kinds two Rack_Kinds hold
// ---------------------------------------------------------------------------------------------

const TWO_RACK_KINDS_EXTENSION = "Zone_Change_Test";

function kindName(name: string): KindName {
  return name as KindName;
}

const TWO_RACK_KINDS = {
  /** An entity kind whose Equipment takes the default row placement. */
  device: kindName("Zone_Change_Device"),
  deviceUnit: kindName("Zone_Change_Device_Unit"),
  /** An entity kind whose Equipment declares `rows-of-availability-zones`, 2 Rack_Slots high. */
  shelf: kindName("Zone_Change_Shelf"),
  shelfUnit: kindName("Zone_Change_Shelf_Unit"),
  /** Stands first, so a new Rack for either Equipment_Kind has this Rack_Kind. */
  rackA: kindName("Zone_Change_Rack_A"),
  /** States no position, so it stands last. */
  rackB: kindName("Zone_Change_Rack_B"),
} as const;

/** An Extension module of data only: no Health_Rules, no simulation, no Provider_Support. */
const twoRackKindsExtension: ExtensionModule = {
  declaration: {
    name: TWO_RACK_KINDS_EXTENSION,
    enabledByDefault: false,
    entityKinds: [
      { name: TWO_RACK_KINDS.device, fields: [], healthSignals: [] },
      { name: TWO_RACK_KINDS.shelf, fields: [], healthSignals: [] },
    ],
    equipmentKinds: [
      {
        name: TWO_RACK_KINDS.deviceUnit,
        entityKind: TWO_RACK_KINDS.device,
        height: 1,
        rackKinds: [TWO_RACK_KINDS.rackA, TWO_RACK_KINDS.rackB],
        appearanceId: "zone-change-device",
      },
      {
        name: TWO_RACK_KINDS.shelfUnit,
        entityKind: TWO_RACK_KINDS.shelf,
        height: 2,
        rackKinds: [TWO_RACK_KINDS.rackA, TWO_RACK_KINDS.rackB],
        appearanceId: "zone-change-shelf",
        rowPlacement: "rows-of-availability-zones",
      },
    ],
    rackKinds: [
      {
        name: TWO_RACK_KINDS.rackA,
        declaredSlotCount: 8,
        equipmentKinds: [TWO_RACK_KINDS.deviceUnit, TWO_RACK_KINDS.shelfUnit],
        position: "first",
        overviewAppearanceId: "zone-change-rack-a",
      },
      {
        name: TWO_RACK_KINDS.rackB,
        declaredSlotCount: 8,
        equipmentKinds: [TWO_RACK_KINDS.deviceUnit, TWO_RACK_KINDS.shelfUnit],
        overviewAppearanceId: "zone-change-rack-b",
      },
    ],
    componentKinds: [],
    linkKinds: [],
    associationKinds: [],
    healthRules: [],
    settings: [],
    operations: [],
    capabilityFeatures: [
      {
        id: "zone-change-devices" as FeatureId,
        kinds: [TWO_RACK_KINDS.device, TWO_RACK_KINDS.shelf],
        operations: [],
      },
    ],
    topologyEntries: [],
  },
  conditions: {},
  providerSupports: {},
};

function twoRackKindsRegistry(): ExtensionRegistry {
  const result = buildExtensionRegistry(
    {
      extensions: {
        [COMPUTE_EXTENSION_NAME]: { enabled: false },
        [TWO_RACK_KINDS_EXTENSION]: { enabled: true },
      },
    },
    [computeExtension, twoRackKindsExtension],
  );
  if (!result.ok) {
    throw new Error(
      `The registry of the test: ${result.faults.map(({ message }) => message).join("; ")}`,
    );
  }
  return result.registry;
}

/**
 * The Extension above alone, the Compute_Extension disabled, so that every Rack of a hand-built
 * Previous_Layout has one of its two Rack_Kinds and Racks of either Rack_Kind are frequent.
 */
const TWO_RACK_KINDS_REGISTRY = twoRackKindsRegistry();

// ---------------------------------------------------------------------------------------------
// The oracle
// ---------------------------------------------------------------------------------------------

/** The value of `availabilityZone` for an entity that belongs to no single Availability_Zone. */
const NO_ZONE = "none";

/** The row placement of an Equipment_Kind that declares none (design choice 10). */
const NO_ROWS_DECLARED: RowPlacement = "rows-without-availability-zone";

/** The rank of a declared Rack position among the new Racks of a Row (Req 3.32, 3.33). */
const POSITION_RANK: Readonly<Record<RackPosition, number>> = { first: 0, middle: 1, last: 2 };

/** An entity kind's Equipment_Kind as an Extension_Declaration declares it. */
interface DeclaredEquipment {
  readonly name: KindName;
  readonly rowPlacement: RowPlacement;
  /** The Rack_Kinds that the Equipment_Kind lists and that list it (Req 9.5). */
  readonly rackKinds: readonly KindName[];
}

/** A Rack_Kind as an Extension_Declaration declares it. */
interface DeclaredRackKind {
  readonly equipmentKinds: ReadonlySet<KindName>;
  /** The rank of its declared position; `last` where it states none (Req 3.33). */
  readonly rank: number;
}

interface DeclaredKinds {
  /** The Equipment_Kind of each entity kind. */
  readonly equipmentOf: ReadonlyMap<KindName, DeclaredEquipment>;
  readonly rackKinds: ReadonlyMap<KindName, DeclaredRackKind>;
}

function declaredKindsOf(declarations: readonly ResolvedDeclaration[]): DeclaredKinds {
  const rackKinds = new Map<KindName, DeclaredRackKind>();
  for (const { declaration } of declarations) {
    for (const rack of declaration.rackKinds) {
      rackKinds.set(rack.name, {
        equipmentKinds: new Set(rack.equipmentKinds),
        rank: POSITION_RANK[rack.position ?? "last"],
      });
    }
  }
  const equipmentOf = new Map<KindName, DeclaredEquipment>();
  for (const { declaration } of declarations) {
    for (const equipment of declaration.equipmentKinds) {
      equipmentOf.set(equipment.entityKind, {
        name: equipment.name,
        rowPlacement: equipment.rowPlacement ?? NO_ROWS_DECLARED,
        rackKinds: equipment.rackKinds.filter(
          (rack) => rackKinds.get(rack)?.equipmentKinds.has(equipment.name) === true,
        ),
      });
    }
  }
  return { equipmentOf, rackKinds };
}

/** The criterion of Requirement 3 that gives an entity's allowed Rows. */
type Criterion = "3.4" | "3.5" | "3.26" | "3.27" | "3.28";

type ExpectedRule =
  /** The Rows assigned to the entity's Availability_Zone: Hosts, VMs, and zoned Extension entities. */
  | { readonly criterion: "3.4" | "3.5" | "3.26"; readonly availabilityZone: string }
  /** The Rows of the Data_Hall's Availability_Zones, or of none where the Data_Hall has none. */
  | { readonly criterion: "3.27"; readonly hallZones: ReadonlySet<string> }
  /** The Rows that hold no Availability_Zone. */
  | { readonly criterion: "3.28" };

/** The Availability_Zones that the Inventory lists for the Region (Req 2.10). */
function hallZonesOf(
  availabilityZones: readonly { readonly name: string; readonly region: string }[],
  regionName: string,
): Set<string> {
  return new Set(
    availabilityZones.filter(({ region }) => region === regionName).map(({ name }) => name),
  );
}

function expectedRule(
  entity: Entity,
  equipment: DeclaredEquipment,
  hallZones: ReadonlySet<string>,
): ExpectedRule {
  const zone = entity.availabilityZone;
  if (zone !== undefined && zone !== NO_ZONE) {
    const criterion =
      entity.kind === COMPUTE_KINDS.host
        ? "3.4"
        : entity.kind === COMPUTE_KINDS.vm
          ? "3.5"
          : "3.26";
    return { criterion, availabilityZone: zone };
  }
  return equipment.rowPlacement === "rows-of-availability-zones"
    ? { criterion: "3.27", hallZones }
    : { criterion: "3.28" };
}

function oracleAllows(rule: ExpectedRule, row: Pick<Row, "availabilityZone">): boolean {
  switch (rule.criterion) {
    case "3.4":
    case "3.5":
    case "3.26":
      return row.availabilityZone === rule.availabilityZone;
    case "3.27":
      return rule.hallZones.size === 0
        ? row.availabilityZone === null
        : row.availabilityZone !== null && rule.hallZones.has(row.availabilityZone);
    case "3.28":
      return row.availabilityZone === null;
  }
}

function describeRule(rule: ExpectedRule): string {
  switch (rule.criterion) {
    case "3.4":
    case "3.5":
    case "3.26":
      return `a Row of Availability_Zone ${rule.availabilityZone}`;
    case "3.27":
      return rule.hallZones.size === 0
        ? "a Row of no Availability_Zone, the Data_Hall having none"
        : `a Row of one of ${[...rule.hallZones].sort().join(", ")}`;
    case "3.28":
      return "a Row of no Availability_Zone";
  }
}

function zoneText(availabilityZone: string | null | undefined): string {
  return availabilityZone === null || availabilityZone === undefined
    ? "no Availability_Zone"
    : `Availability_Zone ${availabilityZone}`;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The Rack_Kind that a new Rack for the Equipment would have: first by position, then by name. */
function newRackKindOf(rackKinds: readonly KindName[], kinds: DeclaredKinds): KindName | undefined {
  const rank = (name: KindName): number => kinds.rackKinds.get(name)?.rank ?? POSITION_RANK.last;
  return [...rackKinds].sort((a, b) => rank(a) - rank(b) || compareCodeUnits(a, b))[0];
}

/** The number of Rack_Slots in effect for the Rack_Kind under the options (Req 3.22, 3.29). */
function slotCountOf(
  options: LayoutOptions,
  rackKind: KindName,
  registry: ExtensionRegistry,
): number | undefined {
  if (rackKind === COMPUTE_KINDS.hostRack) {
    return options.hostSlotsPerRack;
  }
  if (rackKind === COMPUTE_KINDS.vmRack) {
    return options.vmSlotsPerRack;
  }
  return Object.hasOwn(options.rackKindSlots, rackKind)
    ? options.rackKindSlots[rackKind]
    : registry.rackKindSlots(rackKind);
}

// ---------------------------------------------------------------------------------------------
// The Layout_Definition of a Data_Hall
// ---------------------------------------------------------------------------------------------

/** The Layout_Definition case of the input where its Layout_Definition names the Data_Hall. */
function definitionOf(c: LayoutInputCase, hall: DataHall): LayoutDefinitionCase | undefined {
  const definition = c.definition;
  if (definition === undefined) {
    return undefined;
  }
  const { connectionId, regionName } = definition.layoutDefinition;
  return connectionId === c.input.inventory.connectionId &&
    dataHallId(connectionId, regionName) === hall.id
    ? definition
    : undefined;
}

function listedRowAt(
  definition: LayoutDefinition,
  position: number,
): LayoutDefinitionRow | undefined {
  return definition.rows.find((row) => row.position === position);
}

/**
 * The listed Row at the position where it stands in the Layout: it lists no Rack, or one of its
 * listed Racks stands (administration Req 3.26; Req 3.35).
 */
function standingListedRowAt(
  definition: LayoutDefinition,
  position: number,
  stands: (rack: LayoutDefinitionRack) => boolean,
): LayoutDefinitionRow | undefined {
  const row = listedRowAt(definition, position);
  const racks = definition.racks.filter(({ rowPosition }) => rowPosition === position);
  return row !== undefined && (racks.length === 0 || racks.some(stands)) ? row : undefined;
}

function listedRackAt(
  definition: LayoutDefinition,
  rowPosition: number,
  position: number,
): LayoutDefinitionRack | undefined {
  return listedRowAt(definition, rowPosition) === undefined
    ? undefined
    : definition.racks.find(
        (rack) => rack.rowPosition === rowPosition && rack.position === position,
      );
}

// ---------------------------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------------------------

/** Why the Previous_Layout is disregarded for an entity, so that its Rack_Kind may change. */
type Excuse = "entry" | "past-range" | "replaced" | "dropped";

/** What the generated cases held, so that the test can tell that its checks were not vacuous. */
interface Seen {
  /** Entities of `changes.zoneChanged`. */
  zoneChanged: number;
  /** ... that the Previous_Layout places: the entities that Property 13 is about. */
  zoneChangedPlaced: number;
  /** Placed entities whose old Row is outside their allowed Rows, by the criterion of the new rule. */
  readonly mustMove: Record<Criterion, number>;
  /** ... of them whose zone did not change, as when their Availability_Zone stopped being reported. */
  mustMoveWithoutZoneChange: number;
  /** Moves for which the Rack_Kind of the previous Rack was required. */
  sameKindRequired: number;
  /** ... of Equipment that more than one Rack_Kind can hold. */
  sameKindWithChoice: number;
  /** ... from a Rack of another Rack_Kind than a new Rack would have. */
  sameKindNotNewRackKind: number;
  /** Moves for which the Previous_Layout is disregarded. */
  readonly excused: Record<Excuse, number>;
  /** Zone-changed entities whose old Row stays allowed, by the criterion of the new rule. */
  readonly stillAllowed: Record<Criterion, number>;
  /** ... of them checked to keep their Rack_Slots. */
  keptChecked: number;
  /** Entities outside their allowed Rows by the Previous_Layout's Row that a listed Row admits. */
  listedRowAdmits: number;
  /** Tracked entities that the Previous_Layout places in the Data_Hall of a Layout_Definition. */
  inDefinitionHall: number;
  /** Cases with a tracked entity that the Previous_Layout places, by the Previous_Layout's source. */
  readonly sources: Record<LayoutInputCase["previous"]["source"], number>;
  /** Cases of `TWO_RACK_KINDS_REGISTRY` with a move for which the Rack_Kind was required. */
  twoRackKindCases: number;
}

function criterionCounts(): Record<Criterion, number> {
  return { "3.4": 0, "3.5": 0, "3.26": 0, "3.27": 0, "3.28": 0 };
}

function newSeen(): Seen {
  return {
    zoneChanged: 0,
    zoneChangedPlaced: 0,
    mustMove: criterionCounts(),
    mustMoveWithoutZoneChange: 0,
    sameKindRequired: 0,
    sameKindWithChoice: 0,
    sameKindNotNewRackKind: 0,
    excused: { entry: 0, "past-range": 0, replaced: 0, dropped: 0 },
    stillAllowed: criterionCounts(),
    keptChecked: 0,
    listedRowAdmits: 0,
    inDefinitionHall: 0,
    sources: { mapper: 0, "hand-built": 0 },
    twoRackKindCases: 0,
  };
}

function placementText(item: PlacedEquipment): string {
  return (
    `Rack ${item.rack.id} (${item.rack.rackKind}) Rack_Slot ${item.placement.firstSlot} of ` +
    `Row ${item.row.id} (${zoneText(item.row.availabilityZone)})`
  );
}

/** The violations of Property 13 in the Layout that `mapLayout` gave for the case. */
function zoneChangeViolations(c: LayoutInputCase, layout: Layout, seen: Seen): string[] {
  const { registry, input } = c;
  const kinds = declaredKindsOf(input.declarations);
  const isAvailable = (rackKind: KindName): boolean =>
    kinds.rackKinds.has(rackKind) && !(input.hostsAbsent && rackKind === COMPUTE_KINDS.hostRack);

  // The first entity of a repeated key, as the mapper maps it.
  const current = new Map<EntityKey, Entity>();
  for (const entity of input.inventory.entities) {
    if (!current.has(entity.key)) {
      current.set(entity.key, entity);
    }
  }
  const produced = new Map<EntityKey, PlacedEquipment[]>();
  for (const item of placementsIn(layout)) {
    const list = produced.get(item.placement.entityKey);
    if (list === undefined) {
      produced.set(item.placement.entityKey, [item]);
    } else {
      list.push(item);
    }
  }
  const previous = new Map<EntityKey, PlacedEquipment>();
  for (const item of placementsIn(input.previousLayout)) {
    if (!previous.has(item.placement.entityKey)) {
      previous.set(item.placement.entityKey, item);
    }
  }
  const zonesOf = (regionName: string): Set<string> =>
    hallZonesOf(input.inventory.availabilityZones, regionName);

  const violations: string[] = [];

  // The entities that the Previous_Layout places outside their allowed Rows (Req 3.14), by the
  // oracle, must be those that the arbitrary lists.
  const outOfZone: EntityKey[] = [];
  for (const [key, before] of previous) {
    const entity = current.get(key);
    const equipment = entity === undefined ? undefined : kinds.equipmentOf.get(entity.kind);
    if (entity === undefined || equipment === undefined) {
      continue;
    }
    const rule = expectedRule(entity, equipment, zonesOf(entity.region));
    if (entity.region !== before.dataHall.regionName || !oracleAllows(rule, before.row)) {
      outOfZone.push(key);
    }
  }
  outOfZone.sort(compareCodeUnits);
  const listed = c.previous.changes.outOfZone;
  if (outOfZone.join("\n") !== listed.join("\n")) {
    violations.push(
      `changes.outOfZone lists ${JSON.stringify(listed)}, the oracle gives ` +
        JSON.stringify(outOfZone),
    );
  }

  const zoneChanged = new Set(c.previous.changes.zoneChanged);
  seen.zoneChanged += zoneChanged.size;
  const tracked = [...new Set([...zoneChanged, ...outOfZone])].sort(compareCodeUnits);
  let placedTracked = false;
  let sameKindRequired = false;

  for (const key of tracked) {
    const entity = current.get(key);
    const equipment = entity === undefined ? undefined : kinds.equipmentOf.get(entity.kind);
    if (entity === undefined || equipment === undefined) {
      violations.push(`${key}: tracked, but no entity with Equipment of the current Inventory`);
      continue;
    }
    const rule = expectedRule(entity, equipment, zonesOf(entity.region));
    const usable = equipment.rackKinds.filter(isAvailable);
    const placements = produced.get(key) ?? [];
    const what = `${key} (${entity.kind} of ${zoneText(entity.availabilityZone)})`;

    // (a) Placed exactly once, in the Data_Hall of its Region, with its Equipment_Kind.
    if (usable.length === 0) {
      // No Rack_Kind can hold it, as Host_Servers while `hostsAbsent` is set (Req 3.35).
      if (placements.length > 0) {
        violations.push(`${what}: placed though no Rack_Kind that can hold it is available`);
      }
      continue;
    }
    const [now, ...more] = placements;
    if (now === undefined || more.length > 0) {
      violations.push(`${what}: placed ${placements.length} times, not once (Req 3.10)`);
      continue;
    }
    if (now.dataHall.regionName !== entity.region) {
      violations.push(`${what}: placed in the Data_Hall of Region ${now.dataHall.regionName}`);
    }
    if (now.placement.equipmentKind !== equipment.name) {
      violations.push(`${what}: placed as ${now.placement.equipmentKind}, not ${equipment.name}`);
    }
    // (b) In a Rack whose Rack_Kind lists its Equipment_Kind.
    if (kinds.rackKinds.get(now.rack.rackKind)?.equipmentKinds.has(equipment.name) !== true) {
      violations.push(
        `${what}: in ${placementText(now)}, whose Rack_Kind does not list ${equipment.name}`,
      );
    }
    // (c) In one of its allowed Rows under its current Availability_Zone.
    if (!oracleAllows(rule, now.row)) {
      violations.push(
        `${what}: in ${placementText(now)}, outside its allowed Rows; it belongs in ` +
          `${describeRule(rule)} (Req ${rule.criterion}, 3.14)`,
      );
    }

    const before = previous.get(key);
    if (before === undefined) {
      continue;
    }
    placedTracked = true;
    const changed = zoneChanged.has(key);
    if (changed) {
      seen.zoneChangedPlaced += 1;
    }
    const definition = definitionOf(c, before.dataHall);
    if (definition !== undefined) {
      seen.inDefinitionHall += 1;
    }
    const options = definition?.inEffectOptions ?? input.options;
    const stands = (rack: LayoutDefinitionRack): boolean =>
      isAvailable(rack.rackKind) && rack.position <= options.racksPerRow;
    const listedRow =
      definition === undefined
        ? undefined
        : standingListedRowAt(definition.layoutDefinition, before.row.position, stands);
    const oldZone =
      listedRow === undefined ? before.row.availabilityZone : listedRow.availabilityZone;
    const slotCount = slotCountOf(options, before.rack.rackKind, registry);
    const lastSlot = before.placement.firstSlot + before.placement.slotSpan - 1;
    const inRange =
      before.rack.position <= options.racksPerRow &&
      slotCount !== undefined &&
      lastSlot <= slotCount;
    const was = `${what}, previously in ${placementText(before)}`;

    if (
      before.dataHall.regionName !== entity.region ||
      !oracleAllows(rule, { availabilityZone: oldZone })
    ) {
      // (d) The Equipment leaves the old Row for a Rack of the same Rack_Kind (Req 3.14).
      seen.mustMove[rule.criterion] += 1;
      if (!changed) {
        seen.mustMoveWithoutZoneChange += 1;
      }
      if (now.dataHall.id === before.dataHall.id && now.row.id === before.row.id) {
        violations.push(`${was}: still in that Row, now ${placementText(now)} (Req 3.14)`);
      }
      let excuse: Excuse | undefined;
      if (
        definition?.entries.some(({ label, entityKey }) => label === "valid" && entityKey === key)
      ) {
        excuse = "entry";
      } else if (!isAvailable(before.rack.rackKind)) {
        excuse = "dropped";
      } else if (!inRange) {
        excuse = "past-range";
      } else if (definition !== undefined) {
        const listedRack = listedRackAt(
          definition.layoutDefinition,
          before.row.position,
          before.rack.position,
        );
        if (
          listedRack !== undefined &&
          stands(listedRack) &&
          listedRack.rackKind !== before.rack.rackKind
        ) {
          excuse = "replaced";
        }
      }
      if (excuse !== undefined) {
        seen.excused[excuse] += 1;
        continue;
      }
      sameKindRequired = true;
      seen.sameKindRequired += 1;
      if (usable.length > 1) {
        seen.sameKindWithChoice += 1;
      }
      if (before.rack.rackKind !== newRackKindOf(usable, kinds)) {
        seen.sameKindNotNewRackKind += 1;
      }
      if (now.rack.rackKind !== before.rack.rackKind) {
        violations.push(
          `${was}: moved to ${placementText(now)}, not to a Rack of ${before.rack.rackKind} ` +
            "(Req 3.14)",
        );
      }
    } else if (changed) {
      // (e) The zone changed, and the old Row stays allowed: no move is required.
      seen.stillAllowed[rule.criterion] += 1;
      if (definition === undefined && isAvailable(before.rack.rackKind) && inRange) {
        seen.keptChecked += 1;
        if (
          now.dataHall.id !== before.dataHall.id ||
          now.row.id !== before.row.id ||
          now.rack.id !== before.rack.id ||
          // A Rack whose Rack_Slot count changed is re-placed within itself once (hall-polish
          // Req 24.5, 40.3), so only an unchanged count keeps the Rack_Slots.
          (before.rack.slotCount === slotCount &&
            now.placement.firstSlot !== before.placement.firstSlot)
        ) {
          violations.push(
            `${was}, an allowed Row still: moved to ${placementText(now)} (Req 3.12, 3.14)`,
          );
        }
      }
    } else {
      // Outside its allowed Rows by the Previous_Layout's Row, which a listed Row now admits.
      seen.listedRowAdmits += 1;
    }
  }

  if (placedTracked) {
    seen.sources[c.previous.source] += 1;
  }
  if (sameKindRequired && registry === TWO_RACK_KINDS_REGISTRY) {
    seen.twoRackKindCases += 1;
  }
  return violations;
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

const NUM_RUNS = 400;

/**
 * Each case maps up to four times. The test takes about a second alone and several times that
 * while `npm test` runs every test file in parallel, which can pass Vitest's default of 5 seconds.
 */
const TEST_TIMEOUT_MS = 60_000;

/**
 * Larger Inventories than the defaults and up to three earlier mappings, so that each case holds
 * several entities with Equipment that change their Availability_Zone: `arbLayoutInput` moves each
 * one with a chance of one in eight from one state to the next.
 */
const SIZE: Partial<LayoutArbSize> = {
  inventory: {
    maxRegions: 2,
    maxZonesPerRegion: 3,
    maxHostsPerZone: 6,
    maxVmsPerZone: 10,
    maxEntitiesPerKind: 10,
  },
  maxEarlierMappings: 3,
  maxRowsPerZone: 3,
  maxRacksPerRow: 6,
};

/**
 * The input of one mapping: a Previous_Layout from earlier mappings with `mapLayout` or hand-built,
 * and a Layout_Definition in about one case in three (`arbLayoutInput` gives one two times in three
 * where it may). The fixture registry and the registries of `arbInventoryRegistry` take both
 * sources alike. `TWO_RACK_KINDS_REGISTRY` takes a hand-built Previous_Layout seven times in eight,
 * because only a hand-built one holds Racks of the Rack_Kind that a new Rack would not have: the
 * mapper gives every new Rack the first of the Rack_Kinds that can hold the Equipment.
 */
const arbCase: fc.Arbitrary<LayoutInputCase> = fc
  .record({
    registry: fc.oneof(
      { arbitrary: fc.constant(FIXTURE_REGISTRY), weight: 3 },
      { arbitrary: fc.constant(TWO_RACK_KINDS_REGISTRY), weight: 2 },
      { arbitrary: arbInventoryRegistry, weight: 1 },
    ),
    source: fc.nat({ max: 7 }),
    mayDefine: fc.boolean(),
  })
  .chain(({ registry, source, mayDefine }) => {
    const fromMapper = registry === TWO_RACK_KINDS_REGISTRY ? source === 0 : source < 4;
    return arbLayoutInput({
      registry,
      size: SIZE,
      layoutDefinition: mayDefine,
      ...(fromMapper ? { mapper: mapLayout } : {}),
    });
  });

describe("Feature: hall-model, Property 13: Availability_Zone change relocates Equipment", () => {
  it(
    "moves the Equipment of an entity whose Availability_Zone changed out of a Row that is no longer allowed into a Rack of the same Rack_Kind in one of its allowed Rows",
    () => {
      const seen = newSeen();
      fc.assert(
        fc.property(arbCase, (c) => {
          const { layout } = mapLayout(c.input);
          expect(zoneChangeViolations(c, layout, seen)).toEqual([]);
        }),
        { numRuns: NUM_RUNS },
      );

      // The cases held many zone changes. A run of 400 cases gives about 300 zone changes of
      // placed Equipment and about 250 moves that had to keep the Rack_Kind, so a quarter of the
      // number of runs is far below what a run gives.
      expect(seen.zoneChanged, "zone changes").toBeGreaterThanOrEqual(NUM_RUNS / 2);
      expect(seen.zoneChangedPlaced, "zone changes of placed Equipment").toBeGreaterThanOrEqual(
        NUM_RUNS / 4,
      );
      expect(seen.sameKindRequired, "moves that had to keep the Rack_Kind").toBeGreaterThanOrEqual(
        NUM_RUNS / 4,
      );
      // Each rule of the allowed Rows, and each branch of the checks, occurred.
      expect(seen.mustMove["3.4"], "Host_Servers that had to move").toBeGreaterThan(0);
      expect(seen.mustMove["3.5"], "VM_Servers that had to move").toBeGreaterThan(0);
      expect(seen.mustMove["3.26"], "zoned Extension Equipment that had to move").toBeGreaterThan(
        0,
      );
      expect(
        seen.mustMove["3.27"],
        "rows-of-availability-zones Equipment that had to move",
      ).toBeGreaterThan(0);
      expect(seen.mustMove["3.28"], "Equipment of no zone that had to move").toBeGreaterThan(0);
      expect(
        seen.mustMoveWithoutZoneChange,
        "Equipment out of its allowed Rows without a zone change",
      ).toBeGreaterThan(0);
      expect(seen.sameKindWithChoice, "moves with a choice of Rack_Kinds").toBeGreaterThan(0);
      expect(
        seen.sameKindNotNewRackKind,
        "moves from a Rack_Kind that a new Rack would not have",
      ).toBeGreaterThan(0);
      expect(seen.excused.entry, "moves that a Layout_Definition entry places").toBeGreaterThan(0);
      expect(seen.excused["past-range"], "moves from past the ranges in effect").toBeGreaterThan(0);
      expect(
        seen.stillAllowed["3.27"],
        "zone changes of rows-of-availability-zones Equipment within its allowed Rows",
      ).toBeGreaterThan(0);
      expect(seen.keptChecked, "zone changes checked to keep their Rack_Slots").toBeGreaterThan(0);
      expect(seen.inDefinitionHall, "tracked Equipment under a Layout_Definition").toBeGreaterThan(
        0,
      );
      expect(seen.sources.mapper, "Previous_Layouts from earlier mappings").toBeGreaterThan(0);
      expect(seen.sources["hand-built"], "hand-built Previous_Layouts").toBeGreaterThan(0);
      expect(seen.twoRackKindCases, "cases of the registry with two Rack_Kinds").toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
