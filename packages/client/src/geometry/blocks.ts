// Assignment of the Rows of a Data_Hall to zone blocks (design choice 29; Requirement 11,
// criteria 1 and 3 to 5). Pure: reads only `id`, `position`, and `availabilityZone` of each Row,
// never changes the Layout, and imports neither `three` nor the DOM (design choice 3).
import type { RowId } from "@rackwalk/contract";

/** `zone:` followed by the zone name, or `regional`, so a zone named `regional` cannot clash. */
export type BlockId = string & { readonly __brand: "BlockId" };
export type BlockKind = "zone" | "regional";

/** The output of assignBlocks, before placement (design choice 29). */
export interface BlockAssignment {
  id: BlockId;
  kind: BlockKind;
  /** null exactly for the Regional_Block. */
  availabilityZone: string | null;
  /** In position order. */
  rows: RowId[];
}

export const REGIONAL_BLOCK_ID = "regional" as BlockId;

export function zoneBlockId(zone: string): BlockId {
  return `zone:${zone}` as BlockId;
}

/** Orders Rows and Racks by `position`, then by identifier in code-unit order. */
export function byPositionThenId(
  a: { position: number; id: string },
  b: { position: number; id: string },
): number {
  if (a.position !== b.position) return a.position - b.position;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The fields of a Row that `assignBlocks` reads. */
export interface BlockRowInput {
  id: RowId;
  position: number;
  availabilityZone: string | null;
}

/**
 * Groups the Rows into one Zone_Block per Availability_Zone, in the order of each zone's first Row
 * by position, and one Regional_Block for the Rows without an Availability_Zone, inserted at index
 * ceil(k / 2) of the k Zone_Blocks.
 */
export function assignBlocks(rows: readonly BlockRowInput[]): BlockAssignment[] {
  const sorted = [...rows].sort(byPositionThenId);
  const zones = new Map<string, BlockAssignment>();
  let regional: BlockAssignment | undefined;
  for (const row of sorted) {
    const zone = row.availabilityZone;
    if (zone === null) {
      regional ??= { id: REGIONAL_BLOCK_ID, kind: "regional", availabilityZone: null, rows: [] };
      regional.rows.push(row.id);
      continue;
    }
    let block = zones.get(zone);
    if (block === undefined) {
      block = { id: zoneBlockId(zone), kind: "zone", availabilityZone: zone, rows: [] };
      zones.set(zone, block);
    }
    block.rows.push(row.id);
  }
  const blocks = [...zones.values()];
  if (regional !== undefined) blocks.splice(Math.ceil(blocks.length / 2), 0, regional);
  return blocks;
}
