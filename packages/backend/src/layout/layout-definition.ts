// The Rows, Racks, and entries of a Layout_Definition as the Layout_Mapper reads them (design.md,
// "Layout_Mapper (pure)", Data Models "Layout", and Property 14; Req 3.15 to 3.17, 3.21, 3.31, 3.35;
// administration Requirement 3, criteria 6, 15, 16, 20, 25, and 26). Pure functions, no I/O.
//
// How an entry names its Row and Rack. A Layout_Definition lists Rows, each at a position in the
// Data_Hall with an Availability_Zone or none, and Racks, each at a position in a listed Row with a
// Rack_Kind (contract `LayoutDefinition`). An entry names the Row and the Rack of its Equipment by
// those positions, `rowPosition` and `rackPosition`, so it names a listed Rack. The Layout_Mapper
// creates every listed Row at its position with its listed Availability_Zone, or none, and every
// listed Rack of a declared Rack_Kind at its position (administration Requirement 3, criterion 20),
// whether or not the Previous_Layout holds a Row or Rack there. An entry can therefore place
// Equipment in a Row or Rack that no earlier Layout held: the Layout_Definition creates it, and a
// new Row has the Availability_Zone that the Layout_Definition lists for it. That is also the
// Availability_Zone against which the entry's Row is checked (administration Requirement 3,
// criterion 16; hall-model decisions.md item 23).
//
// `listedLayoutOf` reads the listed Rows and Racks. A listed Rack stands in the Layout where its
// Rack_Kind is one that Racks of the mapping may have and its position lies within the Racks_Per_Row
// in effect. It stays out otherwise: a Rack of an undeclared Rack_Kind (administration Requirement 3,
// criterion 26), a Host_Rack while `hostsAbsent` is set (Req 3.35; design choice 5), and a Rack past
// the Racks_Per_Row in effect, which the Layout_Parser rejects (administration Requirement 3,
// criterion 8) and which Req 3.23 also leaves out of a Previous_Layout.
//
// `checkLayoutEntries` checks each entry against the Data_Hall's entities and the listed Rows and
// Racks with the numbers of Rack_Slots in effect, in this order, and records the first failure:
// 1. Unmatched (Req 3.16; administration Requirement 3, criterion 15): no entity with Equipment of
//    the Data_Hall has the entry's identifier and Equipment_Kind. The record carries the entry,
//    whose `providerId` and `equipmentKind` are the unmatched identifier. An entity of another
//    Region, and an entity of a kind that no enabled declaration declares, is absent from the
//    Data_Hall (administration decisions.md items 8 and 27).
// 2. `row-outside-allowed-rows` (Req 3.17): the listed Row is outside the entity's allowed Rows.
// 3. `rack-kind-mismatch` (Req 3.31): the Rack that the entry names stands with no Rack_Kind that
//    lists the Equipment_Kind. This covers a Rack whose listed Rack_Kind does not list it, a Rack
//    to which the Layout_Definition gives no Rack_Kind because it lists no Rack at those positions,
//    which the Layout_Parser rejects in the same criterion (administration Requirement 3,
//    criterion 6), and a listed Rack that stays out of the Layout, as above.
// 4. `slots-beyond-rack` (Req 3.31): the consecutive Rack_Slots from `firstSlot`, as many as the
//    Equipment_Kind's height, do not lie within Rack_Slots 1 to the number in effect (Req 3.25).
// 5. `overlaps-other-entry` (Req 3.31): among the entries that pass checks 1 to 4, the entry's
//    Rack_Slots share a Rack_Slot with another entry's. Every entry of such a set is skipped, both
//    entries of an overlapping pair among them, because the criterion applies to each. An entry
//    that fails an earlier check places no Equipment, so it blocks no other entry.
// The entries that pass all five are applied. The mapper places their Equipment first and
// disregards the Previous_Layout for those entities and Rack_Slots (Req 3.15, 3.21); the entity of
// a skipped entry is placed as if the entry were absent (Req 3.17, 3.31). The records keep the order
// of the entries, so equal inputs give equal records (Req 3.11).
//
// Choices where the requirements are silent:
// - Positions that are no whole number from 1 name no Row or Rack. Where the Layout_Definition
//   lists two Rows at one position, or two Racks at one position of a Row, the first in its order
//   counts; the Layout_Parser rejects both (administration Requirement 3, criterion 24). A Rack
//   whose Row the Layout_Definition does not list is not listed.
// - The Layout_Parser rejects two entries of one entity (administration Requirement 3,
//   criterion 5), and the hall-model criteria give the mapper no rule for them. Where more than
//   one entry that passes checks 1 to 4 names one entity, each of them is skipped as
//   `overlaps-other-entry`: both would place the one Equipment item, so the entries conflict as an
//   overlapping pair does, and neither is trusted over the other, as for the relationships that
//   design.md skips under `atMostOneOtherEnd`. An entity of one valid entry and others that fail
//   an earlier check keeps the valid one.
import type {
  ConnectionId,
  DataHallId,
  EntityKey,
  KindName,
  LayoutDefinition,
  LayoutDefinitionEntry,
  LayoutEntrySkipped,
  LayoutEntrySkipReason,
  LayoutIdentifierUnmatched,
  ProviderId,
} from "@rackwalk/contract";
import { type AllowedRowsRule, isRowAllowedBy } from "./allowed-rows.js";

// ---------------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------------

/** A Layout_Definition entry that the Layout_Mapper did not honor, recorded for Administrators. */
export type SkippedEntry = LayoutIdentifierUnmatched | LayoutEntrySkipped;

/** What the checks read of a Rack_Kind that Racks of the mapping may have. */
export interface RackKindLike {
  readonly name: KindName;
  /** The number of Rack_Slots in effect for the Data_Hall of the Layout_Definition. */
  readonly slotCount: number;
  /** The Equipment_Kinds that the Rack_Kind lists. */
  readonly equipmentKinds: ReadonlySet<KindName>;
}

/** What the checks read of an entity with Equipment. */
export interface EntryEntity {
  readonly key: EntityKey;
  readonly equipmentKind: KindName;
  /** The height of the Equipment_Kind, in Rack_Slots. */
  readonly height: number;
  readonly rule: AllowedRowsRule;
}

/** A Rack that the Layout_Definition lists. */
export interface ListedRack<K extends RackKindLike> {
  readonly rowPosition: number;
  readonly position: number;
  /** The Rack_Kind that the Layout_Definition lists. */
  readonly rackKind: KindName;
  /** The Rack_Kind in effect where the Rack stands in the Layout, else undefined. */
  readonly kind: K | undefined;
}

/** A Row that the Layout_Definition lists. */
export interface ListedRow<K extends RackKindLike> {
  readonly position: number;
  /** The Availability_Zone that the Layout_Definition lists for the Row, or null for none. */
  readonly availabilityZone: string | null;
  /** The Racks listed in the Row by position, including those that stay out of the Layout. */
  readonly racks: ReadonlyMap<number, ListedRack<K>>;
}

/** The Rows and Racks of a Layout_Definition, as `listedLayoutOf` reads them. */
export interface ListedLayout<K extends RackKindLike> {
  /** The listed Rows by position. */
  readonly rows: ReadonlyMap<number, ListedRow<K>>;
}

/** An entry that passes every check, with the entity and the listed Rack that it names. */
export interface AppliedEntry<K extends RackKindLike, E extends EntryEntity> {
  readonly entry: LayoutDefinitionEntry;
  readonly entity: E;
  /** The listed Rack, which stands in the Layout with the Rack_Kind `kind`. */
  readonly rack: ListedRack<K>;
  readonly kind: K;
}

export interface LayoutEntriesInput<K extends RackKindLike, E extends EntryEntity> {
  readonly connectionId: ConnectionId;
  /** The Data_Hall that the Layout_Definition names. */
  readonly dataHall: DataHallId;
  readonly entries: readonly LayoutDefinitionEntry[];
  readonly listed: ListedLayout<K>;
  /** The entities with Equipment of the Data_Hall, by provider identifier. */
  readonly entities: ReadonlyMap<ProviderId, E>;
}

export interface LayoutEntriesResult<K extends RackKindLike, E extends EntryEntity> {
  /** The entries to apply, in the order of the Layout_Definition; no two share a Rack_Slot. */
  readonly applied: readonly AppliedEntry<K, E>[];
  /** The skipped entries and the unmatched identifiers, in the order of the Layout_Definition. */
  readonly skipped: readonly SkippedEntry[];
}

// ---------------------------------------------------------------------------------------------
// Listed Rows and Racks
// ---------------------------------------------------------------------------------------------

/** Whether a value is a whole number from 1, as positions, heights, and Rack_Slots are. */
function isCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1;
}

/**
 * The Rows and Racks that the Layout_Definition lists. A listed Rack stands with its Rack_Kind
 * where `rackKinds` holds that Rack_Kind and its position is at most `racksPerRow`.
 *
 * @param rackKinds The Rack_Kinds that Racks of the mapping may have, by name.
 * @param racksPerRow The Racks_Per_Row in effect for the Data_Hall of the Layout_Definition.
 */
export function listedLayoutOf<K extends RackKindLike>(
  definition: Pick<LayoutDefinition, "rows" | "racks">,
  rackKinds: ReadonlyMap<KindName, K>,
  racksPerRow: number,
): ListedLayout<K> {
  const racksOf = new Map<number, Map<number, ListedRack<K>>>();
  const rows = new Map<number, ListedRow<K>>();
  for (const { position, availabilityZone } of definition.rows) {
    if (isCount(position) && !rows.has(position)) {
      const racks = new Map<number, ListedRack<K>>();
      racksOf.set(position, racks);
      rows.set(position, { position, availabilityZone, racks });
    }
  }
  for (const { rowPosition, position, rackKind } of definition.racks) {
    const racks = racksOf.get(rowPosition);
    if (racks === undefined || !isCount(position) || racks.has(position)) {
      continue;
    }
    const kind = position <= racksPerRow ? rackKinds.get(rackKind) : undefined;
    racks.set(position, { rowPosition, position, rackKind, kind });
  }
  return { rows };
}

// ---------------------------------------------------------------------------------------------
// Entries
// ---------------------------------------------------------------------------------------------

function rackText(entry: LayoutDefinitionEntry): string {
  return `the Rack at position ${entry.rackPosition} of Row ${entry.rowPosition}`;
}

function slotsText(entry: LayoutDefinitionEntry, height: number): string {
  return height === 1
    ? `Rack_Slot ${entry.firstSlot}`
    : `Rack_Slots ${entry.firstSlot} to ${entry.firstSlot + height - 1}`;
}

/**
 * The record of an entry whose entity is absent from the Data_Hall that the Layout_Definition
 * names (Req 3.16; administration Requirement 3, criterion 15).
 */
export function unmatchedEntry(
  connectionId: ConnectionId,
  dataHall: DataHallId,
  entry: LayoutDefinitionEntry,
): LayoutIdentifierUnmatched {
  return {
    kind: "layout-identifier-unmatched",
    connectionId,
    dataHall,
    entry,
    problem:
      `The Layout_Definition entry for the ${entry.equipmentKind} ${entry.providerId} was ` +
      `skipped: the Data_Hall ${dataHall} holds no ${entry.equipmentKind} with that identifier.`,
  };
}

function skippedEntry(
  input: Pick<LayoutEntriesInput<RackKindLike, EntryEntity>, "connectionId" | "dataHall">,
  entry: LayoutDefinitionEntry,
  entityKey: EntityKey,
  reason: LayoutEntrySkipReason,
  detail: string,
): LayoutEntrySkipped {
  return {
    kind: "layout-entry-skipped",
    connectionId: input.connectionId,
    dataHall: input.dataHall,
    entityKey,
    entry,
    reason,
    problem: `The Layout_Definition entry for ${entityKey} was skipped: ${detail}.`,
  };
}

/** The Rack that the entry names, with its Rack_Kind, or the text of why it has none. */
function rackOf<K extends RackKindLike>(
  entry: LayoutDefinitionEntry,
  row: ListedRow<K> | undefined,
  equipmentKind: KindName,
): { readonly rack: ListedRack<K>; readonly kind: K } | string {
  const rack = row?.racks.get(entry.rackPosition);
  if (rack === undefined) {
    return `the Layout_Definition lists no Rack, and so no Rack_Kind, at ${rackText(entry)}`;
  }
  const { kind } = rack;
  if (kind === undefined) {
    return `${rackText(entry)}, of the Rack_Kind ${rack.rackKind}, is left out of the Layout`;
  }
  if (!kind.equipmentKinds.has(equipmentKind)) {
    return `the Rack_Kind ${kind.name} of ${rackText(entry)} does not list the Equipment_Kind ${equipmentKind}`;
  }
  return { rack, kind };
}

/** An entry that passes checks 1 to 4. */
interface Candidate<K extends RackKindLike, E extends EntryEntity> extends AppliedEntry<K, E> {
  readonly index: number;
}

/**
 * Checks each entry of a Layout_Definition against the Data_Hall's entities and the listed Rows
 * and Racks, and returns the entries to apply and the records of the others. The file header
 * describes the checks.
 */
export function checkLayoutEntries<K extends RackKindLike, E extends EntryEntity>(
  input: LayoutEntriesInput<K, E>,
): LayoutEntriesResult<K, E> {
  const outcomes: (SkippedEntry | Candidate<K, E>)[] = [];
  const candidates: Candidate<K, E>[] = [];

  input.entries.forEach((entry, index) => {
    const entity = input.entities.get(entry.providerId);
    if (entity === undefined || entity.equipmentKind !== entry.equipmentKind) {
      outcomes.push(unmatchedEntry(input.connectionId, input.dataHall, entry));
      return;
    }
    const skip = (reason: LayoutEntrySkipReason, detail: string): void => {
      outcomes.push(skippedEntry(input, entry, entity.key, reason, detail));
    };

    const row = input.listed.rows.get(entry.rowPosition);
    if (row !== undefined && !isRowAllowedBy(entity.rule, row)) {
      const zone =
        row.availabilityZone === null
          ? "holds no Availability_Zone"
          : `holds the Availability_Zone ${row.availabilityZone}`;
      skip(
        "row-outside-allowed-rows",
        `Row ${row.position} ${zone} and is not one of the entity's allowed Rows`,
      );
      return;
    }

    const target = rackOf(entry, row, entity.equipmentKind);
    if (typeof target === "string") {
      skip("rack-kind-mismatch", target);
      return;
    }

    const { height } = entity;
    if (
      !isCount(height) ||
      !isCount(entry.firstSlot) ||
      entry.firstSlot + height - 1 > target.kind.slotCount
    ) {
      skip(
        "slots-beyond-rack",
        `${slotsText(entry, height)} lie outside Rack_Slots 1 to ${target.kind.slotCount} of ${rackText(entry)}`,
      );
      return;
    }

    const candidate: Candidate<K, E> = {
      entry,
      entity,
      rack: target.rack,
      kind: target.kind,
      index,
    };
    outcomes.push(candidate);
    candidates.push(candidate);
  });

  // Check 5: the candidates that share a Rack_Slot or an entity with another candidate.
  const entriesOfEntity = new Map<EntityKey, number>();
  const entriesOfSlot = new Map<ListedRack<K>, Uint32Array>();
  for (const { entry, entity, rack, kind } of candidates) {
    entriesOfEntity.set(entity.key, (entriesOfEntity.get(entity.key) ?? 0) + 1);
    let slots = entriesOfSlot.get(rack);
    if (slots === undefined) {
      slots = new Uint32Array(kind.slotCount);
      entriesOfSlot.set(rack, slots);
    }
    for (let slot = entry.firstSlot; slot < entry.firstSlot + entity.height; slot += 1) {
      slots[slot - 1] = (slots[slot - 1] ?? 0) + 1;
    }
  }
  for (const candidate of candidates) {
    const { entry, entity, rack } = candidate;
    const slots = entriesOfSlot.get(rack);
    let shared = false;
    for (let slot = entry.firstSlot; slot < entry.firstSlot + entity.height; slot += 1) {
      shared ||= (slots?.[slot - 1] ?? 0) > 1;
    }
    if (shared) {
      outcomes[candidate.index] = skippedEntry(
        input,
        entry,
        entity.key,
        "overlaps-other-entry",
        `${slotsText(entry, entity.height)} of ${rackText(entry)} share a Rack_Slot with another entry`,
      );
    } else if ((entriesOfEntity.get(entity.key) ?? 0) > 1) {
      outcomes[candidate.index] = skippedEntry(
        input,
        entry,
        entity.key,
        "overlaps-other-entry",
        "another entry of the Layout_Definition also places the entity's Equipment",
      );
    }
  }

  const applied: AppliedEntry<K, E>[] = [];
  const skipped: SkippedEntry[] = [];
  for (const outcome of outcomes) {
    if ("index" in outcome) {
      const { entry, entity, rack, kind } = outcome;
      applied.push({ entry, entity, rack, kind });
    } else {
      skipped.push(outcome);
    }
  }
  return { applied, skipped };
}
