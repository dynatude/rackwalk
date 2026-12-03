// Inputs of the beacon sight-line properties (hall-view Property 2, hall-polish Property 5) over the
// zone Layouts of task 23.2: a Racks_Per_Row that every Row fits within, and half of the Layouts
// with every Row that holds Racks filled with empty Racks to that Racks_Per_Row, the longest Row
// and so the hardest case for a far beacon (design choice 11).
import type { DataHall, Rack, RackId } from "@rackwalk/contract";
import fc from "fast-check";
import type { GeometryOptions } from "../../../src/geometry/place-hall.js";
import {
  arbGeometryOptions,
  longestRow,
  RACKS_PER_ROW_DEFAULT,
  RACKS_PER_ROW_MAX,
  RACKS_PER_ROW_MIN,
} from "./geometry.js";

/** The Layout with every Row that holds Racks filled with empty Racks up to position `count`. */
export function fillRowsTo(hall: DataHall, count: number): DataHall {
  return {
    ...hall,
    rows: hall.rows.map((row) => {
      const [first] = row.racks;
      if (first === undefined) return row;
      const filler: Rack[] = [];
      const top = Math.max(...row.racks.map((r) => r.position));
      for (let position = top + 1; position <= count; position++) {
        filler.push({
          id: `${row.id}-fill-${position}` as RackId,
          position,
          rackKind: first.rackKind,
          slotCount: first.slotCount,
          placements: [],
        });
      }
      return { ...row, racks: [...row.racks, ...filler] };
    }),
  };
}

/** A whole Racks_Per_Row that every Row of the Layout fits within: its longest Row, 20, and 50 often. */
export function arbRacksPerRowFor(hall: DataHall): fc.Arbitrary<number> {
  const min = Math.max(RACKS_PER_ROW_MIN, longestRow(hall));
  const often = [min, RACKS_PER_ROW_MAX, ...(min <= RACKS_PER_ROW_DEFAULT ? [20] : [])];
  return fc.oneof(fc.constantFrom(...often), fc.integer({ min, max: RACKS_PER_ROW_MAX }));
}

export interface BeaconCase<T> {
  /** The input with its Layout, filled or not. */
  input: T;
  /** The options of `placeHall`: the aisle widths of `arbGeometryOptions` and the Racks_Per_Row. */
  options: Partial<GeometryOptions>;
  racksPerRow: number;
  /** Whether every Row that holds Racks was filled to `racksPerRow`. */
  filled: boolean;
}

/**
 * Beacon cases over an input that carries a Layout: a Racks_Per_Row that the Layout fits within,
 * the aisle widths of `arbGeometryOptions` (below, at, and above the 1.2 m minimum), and half of
 * the cases with every Row filled to that Racks_Per_Row.
 */
export function arbBeaconCase<T>(
  inputs: fc.Arbitrary<T>,
  hallOf: (input: T) => DataHall,
  withHall: (input: T, hall: DataHall) => T,
): fc.Arbitrary<BeaconCase<T>> {
  return inputs.chain((input) =>
    fc
      .record({
        racksPerRow: arbRacksPerRowFor(hallOf(input)),
        widths: arbGeometryOptions(),
        filled: fc.boolean(),
      })
      .map(({ racksPerRow, widths, filled }) => {
        const { racksPerRow: _ignored, ...aisles } = widths;
        return {
          input: filled ? withHall(input, fillRowsTo(hallOf(input), racksPerRow)) : input,
          options: { ...aisles, racksPerRow },
          racksPerRow,
          filled,
        };
      }),
  );
}
