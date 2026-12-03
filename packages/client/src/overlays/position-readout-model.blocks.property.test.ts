// Property 47: The Position_Readout and the Guided_Walk name the block (hall-polish design.md;
// task 45.4). Over zoned Data_Halls of `arbZonedDataHall` laid out by `placeHall` with options of
// `arbGeometryOptions`, and floor points of `arbFloorPoint`. Outside the Block_Aisles a plain
// reference finds the nearest Row: the least distance along z to a Row footprint, over the Rows in
// (block index, `indexInBlock`) order so that ties go to the first. The legs are those of
// `walkLegs(benchmarkWalk(geometry, state), geometry)`, sampled strictly inside each leg, because
// a leg's end on a Block_Aisle edge belongs to the Block_Aisle.
//
// **Validates: Requirements 10.14, 10.19, 10.20, 20.6**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbFloorPoint } from "../../test/support/arb/floor-point.js";
import { arbGeometryOptions, standaloneLayoutAndState } from "../../test/support/arb/geometry.js";
import { REGION_NAME } from "../../test/support/arb/hall-state.js";
import { arbZonedDataHall } from "../../test/support/arb/zoned-hall.js";
import { benchmarkWalk, walkLegs, walkPoseAt } from "../bench/benchmark-walk.js";
import {
  type BlockPlacement,
  blockOfRow,
  type HallGeometry,
  placeHall,
} from "../geometry/place-hall.js";
import { rectContains, toFloor, type Vec2 } from "../geometry/vec.js";
import { NO_AVAILABILITY_ZONE_TEXT } from "../render-model/static-hall.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import {
  blockAt,
  blockText,
  positionReadout,
  positionReadoutText,
} from "./position-readout-model.js";

const arbHall = fc
  .tuple(arbZonedDataHall({ maxRows: 12 }), arbGeometryOptions())
  .map(([{ dataHall, racksPerRow }, options]) => {
    const geometry = placeHall(dataHall, { ...options, racksPerRow });
    const state = fromLayoutAndState({ ...standaloneLayoutAndState(dataHall), dataHall });
    return { geometry, state, regionName: dataHall.regionName };
  });

const arbHallAndPoint = arbHall.chain(({ geometry }) =>
  arbFloorPoint(geometry).map((p) => ({ geometry, p })),
);

/** The reference block outside the Block_Aisles: that of the Row nearest `p` along the hall. */
function referenceBlock(geometry: HallGeometry, p: Vec2): BlockPlacement | null {
  const rows = [...geometry.rows.values()]
    .map((row) => ({ row, block: blockOfRow(geometry, row.id) }))
    .filter((r): r is { row: typeof r.row; block: BlockPlacement } => r.block !== undefined)
    .sort((a, b) => a.block.index - b.block.index || a.row.indexInBlock - b.row.indexInBlock);
  let best: BlockPlacement | null = null;
  let bestD = Number.POSITIVE_INFINITY;
  for (const { row, block } of rows) {
    const d = Math.max(0, row.footprint.minZ - p.z, p.z - row.footprint.maxZ);
    if (d < bestD) {
      bestD = d;
      best = block;
    }
  }
  return best;
}

function blockById(geometry: HallGeometry, id: string): BlockPlacement {
  const block = geometry.blocks.find((b) => b.id === id);
  if (block === undefined) throw new Error(`missing block ${id}`);
  return block;
}

/** The block part of the readout at `p`, "" where it has none, as the captions take it. */
const blockPart = (geometry: HallGeometry, p: Vec2): string =>
  positionReadout(geometry, p, "").block ?? "";

describe("Property 47: The Position_Readout and the Guided_Walk name the block", () => {
  it("names the Block_Aisle and its blocks, or the block of the nearest Row", () => {
    fc.assert(
      fc.property(arbHallAndPoint, ({ geometry, p }) => {
        const readout = positionReadout(geometry, p, REGION_NAME);
        const aisle = geometry.blockAisles.find((a) => rectContains(a.rect, p));
        if (aisle !== undefined) {
          const [near, far] = aisle.between.map((id) => blockById(geometry, id));
          if (near === undefined || far === undefined)
            throw new Error("Block_Aisle without blocks");
          expect(near.index).toBeLessThan(far.index);
          expect(readout.place).toBe("block-aisle");
          expect(readout.block).toBe(
            `Block aisle between ${blockText(near)} and ${blockText(far)}`,
          );
          expect(readout.crossing).toBe(rectContains(aisle.crossing, p));
          expect(blockAt(geometry, p)).toMatchObject({ kind: "block-aisle", aisle });
        } else {
          const reference = referenceBlock(geometry, p);
          expect(readout.crossing).toBe(false);
          expect(readout.block).toBe(reference === null ? null : blockText(reference));
          const at = blockAt(geometry, p);
          expect(at === null ? null : at.kind === "block" ? at.block.id : "aisle").toBe(
            reference?.id ?? null,
          );
        }
        if (readout.block !== null) {
          expect(positionReadoutText(readout).startsWith(`${REGION_NAME} · ${readout.block}`)).toBe(
            true,
          );
        }
      }),
      { numRuns: 200 },
    );
  });

  it("names a Zone_Block by its Zone_Label and the Regional_Block by the fixed text", () => {
    fc.assert(
      fc.property(arbHall, ({ geometry, regionName }) => {
        for (const block of geometry.blocks) {
          const zone = block.availabilityZone;
          // The Zone_Label (hall-polish Requirement 41, criterion 1), alone where it already holds
          // the word "zone", so that no block reads "Zone westeurope zone 2" (decisions item 105).
          const label =
            zone === null ? null : /^[0-9]+$/.test(zone) ? `${regionName} zone ${zone}` : zone;
          expect(blockText(block)).toBe(
            label === null
              ? NO_AVAILABILITY_ZONE_TEXT
              : /\bzone\b/i.test(label)
                ? label
                : `Zone ${label}`,
          );
        }
      }),
      { numRuns: 100 },
    );
  });

  it("keeps each Guided_Walk leg within one block or Block_Aisle and prefixes its caption", () => {
    fc.assert(
      fc.property(arbHall, ({ geometry, state }) => {
        const walk = benchmarkWalk(geometry, state);
        for (const leg of walkLegs(walk, geometry)) {
          if (leg.block !== "") expect(leg.caption.startsWith(`${leg.block}. `)).toBe(true);
          for (const f of [0.01, 0.25, 0.5, 0.75, 0.99]) {
            const pose = walkPoseAt(walk, leg.start + f * leg.duration);
            expect(blockPart(geometry, toFloor(pose.position))).toBe(leg.block);
          }
        }
      }),
      { numRuns: 100 },
    );
  });
});
