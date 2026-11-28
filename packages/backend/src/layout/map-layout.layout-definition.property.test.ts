// Feature: hall-model, Property 14: Layout_Definition honored-or-skipped.
// For all Layout_Definitions and Inventories, every entry that is valid for the Inventory places its
// entity's Equipment at the entry's Row, Rack, and consecutive Rack_Slots, and every entry that is
// invalid (missing entity, out-of-zone Row, wrong Rack_Kind, past the last slot, or overlapping
// another entry) is skipped and recorded, with that entity's Equipment placed exactly as it would be
// with the entry absent.
//
// **Validates: Requirements 3.15, 3.16, 3.17, 3.21, 3.31**
//
// Each case is the input of one mapping, for the fixture registry three times in four and otherwise
// for a registry of `arbInventoryRegistry`: a current state with a Previous_Layout, and always a
// Layout_Definition of one of its Data_Halls from `arbLayoutDefinition`. Each entry carries the
// label under which the arbitrary built it, `valid` or one of `LAYOUT_ENTRY_FAULT_LABELS`, and fails
// for that reason only (test/support/arb/layout.ts). The Previous_Layout comes from one of three
// sources:
// - `mapper`: earlier mappings with `mapLayout` itself (`arbPreviousLayout`);
// - `hand-built`: built directly for the state before the current one
//   (`arbHandBuiltPreviousLayout`);
// - `swapped`: the Layout of the current mapping itself, built by hand into a Previous_Layout in
//   which the entities that share a valid entry's Equipment_Kind and Availability_Zone trade places
//   (`swappedPreviousLayout`), so that it holds the entry's entity in other Rack_Slots and another
//   entity in the entry's Rack_Slots, each in a placement that is valid for its entity.
// The Layout_Definition's listed Rows and Racks take positions from 1, as the Rows and Racks of the
// first two sources do, so those Previous_Layouts at times also conflict with valid entries. These
// are the two conflicts of Req 3.21.
//
// The test maps the input and checks:
// (a) Each `valid` entry is not recorded, and its entity's Equipment stands once in the Layout: in
//     the Data_Hall that the Layout_Definition names, in the Row at the entry's Row position with
//     the Availability_Zone that the Layout_Definition lists for it, in the Rack at the entry's Rack
//     position with the listed Rack_Kind, in as many consecutive Rack_Slots from the entry's first
//     Rack_Slot as the Equipment_Kind's height (Req 3.15). No other Equipment shares those
//     Rack_Slots, whatever the Previous_Layout held there (Req 3.21).
// (b) Each invalid entry is recorded once, and nothing else is: a `missing-entity` entry among the
//     unmatched identifiers (Req 3.16), and each other one as skipped, with its entity and the
//     reason of its label: `out-of-zone` as `row-outside-allowed-rows` (Req 3.17), `wrong-rack-kind`
//     as `rack-kind-mismatch`, `past-last-slot` as `slots-beyond-rack`, and `overlapping` as
//     `overlaps-other-entry` (Req 3.31). The records are compared as a multiset, because Req 3.16,
//     3.17, and 3.31 fix no order.
// (c) The entity of each invalid entry is placed exactly as in the mapping of the same input whose
//     Layout_Definition lacks the entry: in the same Data_Hall, Row, Rack, and Rack_Slots (Req 3.17,
//     3.31). Removing one entry of an overlapping pair makes the other valid, so the two entries of
//     a pair are removed together and both entities compared. A `missing-entity` entry has no
//     entity, so its skip is checked as the whole Layout being equal to the Layout without the entry
//     (Req 3.16).
// Counters at the end show that every label occurred, that (c) compared placed Equipment for every
// label, that valid entries of Equipment taller than one Rack_Slot occurred, that the
// Previous_Layout of every source placed a valid entry's entity in other Rack_Slots, and that the
// swapped Previous_Layouts gave a valid entry's Rack_Slots to another entity (Req 3.21).
import type {
  DataHallId,
  EntityKey,
  EquipmentPlacement,
  KindName,
  Layout,
  LayoutDefinition,
  LayoutDefinitionEntry,
  LayoutEntrySkipReason,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbInventoryRegistry, FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import {
  arbHandBuiltPreviousLayout,
  arbLayoutDefinition,
  arbPreviousLayout,
  LAYOUT_ENTRY_FAULT_LABELS,
  type LabeledLayoutEntry,
  type LayoutEntryFaultLabel,
  type LayoutEntryLabel,
  type LayoutMapperInput,
  type PlacedEquipment,
  type PreviousLayoutCase,
  placementsIn,
  soleLayoutDefinition,
} from "../../test/support/arb/layout.js";
import { dataHallId } from "../core/keys.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import { mapLayout, type SkippedEntry } from "./map-layout.js";

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

/**
 * Where the Previous_Layout comes from: earlier mappings, `arbHandBuiltPreviousLayout`, or
 * `swappedPreviousLayout` below.
 */
type PreviousSource = PreviousLayoutCase["source"] | "swapped";

const PREVIOUS_SOURCES: readonly PreviousSource[] = ["mapper", "hand-built", "swapped"];

/** The fault labels of entries that name an entity of the Inventory. */
type EntityFaultLabel = Exclude<LayoutEntryFaultLabel, "missing-entity">;

const ENTITY_FAULT_LABELS = LAYOUT_ENTRY_FAULT_LABELS.filter(
  (label): label is EntityFaultLabel => label !== "missing-entity",
);

/** The reason with which the mapper records an entry of each label (Req 3.17, 3.31). */
const SKIP_REASON: Readonly<Record<EntityFaultLabel, LayoutEntrySkipReason>> = {
  "out-of-zone": "row-outside-allowed-rows",
  "wrong-rack-kind": "rack-kind-mismatch",
  "past-last-slot": "slots-beyond-rack",
  overlapping: "overlaps-other-entry",
};

/** The criterion that states how the mapper treats an entry of each fault label. */
const CRITERION: Readonly<Record<LayoutEntryFaultLabel, string>> = {
  "missing-entity": "3.16",
  "out-of-zone": "3.17",
  "wrong-rack-kind": "3.31",
  "past-last-slot": "3.31",
  overlapping: "3.31",
};

interface DefinitionCase {
  readonly registry: ExtensionRegistry;
  /** Where the Previous_Layout comes from. */
  readonly source: PreviousSource;
  /** The input of the mapping, with `layoutDefinition` as its Layout_Definition. */
  readonly input: LayoutMapperInput;
  readonly layoutDefinition: LayoutDefinition;
  /** The labeled entries, one per entry of `layoutDefinition`. */
  readonly entries: readonly LabeledLayoutEntry[];
}

/**
 * A Previous_Layout that conflicts in both ways of Req 3.21 with each valid entry whose entity
 * shares its Equipment_Kind and Availability_Zone with another placed entity. It is the Layout of
 * the mapping with the Layout_Definition, in whose Data_Hall the entities of each
 * Equipment_Kind and Availability_Zone that holds the entity of a valid entry trade places in a
 * cycle, where there are at least two of them. Entities of one Equipment_Kind and one
 * Availability_Zone have the same height and the same allowed Rows, so every Equipment item stays
 * in an allowed Row, in a Rack of a Rack_Kind that lists its Equipment_Kind, in Rack_Slots of its
 * own height, a placement that Req 3.12 keeps unless an entry overrides it. The entity of such a
 * valid entry then stands in other Rack_Slots, and another entity in the entry's Rack_Slots.
 */
function swappedPreviousLayout(
  input: LayoutMapperInput,
  entries: readonly LabeledLayoutEntry[],
): Layout {
  const { layout } = mapLayout(input);
  const definition = soleLayoutDefinition(input);
  if (definition === null) {
    return layout;
  }
  const dataHall = dataHallId(input.inventory.connectionId, definition.regionName);
  const zoneOf = new Map(
    input.inventory.entities.map(({ key, availabilityZone }) => [key, availabilityZone ?? "none"]),
  );
  const validKeys = new Set(
    entries.flatMap(({ label, entityKey }) =>
      label === "valid" && entityKey !== undefined ? [entityKey] : [],
    ),
  );
  const groups = new Map<string, EquipmentPlacement[]>();
  for (const placed of placementsIn(layout)) {
    const { placement } = placed;
    if (placed.dataHall.id !== dataHall) {
      continue;
    }
    const group = `${placement.equipmentKind}\u0000${zoneOf.get(placement.entityKey)}`;
    const list = groups.get(group);
    if (list === undefined) {
      groups.set(group, [placement]);
    } else {
      list.push(placement);
    }
  }
  const traded = new Map<EquipmentPlacement, EntityKey>();
  for (const group of groups.values()) {
    if (group.length > 1 && group.some(({ entityKey }) => validKeys.has(entityKey))) {
      group.forEach((placement, index) => {
        const next = group[(index + 1) % group.length] as EquipmentPlacement;
        traded.set(placement, next.entityKey);
      });
    }
  }
  return {
    dataHalls: layout.dataHalls.map((hall) => ({
      ...hall,
      rows: hall.rows.map((row) => ({
        ...row,
        racks: row.racks.map((rack) => ({
          ...rack,
          placements: rack.placements.map((placement) => {
            const entityKey = traded.get(placement);
            return entityKey === undefined ? placement : { ...placement, entityKey };
          }),
        })),
      })),
    })),
  };
}

const arbCase: fc.Arbitrary<DefinitionCase> = fc
  .record({
    registry: fc.oneof(
      { arbitrary: fc.constant(FIXTURE_REGISTRY), weight: 3 },
      { arbitrary: arbInventoryRegistry, weight: 1 },
    ),
    source: fc.constantFrom(...PREVIOUS_SOURCES),
  })
  .chain(({ registry, source }) =>
    (source === "hand-built"
      ? arbHandBuiltPreviousLayout({ registry })
      : arbPreviousLayout(mapLayout, { registry })
    ).chain((previous) =>
      arbLayoutDefinition({
        inventory: previous.input.inventory,
        registry,
        options: previous.input.options,
      }).map((definition): DefinitionCase => {
        const input: LayoutMapperInput = {
          ...previous.input,
          layoutDefinitions: [definition.layoutDefinition],
        };
        return {
          registry,
          source,
          input:
            source === "swapped"
              ? { ...input, previousLayout: swappedPreviousLayout(input, definition.entries) }
              : input,
          layoutDefinition: definition.layoutDefinition,
          entries: definition.entries,
        };
      }),
    ),
  );

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** The height of an Equipment_Kind in Rack_Slots, or undefined for a name of no Equipment_Kind. */
function heightOf(registry: ExtensionRegistry, equipmentKind: KindName): number | undefined {
  const kind = registry.kind(equipmentKind);
  return kind?.category === "equipment" ? kind.decl.height : undefined;
}

/** Whether two runs of consecutive Rack_Slots share a Rack_Slot. */
function sharesSlot(firstA: number, spanA: number, firstB: number, spanB: number): boolean {
  return firstA < firstB + spanB && firstB < firstA + spanA;
}

/** Whether the Rack_Slots of two entries share a Rack_Slot of one Rack. */
function entriesShareSlot(
  a: LayoutDefinitionEntry,
  b: LayoutDefinitionEntry,
  registry: ExtensionRegistry,
): boolean {
  return (
    a.rowPosition === b.rowPosition &&
    a.rackPosition === b.rackPosition &&
    sharesSlot(
      a.firstSlot,
      heightOf(registry, a.equipmentKind) ?? 1,
      b.firstSlot,
      heightOf(registry, b.equipmentKind) ?? 1,
    )
  );
}

/** Every Equipment item of the Layout by the key of its entity. */
function placementsByEntity(layout: Layout): Map<EntityKey, PlacedEquipment[]> {
  const byEntity = new Map<EntityKey, PlacedEquipment[]>();
  for (const placed of placementsIn(layout)) {
    const key = placed.placement.entityKey;
    const list = byEntity.get(key);
    if (list === undefined) {
      byEntity.set(key, [placed]);
    } else {
      list.push(placed);
    }
  }
  return byEntity;
}

function zoneText(availabilityZone: string | null | undefined): string {
  return availabilityZone === undefined
    ? "a Row that the Layout_Definition does not list"
    : availabilityZone === null
      ? "no Availability_Zone"
      : `Availability_Zone ${availabilityZone}`;
}

function slotsText(firstSlot: number, span: number): string {
  return `Rack_Slots ${firstSlot} to ${firstSlot + span - 1}`;
}

/** Where an Equipment item stands, by the positions that a Layout_Definition entry names. */
function spotText({ dataHall, row, rack, placement }: PlacedEquipment): string {
  return (
    `${placement.equipmentKind} in ${dataHall.id}, Row ${row.position} of ` +
    `${zoneText(row.availabilityZone)}, Rack ${rack.position} of ${rack.rackKind}, ` +
    slotsText(placement.firstSlot, placement.slotSpan)
  );
}

/** Where an Equipment item stands, with the identifiers of its Row and Rack. */
function fullSpotText(placed: PlacedEquipment): string {
  return `${spotText(placed)} (Row ${placed.row.id}, Rack ${placed.rack.id})`;
}

function spotsText(
  placed: readonly PlacedEquipment[] | undefined,
  text: (placed: PlacedEquipment) => string,
): string {
  return placed === undefined || placed.length === 0 ? "nowhere" : placed.map(text).join("; ");
}

function entryText(entry: LayoutDefinitionEntry): string {
  return (
    `the entry for the ${entry.equipmentKind} ${entry.providerId} at Row ${entry.rowPosition}, ` +
    `Rack ${entry.rackPosition}, Rack_Slot ${entry.firstSlot}`
  );
}

// ---------------------------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------------------------

function unmatchedText(
  connectionId: string,
  dataHall: string,
  entry: LayoutDefinitionEntry,
): string {
  return `unmatched in ${dataHall} of ${connectionId}: ${entryText(entry)}`;
}

function skippedText(
  connectionId: string,
  dataHall: string,
  entry: LayoutDefinitionEntry,
  entityKey: string,
  reason: string,
): string {
  return `skipped as ${reason} in ${dataHall} of ${connectionId}: ${entryText(entry)} of ${entityKey}`;
}

/** A record as text, with every field that the property fixes. */
function recordText(record: SkippedEntry): string {
  return record.kind === "layout-identifier-unmatched"
    ? unmatchedText(record.connectionId, record.dataHall, record.entry)
    : skippedText(
        record.connectionId,
        record.dataHall,
        record.entry,
        record.entityKey,
        record.reason,
      );
}

/** The record that an entry of the label gives, as text, or undefined for a valid entry. */
function expectedRecordText(
  labeled: LabeledLayoutEntry,
  connectionId: string,
  dataHall: DataHallId,
): string | undefined {
  const { label, entry } = labeled;
  if (label === "valid") {
    return undefined;
  }
  return label === "missing-entity"
    ? unmatchedText(connectionId, dataHall, entry)
    : skippedText(connectionId, dataHall, entry, String(labeled.entityKey), SKIP_REASON[label]);
}

/** The texts of `expected` that `actual` lacks, each as often as it lacks them. */
function lacking(expected: readonly string[], actual: readonly string[]): string[] {
  const left = new Map<string, number>();
  for (const text of actual) {
    left.set(text, (left.get(text) ?? 0) + 1);
  }
  const missing: string[] = [];
  for (const text of expected) {
    const count = left.get(text) ?? 0;
    if (count === 0) {
      missing.push(text);
    } else {
      left.set(text, count - 1);
    }
  }
  return missing;
}

// ---------------------------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------------------------

/** What the generated cases held, so that the test can tell that its checks were not vacuous. */
interface Seen {
  /** Entries by label. */
  readonly entries: Record<LayoutEntryLabel, number>;
  /** Invalid entries whose entity's placed Equipment check (c) compared, by label. */
  readonly compared: Record<EntityFaultLabel, number>;
  /** `missing-entity` entries whose removal check (c) compared in a Layout that holds Equipment. */
  missingCompared: number;
  /** Valid entries of Equipment taller than one Rack_Slot. */
  tallValid: number;
  /** Valid entries whose entity the Previous_Layout places in other Rack_Slots (Req 3.21). */
  readonly movedFromPrevious: Record<PreviousSource, number>;
  /**
   * Valid entries whose Rack_Slots the Previous_Layout gives another entity of the Inventory in a
   * Rack of the listed Rack_Kind at the entry's Row and Rack positions (Req 3.21).
   */
  readonly takenFromPrevious: Record<PreviousSource, number>;
}

function newSeen(): Seen {
  return {
    entries: {
      valid: 0,
      "missing-entity": 0,
      "out-of-zone": 0,
      "wrong-rack-kind": 0,
      "past-last-slot": 0,
      overlapping: 0,
    },
    compared: { "out-of-zone": 0, "wrong-rack-kind": 0, "past-last-slot": 0, overlapping: 0 },
    missingCompared: 0,
    tallValid: 0,
    movedFromPrevious: { mapper: 0, "hand-built": 0, swapped: 0 },
    takenFromPrevious: { mapper: 0, "hand-built": 0, swapped: 0 },
  };
}

/** Counts the conflicts of Req 3.21 between a valid entry and the Previous_Layout. */
function noteConflicts(
  c: DefinitionCase,
  labeled: LabeledLayoutEntry,
  height: number,
  dataHall: DataHallId,
  entityKeys: ReadonlySet<EntityKey>,
  seen: Seen,
): void {
  const previousHall = c.input.previousLayout.dataHalls.find(({ id }) => id === dataHall);
  if (previousHall === undefined) {
    return;
  }
  const { entry, entityKey } = labeled;
  const listedKind = c.layoutDefinition.racks.find(
    ({ rowPosition, position }) =>
      rowPosition === entry.rowPosition && position === entry.rackPosition,
  )?.rackKind;
  let moved = false;
  let taken = false;
  for (const row of previousHall.rows) {
    for (const rack of row.racks) {
      const atEntry = row.position === entry.rowPosition && rack.position === entry.rackPosition;
      for (const placement of rack.placements) {
        if (placement.entityKey === entityKey) {
          moved ||= !atEntry || placement.firstSlot !== entry.firstSlot;
        } else if (
          atEntry &&
          rack.rackKind === listedKind &&
          entityKeys.has(placement.entityKey) &&
          sharesSlot(placement.firstSlot, placement.slotSpan, entry.firstSlot, height)
        ) {
          taken = true;
        }
      }
    }
  }
  if (moved) {
    seen.movedFromPrevious[c.source] += 1;
  }
  if (taken) {
    seen.takenFromPrevious[c.source] += 1;
  }
}

/** Check (a) for one valid entry. */
function checkHonored(
  c: DefinitionCase,
  labeled: LabeledLayoutEntry,
  dataHall: DataHallId,
  placed: ReadonlyMap<EntityKey, readonly PlacedEquipment[]>,
  entityKeys: ReadonlySet<EntityKey>,
  violations: string[],
  seen: Seen,
): void {
  const { entry, entityKey } = labeled;
  const height = heightOf(c.registry, entry.equipmentKind);
  if (entityKey === undefined || height === undefined) {
    violations.push(`valid ${entryText(entry)} names no entity with Equipment`);
    return;
  }
  noteConflicts(c, labeled, height, dataHall, entityKeys, seen);

  const listedRow = c.layoutDefinition.rows.find(({ position }) => position === entry.rowPosition);
  const listedRack = c.layoutDefinition.racks.find(
    ({ rowPosition, position }) =>
      rowPosition === entry.rowPosition && position === entry.rackPosition,
  );
  const expected =
    `${entry.equipmentKind} in ${dataHall}, Row ${entry.rowPosition} of ` +
    `${zoneText(listedRow?.availabilityZone)}, Rack ${entry.rackPosition} of ` +
    `${listedRack?.rackKind ?? "no listed Rack_Kind"}, ${slotsText(entry.firstSlot, height)}`;
  const spots = placed.get(entityKey) ?? [];
  const actual = spotsText(spots, spotText);
  const [spot] = spots;
  if (actual !== expected || spot === undefined) {
    violations.push(
      `valid ${entryText(entry)} of ${entityKey}: expected ${expected}, placed ${actual} (Req 3.15)`,
    );
    return;
  }
  for (const other of spot.rack.placements) {
    if (
      other.entityKey !== entityKey &&
      sharesSlot(other.firstSlot, other.slotSpan, entry.firstSlot, height)
    ) {
      violations.push(
        `valid ${entryText(entry)} of ${entityKey}: ${other.entityKey} shares its Rack_Slots, ` +
          `${slotsText(other.firstSlot, other.slotSpan)} (Req 3.21)`,
      );
    }
  }
  if (height > 1) {
    seen.tallValid += 1;
  }
}

/**
 * The entries removed together for check (c): the overlapping entries that share a Rack_Slot with
 * each other, which are the two entries of one pair, and every other invalid entry alone.
 */
function removalGroups(
  entries: readonly LabeledLayoutEntry[],
  registry: ExtensionRegistry,
): LabeledLayoutEntry[][] {
  const groups: LabeledLayoutEntry[][] = [];
  const overlapping: LabeledLayoutEntry[] = [];
  for (const labeled of entries) {
    if (labeled.label === "overlapping") {
      overlapping.push(labeled);
    } else if (labeled.label !== "valid") {
      groups.push([labeled]);
    }
  }
  while (overlapping.length > 0) {
    const group = overlapping.splice(0, 1);
    for (let index = 0; index < group.length; index += 1) {
      const member = group[index] as LabeledLayoutEntry;
      for (let other = overlapping.length - 1; other >= 0; other -= 1) {
        const candidate = overlapping[other] as LabeledLayoutEntry;
        if (entriesShareSlot(member.entry, candidate.entry, registry)) {
          group.push(candidate);
          overlapping.splice(other, 1);
        }
      }
    }
    groups.push(group);
  }
  return groups;
}

/** The violations of Property 14 for one case. */
function violationsOf(c: DefinitionCase, seen: Seen): string[] {
  const { input, layoutDefinition, entries, registry } = c;
  const { connectionId } = input.inventory;
  const dataHall = dataHallId(connectionId, layoutDefinition.regionName);
  const entityKeys = new Set(input.inventory.entities.map(({ key }) => key));
  const result = mapLayout(input);
  const placed = placementsByEntity(result.layout);
  const violations: string[] = [];

  // (a) Valid entries are honored (Req 3.15, 3.21).
  for (const labeled of entries) {
    seen.entries[labeled.label] += 1;
    if (labeled.label === "valid") {
      checkHonored(c, labeled, dataHall, placed, entityKeys, violations, seen);
    }
  }

  // (b) Invalid entries, and only they, are recorded (Req 3.16, 3.17, 3.31).
  const actual = result.skipped.map(recordText);
  const expected = entries.flatMap((labeled) => {
    const text = expectedRecordText(labeled, connectionId, dataHall);
    return text === undefined ? [] : [text];
  });
  for (const text of lacking(expected, actual)) {
    violations.push(`not recorded: ${text}`);
  }
  for (const text of lacking(actual, expected)) {
    violations.push(`recorded, though no invalid entry gives it: ${text}`);
  }
  for (const record of result.skipped) {
    if (record.problem.length === 0) {
      violations.push(`recorded without a problem text: ${recordText(record)}`);
    }
  }

  // (c) The entity of an invalid entry is placed as if the entry were absent (Req 3.16, 3.17, 3.31).
  for (const group of removalGroups(entries, registry)) {
    const removed = new Set(group.map(({ entry }) => entry));
    const without = mapLayout({
      ...input,
      layoutDefinitions: [
        {
          ...layoutDefinition,
          entries: layoutDefinition.entries.filter((entry) => !removed.has(entry)),
        },
      ],
    });
    const placedWithout = placementsByEntity(without.layout);
    const absent = group.length > 1 ? "the entries of its pair" : "the entry";
    for (const labeled of group) {
      const { label, entry, entityKey } = labeled;
      if (label === "valid") {
        continue;
      }
      if (label === "missing-entity") {
        // The Layout is plain data that the mapper builds in one order, so equal Layouts give
        // equal JSON.
        if (JSON.stringify(result.layout) !== JSON.stringify(without.layout)) {
          violations.push(
            `missing-entity ${entryText(entry)}: the Layout differs from the Layout without the ` +
              `entry (Req ${CRITERION[label]})`,
          );
        } else if (placed.size > 0) {
          seen.missingCompared += 1;
        }
        continue;
      }
      if (entityKey === undefined) {
        violations.push(`${label} ${entryText(entry)} names no entity`);
        continue;
      }
      const mine = spotsText(placed.get(entityKey), fullSpotText);
      const theirs = spotsText(placedWithout.get(entityKey), fullSpotText);
      if (mine !== theirs) {
        violations.push(
          `${label} ${entryText(entry)} of ${entityKey}: placed ${mine}, and without ${absent} ` +
            `${theirs} (Req ${CRITERION[label]})`,
        );
      } else if (placed.has(entityKey)) {
        seen.compared[label] += 1;
      }
    }
  }
  return violations;
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

/**
 * One case maps its input once for each invalid entry or overlapping pair besides the mapping
 * itself and the earlier mappings of its Previous_Layout. That takes a few seconds alone, and
 * several times that while `npm test` runs every test file in parallel, past Vitest's default of
 * 5 seconds.
 */
const TEST_TIMEOUT_MS = 60_000;

describe("Feature: hall-model, Property 14: Layout_Definition honored-or-skipped", () => {
  it(
    "places each valid entry's Equipment at its Row, Rack, and Rack_Slots, and skips and records each invalid entry with its entity placed as if the entry were absent",
    () => {
      const seen = newSeen();
      fc.assert(
        fc.property(arbCase, (c) => {
          expect(violationsOf(c, seen)).toEqual([]);
        }),
        // About one case in thirty holds an overlapping pair, and the hand-built Previous_Layouts
        // place a valid entry's entity elsewhere in about one case in seven of that source, so
        // 500 runs keep every counter below from staying at 0 by chance.
        { numRuns: 500 },
      );

      // The edge cases occurred, so the checks above were not vacuous.
      for (const label of ["valid", ...LAYOUT_ENTRY_FAULT_LABELS] as const) {
        expect(seen.entries[label], `${label} entries`).toBeGreaterThan(0);
      }
      for (const label of ENTITY_FAULT_LABELS) {
        expect(seen.compared[label], `compared placements of ${label} entries`).toBeGreaterThan(0);
      }
      expect(
        seen.missingCompared,
        "compared Layouts without missing-entity entries",
      ).toBeGreaterThan(0);
      expect(
        seen.tallValid,
        "valid entries of Equipment taller than one Rack_Slot",
      ).toBeGreaterThan(0);
      for (const source of PREVIOUS_SOURCES) {
        expect(
          seen.movedFromPrevious[source],
          `valid entries whose entity a ${source} Previous_Layout places elsewhere`,
        ).toBeGreaterThan(0);
      }
      // The Previous_Layouts of the other sources give another entity a valid entry's Rack_Slots
      // only now and then.
      expect(
        seen.takenFromPrevious.swapped,
        "valid entries whose Rack_Slots a swapped Previous_Layout gives another entity",
      ).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
