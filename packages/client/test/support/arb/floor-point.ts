// Floor points of a Hall geometry for the block-naming property (hall-polish tasks.md, task 45.4;
// design.md, Property 47).
//
// `arbFloorPoint(geometry)` draws points inside `geometry.bounds`, weighted toward the places where
// the block part of the Position_Readout changes or is easy to get wrong: the Block_Aisles and
// their edges, their crossings with the cross aisle, the outer aisles between the first or the last
// block and the walls, and the end aisles between the Row ends and the side walls.
import fc from "fast-check";
import type { HallGeometry } from "../../../src/geometry/place-hall.js";
import { type Rect, rectContains, type Vec2, vec2 } from "../../../src/geometry/vec.js";

/** A coordinate from `min` to `max`, with the two ends drawn often. */
function arbCoordinate(min: number, max: number): fc.Arbitrary<number> {
  if (!(max > min)) return fc.constant(min);
  return fc.oneof(
    { weight: 1, arbitrary: fc.constantFrom(min, max) },
    { weight: 4, arbitrary: fc.double({ min, max, noNaN: true, noDefaultInfinity: true }) },
  );
}

/** A point in `r`, edges included. */
function arbPointIn(r: Rect): fc.Arbitrary<Vec2> {
  return fc
    .tuple(arbCoordinate(r.minX, r.maxX), arbCoordinate(r.minZ, r.maxZ))
    .map(([x, z]) => vec2(x, z));
}

/** Points inside the bounds of `geometry`, weighted toward the Block_Aisles and the aisles. */
export function arbFloorPoint(geometry: HallGeometry): fc.Arbitrary<Vec2> {
  const { bounds, blocks, blockAisles, crossAisle } = geometry;
  const choices: { weight: number; arbitrary: fc.Arbitrary<Vec2> }[] = [
    { weight: 3, arbitrary: arbPointIn(bounds) },
  ];
  if (blockAisles.length > 0) {
    const aisle = fc.constantFrom(...blockAisles);
    choices.push(
      { weight: 3, arbitrary: aisle.chain((a) => arbPointIn(a.rect)) },
      { weight: 2, arbitrary: aisle.chain((a) => arbPointIn(a.crossing)) },
    );
  }
  const first = blocks[0];
  const last = blocks[blocks.length - 1];
  const outer: Rect[] = [];
  if (first !== undefined && first.rowsSpan.minZ > bounds.minZ) {
    outer.push({ ...bounds, maxZ: first.rowsSpan.minZ });
  }
  if (last !== undefined && last.rowsSpan.maxZ < bounds.maxZ) {
    outer.push({ ...bounds, minZ: last.rowsSpan.maxZ });
  }
  if (outer.length > 0) {
    choices.push({ weight: 2, arbitrary: fc.constantFrom(...outer).chain(arbPointIn) });
  }
  // The end aisles: near the side walls and beside the cross aisle, anywhere along the hall.
  const ends: Rect[] = [];
  for (const row of geometry.rows.values()) {
    if (row.footprint.minX > bounds.minX) ends.push({ ...bounds, maxX: row.footprint.minX });
    if (row.footprint.maxX < bounds.maxX) ends.push({ ...bounds, minX: row.footprint.maxX });
  }
  ends.push({ ...bounds, minX: crossAisle.minX, maxX: crossAisle.maxX });
  choices.push({ weight: 2, arbitrary: fc.constantFrom(...ends).chain(arbPointIn) });
  return fc.oneof(...choices).filter((p) => rectContains(bounds, p));
}
