// Zone Layouts of Layouts and states (hall-view task 25.12).
//
// `arbLayoutAndState` numbers its Rows zone by zone, so its block order and its Row position
// order agree. `arbZoneLayoutAndState` draws up to five zones, splits them into several Rows
// with a Racks_Per_Row of 1, and with the `interleaved` zone order of task 23.2 renumbers the
// Row positions by a random permutation, so the Rows of one zone need not be neighbours and the
// order of the Zone_Blocks differs from the order of the Row positions.
import type { LayoutAndState, RowId } from "@rackwalk/contract";
import fc from "fast-check";
import { assignBlocks, byPositionThenId } from "../../../src/geometry/blocks.js";
import type { PublicDeclarationSet } from "./declarations.js";
import type { ZoneOrder } from "./geometry.js";
import { arbLayoutAndState, type HallStateOptions } from "./hall-state.js";

/** The state with its Row positions renumbered: Row `i` of the wire list gets `positions[i]`. */
function withRowPositions(state: LayoutAndState, positions: readonly number[]): LayoutAndState {
  return {
    ...state,
    dataHall: {
      ...state.dataHall,
      rows: state.dataHall.rows.map((row, i) => ({
        ...row,
        position: positions[i] ?? row.position,
      })),
    },
  };
}

/**
 * Layouts and states over the set with up to five zones, in the `grouped` order that the
 * generator gives or the `interleaved` order of a random permutation of the Row positions.
 */
export function arbZoneLayoutAndState(
  set: PublicDeclarationSet,
  options: HallStateOptions = {},
): fc.Arbitrary<LayoutAndState> {
  return arbLayoutAndState(set, { maxZones: 5, maxRacksPerRow: 1, ...options }).chain((state) => {
    const n = state.dataHall.rows.length;
    const identity = Array.from({ length: n }, (_, i) => i + 1);
    return fc
      .record({
        order: fc.constantFrom<ZoneOrder>("interleaved", "grouped"),
        permutation: fc.shuffledSubarray(identity, { minLength: n, maxLength: n }),
      })
      .map(({ order, permutation }) =>
        order === "grouped" ? state : withRowPositions(state, permutation),
      );
  });
}

/** The Rows in Row position order. */
export function rowsByPosition(state: LayoutAndState): RowId[] {
  return [...state.dataHall.rows].sort(byPositionThenId).map((row) => row.id);
}

/** Whether the Rows taken block by block come in another order than by Row position. */
export function blockOrderDiffers(state: LayoutAndState): boolean {
  const byBlock = assignBlocks(state.dataHall.rows).flatMap((block) => block.rows);
  const byPosition = rowsByPosition(state);
  return byBlock.some((row, i) => row !== byPosition[i]);
}
