// Feature: hall-model, Property 12: Layout stability under non-structural change.
// For all Inventories and Previous_Layouts, the Equipment of every entity that the Previous_Layout
// holds in one of the entity's allowed Rows keeps the Rack_Slots it occupies in the
// Previous_Layout, and every existing Rack and Row keeps its position, except where a
// Layout_Definition entry, a shrunk slot or Rack range, or a Layout_Definition's Rack replacement
// overrides the placement; in particular a change only to a Hosting_Association, another
// relationship, a Link, a Power_State, or a Health_Signal moves no Equipment.
//
// **Validates: Requirements 3.12, 3.13, 3.30**
//
// (tasks.md, task 6.9; design.md, "Layout_Mapper (pure)" and design choice 5; the exceptions of
// Req 3.21 and 3.23 and of administration Requirement 3, criteria 27 and 28.)
//
// Both properties run over the inputs of `arbLayoutInput` (task 6.4): a Previous_Layout from
// earlier mappings with `mapLayout` or hand-built, two times in three a Layout_Definition of one
// Data_Hall, mostly with the fixture registry and at times with any registry of
// `arbInventoryRegistry`.
//
// 1. Non-structural change (Req 3.13). The test maps the input to the Layout L1, changes the
//    Inventory only in its Hosting_Associations and other pair relationships, its memberships, its
//    Links, the Power_States of its VMs, and the Health_Signals of its entities, Components, and
//    Links, and maps the changed Inventory with L1 as the Previous_Layout and every other input the
//    same. The Layout must equal L1: every placement, and every Row and Rack with its identifier,
//    position, Availability_Zone, Rack_Kind, and number of Rack_Slots. The changes keep the
//    Inventory valid: a Hosting_Association names a Host of the VM's Region and Availability_Zone;
//    a pair relationship has a holder and an other end of the kinds that its Association_Kind
//    allows, never the holder itself, and at most one other end where the Association_Kind says
//    so; a membership names a group entity of its Association_Kind's group entity kind; and a Link
//    connects two different Components of its Link_Kind's Component_Kinds in one Data_Hall. A
//    removed Link leaves the pair relationships that name it, as a removal does (Req 5.7). The test
//    checks that the entities keep their keys, identifiers, kinds, Regions, and Availability_Zones,
//    and the Inventory its Regions and Availability_Zones, before it maps.
// 2. General stability (Req 3.12, 3.30). Over the same inputs, the test works out from the input
//    alone which placements, Racks, and Rows of the Previous_Layout must stay, and checks that
//    they do:
//    - The placement of an entity that the current Inventory holds in the Data_Hall's Region with
//      the same Equipment_Kind and height keeps its Data_Hall, Row, Rack, and Rack_Slots where its
//      Rack has a Rack_Kind that holds the Equipment and that the mapping may have (declared, and
//      not Host_Rack while `hostsAbsent` is set, Req 3.35), lies within the Racks_Per_Row in effect,
//      and holds the Equipment within the number of Rack_Slots in effect (Req 3.23), in an allowed
//      Row of the entity (Req 3.12, 3.14). The exceptions: the Layout_Definition lists, at the
//      Rack's position, a Rack of another Rack_Kind that stands in the Layout (administration
//      Req 3.27), or an applied entry places the entity or takes one of its Rack_Slots (Req 3.21).
//    - A Rack that the mapping may have, within the Racks_Per_Row in effect and not replaced, keeps
//      its identifier, Row, position, and Rack_Kind, unless a Layout_Definition that lists Rows
//      does not list it, so that it goes where it holds no Equipment (administration Req 3.28). Its
//      Row thereby keeps its identifier and position.
//    - Every Row or Rack identifier of the Previous_Layout that the Layout holds still names a Row
//      at the same position, or a Rack at the same position of the same Row with the same Rack_Kind.
//
// Choices where the requirements leave the test a choice:
// - The applied entries are those that `arbLayoutDefinition` labels `valid`. A skipped entry places
//   its entity as if the entry were absent (Req 3.17, 3.31), so it excuses no placement. Property 14
//   (task 6.11) checks the labels against the mapper.
// - A Row that the Layout_Definition lists at the position of a Previous_Layout Row is that Row with
//   the listed Availability_Zone (map-layout.ts header), so the entity's allowed Rows are judged
//   with the listed Availability_Zone, and Equipment that it leaves outside them moves (Req 3.14).
//   This holds only for a listed Row that stands in the Layout: one that lists no Rack, or of whose
//   listed Racks one stands. A listed Row whose listed Racks all stay out of the Layout is left out
//   (administration Req 3.26; Req 3.35), so it changes the Availability_Zone of no Row.
// - The options in effect for the Data_Hall of the Layout_Definition are the case's
//   `inEffectOptions` (Req 3.22).
// - A Data_Hall of a Region that the Inventory no longer lists goes with its Region (Req 3.1). The
//   arbitraries keep every Region, so this exception does not arise from them.
import {
  type AssociationKindDecl,
  COMPUTE_KINDS,
  type Component,
  type DataHall,
  type Entity,
  type EntityKey,
  type EquipmentPlacement,
  type FieldValue,
  type FieldValues,
  type HealthSignal,
  type Inventory,
  type ItemKey,
  type KindName,
  type LayoutDefinition,
  type LayoutDefinitionRack,
  type LayoutDefinitionRow,
  type LayoutOptions,
  type Link,
  type MembershipAssociationKindDecl,
  type PairAssociationKindDecl,
  type PairAssociations,
  type PowerState,
  type Rack,
  type Row,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbInventoryRegistry,
  FIXTURE_REGISTRY,
  TAPE_MAX,
  Tape,
} from "../../test/support/arb/inventory.js";
import {
  arbLayoutInput,
  type LayoutDefinitionCase,
  type LayoutInputCase,
  placementsIn,
} from "../../test/support/arb/layout.js";
import { dataHallId, linkKey } from "../core/keys.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import { dataHallAvailabilityZones, equipmentKindOf, isAllowedRow } from "./allowed-rows.js";
import { mapLayout } from "./map-layout.js";
import { slotCountIn } from "./options.js";

// ---------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------

const NUM_RUNS = 200;

const tapeArb = fc.array(fc.nat({ max: TAPE_MAX }), { maxLength: 256, size: "max" });

/** The fixture registry mostly, which holds Links, memberships, and pair relationships. */
const arbRegistry: fc.Arbitrary<ExtensionRegistry> = fc.oneof(
  { arbitrary: fc.constant(FIXTURE_REGISTRY), weight: 3 },
  { arbitrary: arbInventoryRegistry, weight: 1 },
);

/** The input of a mapping, with a Previous_Layout from earlier mappings or hand-built. */
const arbInput: fc.Arbitrary<LayoutInputCase> = arbRegistry.chain((registry) =>
  fc.oneof(
    { arbitrary: arbLayoutInput({ mapper: mapLayout, registry }), weight: 2 },
    { arbitrary: arbLayoutInput({ registry }), weight: 1 },
  ),
);

// ---------------------------------------------------------------------------------------------
// Non-structural changes
// ---------------------------------------------------------------------------------------------

/** The kinds of change that `changedInventory` makes. */
const NON_STRUCTURAL_CHANGES = [
  "hosting-association",
  "pair-relationship",
  "membership",
  "link",
  "power-state",
  "health-signal",
] as const;

type NonStructuralChange = (typeof NON_STRUCTURAL_CHANGES)[number];

const POWER_STATES: readonly PowerState[] = [
  "Running",
  "Stopped",
  "Suspended",
  "Pending",
  "Unknown",
];

/** String values of Health_Signals, as the default Health_Rules read them or not. */
const STRING_SIGNAL_VALUES: readonly string[] = ["ok", "warning", "fault", "up", "down"];

/** A Hall_Item of the Inventory as the kinds of an Association_Kind name it. */
interface HallItemRef {
  readonly key: ItemKey;
  /** The Equipment_Kind of an entity, or the kind of a Component or Link. */
  readonly hallKind: KindName;
  readonly region: string | undefined;
  readonly availabilityZone: string | undefined;
}

function isPairDecl(decl: AssociationKindDecl): decl is PairAssociationKindDecl {
  return decl.holderKinds !== undefined;
}

function isMembershipDecl(decl: AssociationKindDecl): decl is MembershipAssociationKindDecl {
  return decl.membershipGroupEntityKind !== undefined;
}

function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  const left = [...new Set(a)].sort();
  const right = [...new Set(b)].sort();
  return left.length === right.length && left.every((key, index) => key === right[index]);
}

/** The relationships with the keys of `kind` replaced by `keys`; the kind is left out when empty. */
function withPairs(
  pairs: PairAssociations | undefined,
  kind: KindName,
  keys: readonly ItemKey[],
): PairAssociations {
  const next: PairAssociations = {};
  for (const [name, others] of Object.entries(pairs ?? {})) {
    if (name !== kind) {
      next[name as KindName] = others;
    }
  }
  if (keys.length > 0) {
    next[kind] = [...keys];
  }
  return next;
}

function changedValue(value: FieldValue, tape: Tape): FieldValue {
  if (Array.isArray(value)) {
    return [...value].reverse();
  }
  if (typeof value === "string") {
    return tape.pick(STRING_SIGNAL_VALUES);
  }
  if (typeof value === "number") {
    return tape.between(0, 10_000) / 100;
  }
  return !value;
}

/** New values and receipt times for some Health_Signals, and some no longer reported. */
function changedSignals(signals: readonly HealthSignal[], tape: Tape): HealthSignal[] | undefined {
  if (!tape.chance(1, 3)) {
    return undefined;
  }
  const next: HealthSignal[] = [];
  for (const signal of signals) {
    if (tape.chance(1, 8)) {
      continue;
    }
    next.push(
      tape.chance(1, 2)
        ? {
            ...signal,
            value: changedValue(signal.value, tape),
            reportedAt: signal.reportedAt + tape.between(1, 60_000),
          }
        : signal,
    );
  }
  const changed = next.length !== signals.length || next.some((s, i) => s !== signals[i]);
  return changed ? next : undefined;
}

interface ChangedInventory {
  readonly inventory: Inventory;
  readonly changes: ReadonlySet<NonStructuralChange>;
}

/**
 * The Inventory with changes to its Links, pair relationships, memberships, Power_States, and
 * Health_Signals only, read from the tape. The file header lists the rules that keep it valid. An
 * empty tape changes nothing.
 */
function changedInventory(
  inventory: Inventory,
  registry: ExtensionRegistry,
  tape: Tape,
): ChangedInventory {
  const changes = new Set<NonStructuralChange>();
  const entityByKey = new Map(inventory.entities.map((entity) => [entity.key, entity] as const));
  const regionOfComponent = new Map<ItemKey, string | undefined>(
    inventory.components.map((component) => [
      component.key,
      entityByKey.get(component.entityKey)?.region,
    ]),
  );
  const taken = new Set<string>(
    [...inventory.entities, ...inventory.components, ...inventory.links].map(
      ({ providerId }) => providerId,
    ),
  );

  // Links: some removed, some connected to other Components, some added.
  const linkKinds = registry.declarations.flatMap(({ linkKinds }) => linkKinds);
  const endpointsIn = (
    componentKinds: readonly KindName[],
    region: string | undefined,
  ): [Component["key"], Component["key"]] | undefined => {
    const candidates = inventory.components.filter(
      (component) =>
        componentKinds.includes(component.kind) && regionOfComponent.get(component.key) === region,
    );
    const [first, second] = tape.sample(candidates, 2);
    return first === undefined || second === undefined ? undefined : [first.key, second.key];
  };
  const removedLinks = new Set<ItemKey>();
  const links: Link[] = [];
  for (const link of inventory.links) {
    if (tape.chance(1, 6)) {
      removedLinks.add(link.key);
      changes.add("link");
      continue;
    }
    const kind = linkKinds.find(({ name }) => name === link.kind);
    if (kind !== undefined && tape.chance(1, 6)) {
      const endpoints = endpointsIn(
        kind.decl.componentKinds,
        regionOfComponent.get(link.endpoints[0]),
      );
      if (endpoints !== undefined && !sameKeys(endpoints, link.endpoints)) {
        links.push({ ...link, endpoints });
        changes.add("link");
        continue;
      }
    }
    links.push(link);
  }
  const regions = [...new Set(inventory.regions.map(({ name }) => name))].sort();
  for (const kind of linkKinds) {
    for (let count = tape.below(3); count > 0 && regions.length > 0; count -= 1) {
      const endpoints = endpointsIn(kind.decl.componentKinds, tape.pick(regions));
      if (endpoints === undefined) {
        continue;
      }
      let providerId = `added-link-${taken.size}`;
      for (let suffix = 2; taken.has(providerId); suffix += 1) {
        providerId = `added-link-${taken.size}-${suffix}`;
      }
      taken.add(providerId);
      links.push({
        key: linkKey(inventory.connectionId, providerId),
        providerId,
        kind: kind.name,
        endpoints,
        healthSignals: [],
        fields: {},
      });
      changes.add("link");
    }
  }

  // The Hall_Items that the Association_Kinds name.
  const entityRefs: HallItemRef[] = [];
  for (const entity of inventory.entities) {
    const equipment = equipmentKindOf(entity, registry);
    if (equipment !== undefined) {
      entityRefs.push({
        key: entity.key,
        hallKind: equipment.name,
        region: entity.region,
        availabilityZone: entity.availabilityZone,
      });
    }
  }
  const componentRefs: HallItemRef[] = inventory.components.map((component) => ({
    key: component.key,
    hallKind: component.kind,
    region: regionOfComponent.get(component.key),
    availabilityZone: undefined,
  }));
  const linkRefs: HallItemRef[] = links.map((link) => ({
    key: link.key,
    hallKind: link.kind,
    region: regionOfComponent.get(link.endpoints[0]),
    availabilityZone: undefined,
  }));

  // Pair relationships: those that name a removed Link go; some holders get other ends.
  const pairs = new Map<ItemKey, PairAssociations>();
  for (const holder of [...inventory.entities, ...inventory.components]) {
    if (holder.pairAssociations !== undefined) {
      let kept = holder.pairAssociations;
      for (const [kind, others] of Object.entries(holder.pairAssociations)) {
        const remaining = others.filter((key) => !removedLinks.has(key));
        if (remaining.length !== others.length) {
          kept = withPairs(kept, kind as KindName, remaining);
        }
      }
      pairs.set(holder.key, kept);
    }
  }
  const associationKinds = registry.declarations.flatMap(
    ({ associationKinds }) => associationKinds,
  );
  for (const association of associationKinds) {
    const decl = association.decl;
    if (!isPairDecl(decl)) {
      continue;
    }
    const hosting = association.name === COMPUTE_KINDS.hostingAssociation;
    const ends = [...entityRefs, ...componentRefs, ...linkRefs].filter(({ hallKind }) =>
      decl.otherEndKinds.includes(hallKind),
    );
    const holders = [...entityRefs, ...componentRefs].filter(({ hallKind }) =>
      decl.holderKinds.includes(hallKind),
    );
    for (const holder of holders) {
      if (!tape.chance(1, 3)) {
        continue;
      }
      // A VM runs on a Host of its own Availability_Zone.
      const candidates = ends.filter(
        (end) =>
          end.key !== holder.key &&
          (!hosting ||
            (end.region === holder.region && end.availabilityZone === holder.availabilityZone)),
      );
      const count = tape.below(decl.atMostOneOtherEnd === true ? 2 : 3);
      const chosen = tape.sample(candidates, count).map(({ key }) => key);
      const current = pairs.get(holder.key);
      if (!sameKeys(current?.[association.name] ?? [], chosen)) {
        changes.add(hosting ? "hosting-association" : "pair-relationship");
      }
      pairs.set(holder.key, withPairs(current, association.name, chosen));
    }
  }

  // Memberships: some members get other group entities of each membership Association_Kind.
  const groups = new Map<ItemKey, EntityKey[]>();
  for (const item of [...inventory.entities, ...inventory.components, ...links]) {
    if (item.groupEntities !== undefined) {
      groups.set(item.key, item.groupEntities);
    }
  }
  for (const association of associationKinds) {
    const decl = association.decl;
    if (!isMembershipDecl(decl)) {
      continue;
    }
    const groupKind = decl.membershipGroupEntityKind;
    const groupKeys = inventory.entities
      .filter(({ kind }) => kind === groupKind)
      .map(({ key }) => key);
    const members = [...entityRefs, ...componentRefs, ...linkRefs].filter(({ hallKind }) =>
      decl.memberKinds.includes(hallKind),
    );
    for (const member of members) {
      if (!tape.chance(1, 3)) {
        continue;
      }
      const current = groups.get(member.key) ?? [];
      const ofKind = (key: EntityKey): boolean => entityByKey.get(key)?.kind === groupKind;
      const chosen = tape.sample(groupKeys, tape.below(3));
      if (!sameKeys(current.filter(ofKind), chosen)) {
        changes.add("membership");
      }
      groups.set(member.key, [...current.filter((key) => !ofKind(key)), ...chosen]);
    }
  }

  // Power_States of VMs, and Health_Signals of every item.
  const entities = inventory.entities.map((entity): Entity => {
    let fields: FieldValues = entity.fields;
    if (entity.kind === COMPUTE_KINDS.vm && tape.chance(1, 3)) {
      const powerState = tape.pick(POWER_STATES);
      const { lastPowerChange } = entity.fields;
      fields = {
        ...entity.fields,
        powerState,
        ...(typeof lastPowerChange === "number"
          ? { lastPowerChange: lastPowerChange + tape.between(1, 60_000) }
          : {}),
      };
      if (entity.fields.powerState !== powerState) {
        changes.add("power-state");
      }
    }
    const healthSignals = changedSignals(entity.healthSignals, tape);
    if (healthSignals !== undefined) {
      changes.add("health-signal");
    }
    const groupEntities = groups.get(entity.key);
    const pairAssociations = pairs.get(entity.key);
    return {
      ...entity,
      fields,
      healthSignals: healthSignals ?? entity.healthSignals,
      ...(groupEntities !== undefined ? { groupEntities } : {}),
      ...(pairAssociations !== undefined ? { pairAssociations } : {}),
    };
  });
  const components = inventory.components.map((component): Component => {
    const healthSignals = changedSignals(component.healthSignals, tape);
    if (healthSignals !== undefined) {
      changes.add("health-signal");
    }
    const pairAssociations = pairs.get(component.key);
    return {
      ...component,
      healthSignals: healthSignals ?? component.healthSignals,
      groupEntities: groups.get(component.key) ?? component.groupEntities,
      ...(pairAssociations !== undefined ? { pairAssociations } : {}),
    };
  });
  const changedLinks = links.map((link): Link => {
    const healthSignals = changedSignals(link.healthSignals, tape);
    if (healthSignals !== undefined) {
      changes.add("health-signal");
    }
    const groupEntities = groups.get(link.key);
    return {
      ...link,
      healthSignals: healthSignals ?? link.healthSignals,
      ...(groupEntities !== undefined ? { groupEntities } : {}),
    };
  });

  return {
    inventory: { ...inventory, entities, components, links: changedLinks },
    changes,
  };
}

/** What the Layout_Mapper may read of an Inventory: its Regions, zones, and entity placement data. */
function structureOf(inventory: Inventory): unknown {
  return {
    connectionId: inventory.connectionId,
    regions: inventory.regions,
    availabilityZones: inventory.availabilityZones,
    entities: inventory.entities.map(({ key, providerId, kind, region, availabilityZone }) => ({
      key,
      providerId,
      kind,
      region,
      availabilityZone,
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// The general stability oracle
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
 * listed Racks stands. A listed Row whose listed Racks all stay out of the Layout is left out
 * (administration Req 3.26; Req 3.35), so it gives no Row an Availability_Zone.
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

function overlaps(firstA: number, spanA: number, firstB: number, spanB: number): boolean {
  return firstA <= firstB + spanB - 1 && firstB <= firstA + spanA - 1;
}

/** How many placements and Racks a case required to stay. */
interface StabilityCounts {
  readonly placements: number;
  readonly racks: number;
}

/**
 * Maps the input and checks that every placement, Rack, and Row of the Previous_Layout that must
 * stay does. The file header lists the rules.
 */
function expectStableLayout(c: LayoutInputCase): StabilityCounts {
  const { registry, input } = c;
  const layout = mapLayout(input).layout;

  const regionNames = new Set(input.inventory.regions.map(({ name }) => name));
  const currentEntities = new Map<EntityKey, Entity>();
  for (const entity of input.inventory.entities) {
    if (!currentEntities.has(entity.key)) {
      currentEntities.set(entity.key, entity);
    }
  }
  const declaredRackKinds = new Set(
    registry.declarations.flatMap(({ rackKinds }) => rackKinds.map(({ name }) => name)),
  );
  const isAvailable = (rackKind: KindName): boolean =>
    declaredRackKinds.has(rackKind) && !(input.hostsAbsent && rackKind === COMPUTE_KINDS.hostRack);
  const heightOf = (equipmentKind: KindName): number => {
    const kind = registry.kind(equipmentKind);
    return kind?.category === "equipment" ? kind.decl.height : 1;
  };

  const placed = new Map(placementsIn(layout).map((item) => [item.placement.entityKey, item]));
  const rowsById = new Map<string, { readonly hall: DataHall; readonly row: Row }>();
  const racksById = new Map<
    string,
    { readonly hall: DataHall; readonly row: Row; readonly rack: Rack }
  >();
  for (const hall of layout.dataHalls) {
    for (const row of hall.rows) {
      rowsById.set(row.id, { hall, row });
      for (const rack of row.racks) {
        racksById.set(rack.id, { hall, row, rack });
      }
    }
  }

  let placements = 0;
  let racks = 0;
  for (const hall of input.previousLayout.dataHalls) {
    // Every Row and Rack identifier that stays names the same position.
    for (const row of hall.rows) {
      const now = rowsById.get(row.id);
      if (now !== undefined) {
        expect(now.hall.id).toBe(hall.id);
        expect(now.row.position).toBe(row.position);
      }
      for (const rack of row.racks) {
        const rackNow = racksById.get(rack.id);
        if (rackNow !== undefined) {
          expect(rackNow.row.id).toBe(row.id);
          expect(rackNow.rack.position).toBe(rack.position);
          expect(rackNow.rack.rackKind).toBe(rack.rackKind);
        }
      }
    }

    if (!regionNames.has(hall.regionName)) {
      continue;
    }
    const definition = definitionOf(c, hall);
    const options: LayoutOptions = definition?.inEffectOptions ?? input.options;
    const zones = dataHallAvailabilityZones(input.inventory, hall.regionName);
    const hallZones = { regionName: hall.regionName, availabilityZones: zones };
    const applied = definition?.entries.filter(({ label }) => label === "valid") ?? [];
    const listsRows = definition !== undefined && definition.layoutDefinition.rows.length > 0;

    const stands = (rack: LayoutDefinitionRack): boolean =>
      isAvailable(rack.rackKind) && rack.position <= options.racksPerRow;

    for (const row of hall.rows) {
      const listedRow =
        definition === undefined
          ? undefined
          : standingListedRowAt(definition.layoutDefinition, row.position, stands);
      const zoneInEffect =
        listedRow === undefined ? row.availabilityZone : listedRow.availabilityZone;

      for (const rack of row.racks) {
        const listed =
          definition === undefined
            ? undefined
            : listedRackAt(definition.layoutDefinition, row.position, rack.position);
        const standing = listed !== undefined && stands(listed) ? listed : undefined;
        const rackKind = registry.kind(rack.rackKind);
        if (
          rackKind?.category !== "rack" ||
          !isAvailable(rack.rackKind) ||
          rack.position > options.racksPerRow ||
          (standing !== undefined && standing.rackKind !== rack.rackKind)
        ) {
          // Dropped (Req 3.23, 3.35, 9.19) or replaced (administration Req 3.27).
          continue;
        }

        // The Rack keeps its identifier, Row, and position, unless step 5 may prune it.
        if (!(listsRows && standing === undefined)) {
          const now = racksById.get(rack.id);
          expect(now, `Rack ${rack.id} of the Previous_Layout`).toBeDefined();
          expect(now?.hall.id).toBe(hall.id);
          expect(now?.row.id).toBe(row.id);
          expect(now?.row.position).toBe(row.position);
          expect(now?.rack.position).toBe(rack.position);
          racks += 1;
        }

        const slotCount = slotCountIn(options, rack.rackKind) ?? rackKind.slotCount;
        for (const placement of rack.placements) {
          if (
            !mustKeep(placement, {
              entity: currentEntities.get(placement.entityKey),
              hallRegion: hall.regionName,
              rackKind: rack.rackKind,
              rackKindHolds: (name) => rackKind.decl.equipmentKinds.includes(name),
              slotCount,
              allowed: (entity) =>
                isAllowedRow(entity, registry, hallZones, { availabilityZone: zoneInEffect }),
              overridden: (entity) =>
                applied.some(
                  ({ entityKey, entry }) =>
                    entityKey === entity.key ||
                    (entry.rowPosition === row.position &&
                      entry.rackPosition === rack.position &&
                      overlaps(
                        entry.firstSlot,
                        heightOf(entry.equipmentKind),
                        placement.firstSlot,
                        placement.slotSpan,
                      )),
                ),
              registry,
            })
          ) {
            continue;
          }
          const now = placed.get(placement.entityKey);
          expect(now, `the Equipment of ${placement.entityKey}`).toBeDefined();
          // A Rack whose Rack_Slot count changed is re-placed within itself once (hall-polish
          // Req 24.5, 40.3), so its Equipment keeps the Rack but not always its Rack_Slots.
          const countChanged = rack.slotCount !== slotCount;
          expect({
            dataHall: now?.dataHall.id,
            row: now?.row.id,
            rowPosition: now?.row.position,
            rack: now?.rack.id,
            rackPosition: now?.rack.position,
            firstSlot: countChanged ? undefined : now?.placement.firstSlot,
            slotSpan: now?.placement.slotSpan,
          }).toEqual({
            dataHall: hall.id,
            row: row.id,
            rowPosition: row.position,
            rack: rack.id,
            rackPosition: rack.position,
            firstSlot: countChanged ? undefined : placement.firstSlot,
            slotSpan: placement.slotSpan,
          });
          placements += 1;
        }
      }
    }
  }
  return { placements, racks };
}

interface PlacementContext {
  /** The entity of the current Inventory with the placement's key, if any. */
  readonly entity: Entity | undefined;
  readonly hallRegion: string;
  readonly rackKind: KindName;
  /** Whether the Rack_Kind lists the Equipment_Kind. */
  readonly rackKindHolds: (equipmentKind: KindName) => boolean;
  /** The number of Rack_Slots in effect for the Rack_Kind. */
  readonly slotCount: number;
  /** Whether the Row, with its Availability_Zone in effect, is an allowed Row of the entity. */
  readonly allowed: (entity: Entity) => boolean;
  /** Whether an applied Layout_Definition entry places the entity or takes one of its Rack_Slots. */
  readonly overridden: (entity: Entity) => boolean;
  readonly registry: ExtensionRegistry;
}

/** Whether a placement in a kept Rack must keep its Rack_Slots (Req 3.12, 3.21, 3.23). */
function mustKeep(placement: EquipmentPlacement, context: PlacementContext): boolean {
  const { entity } = context;
  if (entity === undefined || entity.region !== context.hallRegion) {
    return false;
  }
  const equipment = equipmentKindOf(entity, context.registry);
  if (
    equipment === undefined ||
    equipment.name !== placement.equipmentKind ||
    equipment.decl.height !== placement.slotSpan ||
    !equipment.decl.rackKinds.includes(context.rackKind) ||
    !context.rackKindHolds(equipment.name)
  ) {
    return false;
  }
  if (placement.firstSlot < 1 || placement.firstSlot + placement.slotSpan - 1 > context.slotCount) {
    return false;
  }
  return context.allowed(entity) && !context.overridden(entity);
}

// ---------------------------------------------------------------------------------------------
// The properties
// ---------------------------------------------------------------------------------------------

describe("Feature: hall-model, Property 12: Layout stability under non-structural change", () => {
  it("maps an Inventory changed only in relationships, memberships, Links, Power_States, and Health_Signals to the same Layout", () => {
    const seen = new Set<NonStructuralChange>();
    fc.assert(
      fc.property(arbInput, tapeArb, (c, values) => {
        const { input, registry } = c;
        const first = mapLayout(input).layout;
        const changed = changedInventory(input.inventory, registry, new Tape(values));
        for (const change of changed.changes) {
          seen.add(change);
        }
        expect(structureOf(changed.inventory)).toEqual(structureOf(input.inventory));

        const second = mapLayout({
          ...input,
          inventory: changed.inventory,
          previousLayout: first,
        }).layout;
        expect(second).toEqual(first);
      }),
      { numRuns: NUM_RUNS },
    );
    // The generated changes reach every kind of non-structural change.
    expect([...seen].sort()).toEqual([...NON_STRUCTURAL_CHANGES].sort());
  });

  it("keeps every Previous_Layout placement, Rack, and Row that no exception of Req 3.12 and 3.30 overrides", () => {
    let placements = 0;
    let racks = 0;
    fc.assert(
      fc.property(arbInput, (c) => {
        const counts = expectStableLayout(c);
        placements += counts.placements;
        racks += counts.racks;
      }),
      { numRuns: NUM_RUNS },
    );
    // The cases hold placements and Racks that must stay, so the property is not vacuous.
    expect(placements).toBeGreaterThan(0);
    expect(racks).toBeGreaterThan(0);
  });
});
