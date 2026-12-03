// Property 42: The floor marks and the Rack-top texts are laid out as the criteria place them
// (hall-polish design.md; task 41.6, the strip, floor-name, and fit clauses; task 42.4 adds the
// Rack-top clauses). Over zoned Data_Halls of `arbZonedDataHall` laid out by `placeHall` with
// options of `arbGeometryOptions`, the Block_Tints of `blockTints`, and the measure of a fixed
// synthetic atlas.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbGeometryOptions } from "../../test/support/arb/geometry.js";
import { REGION_NAME } from "../../test/support/arb/hall-state.js";
import { arbZonedDataHall } from "../../test/support/arb/zoned-hall.js";
import { fixedAtlasLayout } from "../../test/support/glyph-atlas.js";
import { type HallGeometry, placeHall, RACK_HEIGHT } from "../geometry/place-hall.js";
import type { Rect } from "../geometry/vec.js";
import { atlasTextMeasure } from "../renderer/glyph-layout.js";
import {
  BLOCK_NAME_EM,
  BLOCK_OUTLINE_WIDTH,
  blockMarkLayout,
  NAME_END_MARGIN,
  NAME_MIN_WIDTH_SCALE,
  RACK_TOP_NAME_EM,
  rackTopLayout,
} from "./block-marks.js";
import { blockTints } from "./block-tint.js";
import { shortRowName } from "./short-names.js";
import { zoneLabel } from "./zone-label.js";

/** The Region of every hall of `arbZonedDataHall`, from which the Zone_Labels are formed. */
const regionName = REGION_NAME;

const EPS = 1e-6;
const measure = atlasTextMeasure(fixedAtlasLayout());

const arbZonedGeometry: fc.Arbitrary<HallGeometry> = fc
  .tuple(arbZonedDataHall({ minRows: 1, maxRows: 16 }), arbGeometryOptions())
  .map(([{ dataHall, racksPerRow }, options]) => placeHall(dataHall, { ...options, racksPerRow }));

/** Whether the open interiors of two rectangles overlap. */
function overlaps(a: Rect, b: Rect): boolean {
  return (
    a.minX < b.maxX - EPS && b.minX < a.maxX - EPS && a.minZ < b.maxZ - EPS && b.minZ < a.maxZ - EPS
  );
}

function boxRect(box: { min: { x: number; z: number }; max: { x: number; z: number } }): Rect {
  return { minX: box.min.x, minZ: box.min.z, maxX: box.max.x, maxZ: box.max.z };
}

describe("Property 42: the floor marks are laid out as the criteria place them", () => {
  it("lays four strips on each outline and three fitted names per block", () => {
    fc.assert(
      fc.property(arbZonedGeometry, (g) => {
        const layout = blockMarkLayout(g, blockTints(g), measure);
        const obstacles: Rect[] = [
          ...[...g.rows.values()].map((r) => r.footprint),
          ...g.decoration.coolingUnits.map((u) => boxRect(u.box)),
          ...g.decoration.temperatureAisles.map((t) => t.rect),
        ];
        const a = g.options.aisleWidth;
        const c = g.options.crossAisleWidth;
        const half = BLOCK_OUTLINE_WIDTH / 2;

        for (const block of g.blocks) {
          const o = block.outline;

          // Strips: four, 0.1 m wide, centred on one edge each, clear of every obstacle.
          const strips = layout.strips.filter((s) => s.block === block.id);
          expect(strips).toHaveLength(4);
          const edges = { minZ: 0, maxZ: 0, minX: 0, maxX: 0 };
          for (const { rect: r } of strips) {
            const w = r.maxX - r.minX;
            const d = r.maxZ - r.minZ;
            if (Math.abs(d - BLOCK_OUTLINE_WIDTH) < EPS && w > BLOCK_OUTLINE_WIDTH) {
              const cz = (r.minZ + r.maxZ) / 2;
              expect(r.minX).toBeLessThanOrEqual(o.minX + EPS);
              expect(r.maxX).toBeGreaterThanOrEqual(o.maxX - EPS);
              if (Math.abs(cz - o.minZ) < EPS) edges.minZ++;
              else if (Math.abs(cz - o.maxZ) < EPS) edges.maxZ++;
            } else {
              expect(w).toBeCloseTo(BLOCK_OUTLINE_WIDTH, 9);
              const cx = (r.minX + r.maxX) / 2;
              expect(r.minZ).toBeLessThanOrEqual(o.minZ + half + EPS);
              expect(r.maxZ).toBeGreaterThanOrEqual(o.maxZ - half - EPS);
              if (Math.abs(cx - o.minX) < EPS) edges.minX++;
              else if (Math.abs(cx - o.maxX) < EPS) edges.maxX++;
            }
            for (const ob of obstacles) expect(overlaps(r, ob)).toBe(false);
          }
          expect(edges).toEqual({ minZ: 1, maxZ: 1, minX: 1, maxX: 1 });

          // Names: three, with the zone's text, Bold and fitted to their places.
          const names = layout.names.filter((n) => n.block === block.id);
          expect(names).toHaveLength(3);
          // The Zone_Label (hall-polish Requirement 41, criteria 1, 7, and 8).
          const text = zoneLabel(regionName, block.availabilityZone);
          for (const { place, label } of names) {
            expect(label.text).toBe(text);
            expect(label.weight).toBe("bold");
            expect(label.frame.normal).toEqual({ x: 0, y: 1, z: 0 });
            const ws = label.widthScale ?? 1;
            expect(ws).toBeGreaterThanOrEqual(NAME_MIN_WIDTH_SCALE - EPS);
            expect(ws).toBeLessThanOrEqual(1);
            if (ws > NAME_MIN_WIDTH_SCALE + EPS) expect(label.height).toBeCloseTo(BLOCK_NAME_EM, 9);
            else expect(label.height).toBeLessThanOrEqual(BLOCK_NAME_EM + EPS);
            const ext = measure.extent(label.text, label.height, "center");
            const drawn = (ext.right - ext.left) * ws;
            const length = place === "cross" ? c : o.maxZ - o.minZ;
            expect(drawn).toBeLessThanOrEqual(length - 2 * NAME_END_MARGIN + EPS);
          }

          const cross = names.filter((n) => n.place === "cross");
          expect(cross).toHaveLength(1);
          const cl = (cross[0] as (typeof names)[number]).label;
          expect(cl.frame.center.x).toBeCloseTo(block.crossEntries[0].x, 9);
          expect(cl.frame.center.z - cl.height / 2).toBeCloseTo(o.minZ + a, 9);
          expect(cl.frame.up).toEqual({ x: 0, y: 0, z: 1 });

          const midZ = (o.minZ + o.maxZ) / 2;
          for (const [place, sign] of [
            ["near-wall", -1],
            ["far-wall", 1],
          ] as const) {
            const wall = names.filter((n) => n.place === place);
            expect(wall).toHaveLength(1);
            const l = (wall[0] as (typeof names)[number]).label;
            expect(l.frame.up).toEqual({ x: sign, y: 0, z: 0 });
            expect(l.frame.center.z).toBeCloseTo(midZ, 9);
            // The em box lies inside the outline, its wall side toward the wall of `sign`.
            const wallSide = l.frame.center.x + (sign * l.height) / 2;
            const inner = l.frame.center.x - (sign * l.height) / 2;
            for (const x of [wallSide, inner]) {
              expect(x).toBeGreaterThan(o.minX);
              expect(x).toBeLessThan(o.maxX);
            }
          }
        }
      }),
      { numRuns: 100 },
    );
  });

  it("lays two fitted Rack-top texts per Row with Racks, beside the Cable_Tray", () => {
    fc.assert(
      fc.property(arbZonedGeometry, (g) => {
        const tints = blockTints(g);
        const texts = rackTopLayout(g, tints, measure);
        const floorNames = blockMarkLayout(g, tints, measure).names;

        // No other label lies on a top face: no floor name sits at the Rack top.
        for (const { label } of floorNames) expect(label.frame.center.y).toBeLessThan(RACK_HEIGHT);

        const rowsWithRacks = [...g.rows.values()].filter((r) => r.racks.length > 0);
        expect(texts).toHaveLength(2 * rowsWithRacks.length);
        for (const row of rowsWithRacks) {
          const mine = texts.filter((t) => t.row === row.id);
          expect(mine).toHaveLength(2);
          expect(new Set(mine.map((t) => t.side))).toEqual(new Set(["minZ", "maxZ"]));
          const f = row.footprint;
          const tray = row.tray.box;
          const centreZ = (f.minZ + f.maxZ) / 2;
          const text = `${shortRowName(row.id, g.dataHallId)} · ${zoneLabel(
            regionName,
            row.availabilityZone,
          )}`;
          for (const { side, label } of mine) {
            expect(label.text).toBe(text);
            expect(label.weight).toBe("bold");
            const { center, up, normal, right } = label.frame;
            expect(normal).toEqual({ x: 0, y: 1, z: 0 });
            expect(center.y).toBeCloseTo(RACK_HEIGHT, 9);
            // Along the Row (the Row runs along x), up toward the centre line.
            expect(Math.abs(right.x)).toBeCloseTo(1, 9);
            expect(up.x).toBeCloseTo(0, 9);
            const sign = side === "minZ" ? 1 : -1;
            expect(up.z).toBeCloseTo(sign, 9);
            expect(Math.sign(centreZ - center.z)).toBe(sign);
            // The em box lies outside the tray's width and inside the footprint. With the 1.0 m
            // Rack, the strip between the tray's edge and the Rack's edge is 0.3 m wide, so a
            // 0.28 m text leaves 10 mm at each edge (hall-polish Requirement 39, criterion 6).
            const lo = center.z - label.height / 2;
            const hi = center.z + label.height / 2;
            const STRIP_MARGIN = 0.01;
            if (side === "minZ") {
              expect(hi).toBeLessThanOrEqual(tray.min.z - STRIP_MARGIN + EPS);
              expect(lo).toBeGreaterThanOrEqual(f.minZ + STRIP_MARGIN - EPS);
            } else {
              expect(lo).toBeGreaterThanOrEqual(tray.max.z + STRIP_MARGIN - EPS);
              expect(hi).toBeLessThanOrEqual(f.maxZ - STRIP_MARGIN + EPS);
            }
            expect(lo).toBeGreaterThanOrEqual(f.minZ - EPS);
            expect(hi).toBeLessThanOrEqual(f.maxZ + EPS);

            // Fit: Bold, widthScale 0.6 to 1, 0.28 m unless narrowed to 0.6, within the footprint
            // length less the end margins.
            const ws = label.widthScale ?? 1;
            expect(ws).toBeGreaterThanOrEqual(NAME_MIN_WIDTH_SCALE - EPS);
            expect(ws).toBeLessThanOrEqual(1);
            if (ws > NAME_MIN_WIDTH_SCALE + EPS)
              expect(label.height).toBeCloseTo(RACK_TOP_NAME_EM, 9);
            else expect(label.height).toBeLessThanOrEqual(RACK_TOP_NAME_EM + EPS);
            const ext = measure.extent(label.text, label.height, "center");
            const drawn = (ext.right - ext.left) * ws;
            expect(drawn).toBeLessThanOrEqual(f.maxX - f.minX - 2 * NAME_END_MARGIN + EPS);
            expect(center.x - drawn / 2).toBeGreaterThanOrEqual(f.minX + NAME_END_MARGIN - EPS);
            expect(center.x + drawn / 2).toBeLessThanOrEqual(f.maxX - NAME_END_MARGIN + EPS);
          }
        }
      }),
      { numRuns: 100 },
    );
  });
});
