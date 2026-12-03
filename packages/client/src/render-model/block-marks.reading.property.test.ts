// Property 43: The names read from the Hall_Entrance and from above (hall-polish design.md;
// task 41.7; task 42.5 adds the Rack-top clause). At the Reference_Resolution (1920×1080), the
// default aisle width of 2.0 m, and the field of view of 60 degrees, from the Hall_Entrance pose
// pitched by ENTRANCE_PITCH (design choice 51; decisions item 113), with `projectedEmPixels`
// through the draw-set `Camera`, over zoned Data_Halls of `arbZonedDataHall` laid out by
// `placeHall` with the default options and the measure of a fixed synthetic atlas. The Rack-top
// texts are taken as the block-mark layer draws them, `RACK_TOP_TEXT_LIFT` above the top face.
//
// **Validates: Requirements 28.7, 28.8, 28.13**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbOverheadPose } from "../../test/support/arb/overhead-pose.js";
import { arbZonedDataHall } from "../../test/support/arb/zoned-hall.js";
import { fixedAtlasLayout } from "../../test/support/glyph-atlas.js";
import {
  DEFAULT_AISLE_WIDTH,
  ENTRANCE_PITCH,
  type HallGeometry,
  type Pose,
  placeHall,
} from "../geometry/place-hall.js";
import {
  add3,
  dot3,
  scale3,
  segmentCrossesBox,
  sub3,
  type Vec3,
  vec3,
  viewBasis,
} from "../geometry/vec.js";
import { RACK_TOP_TEXT_LIFT } from "../renderer/block-mark-layer.js";
import { atlasTextMeasure, layoutText, type TextLabel } from "../renderer/glyph-layout.js";
import { BLOCK_NAME_EM, blockMarkLayout, RACK_TOP_NAME_EM, rackTopLayout } from "./block-marks.js";
import { blockTints } from "./block-tint.js";
import type { Camera } from "./draw-set.js";
import { LABEL_FULL_PIXELS, projectedEmPixels, REFERENCE_PROJECTION } from "./text-size.js";

const EPS = 1e-9;
const atlas = fixedAtlasLayout();
const measure = atlasTextMeasure(atlas);
const HEIGHT = REFERENCE_PROJECTION.viewportHeightPixels;
const FOV = (REFERENCE_PROJECTION.fieldOfViewDegrees * Math.PI) / 180;

const arbGeometry: fc.Arbitrary<HallGeometry> = arbZonedDataHall({ minRows: 1, maxRows: 16 }).map(
  ({ dataHall, racksPerRow }) =>
    placeHall(dataHall, { aisleWidth: DEFAULT_AISLE_WIDTH, racksPerRow }),
);

function cameraAt(pose: Pose): Camera {
  return { pose, fovY: FOV, aspect: 1920 / 1080, near: 0.05, far: 1000 };
}

/** The position in normalized device coordinates of a point, or null on or behind the eye. */
function ndc(camera: Camera, p: Vec3): { x: number; y: number } | null {
  const { forward, right, up } = viewBasis(camera.pose.heading, camera.pose.pitch);
  const rel = sub3(p, camera.pose.position);
  const depth = dot3(rel, forward);
  if (!(depth > camera.near)) return null;
  const t = Math.tan(camera.fovY / 2);
  return { x: dot3(rel, right) / (depth * t * camera.aspect), y: dot3(rel, up) / (depth * t) };
}

interface Glyph {
  centre: Vec3;
  corners: Vec3[];
}

/** The glyph quads of a label in world space, as `labelInstances` places them. */
function glyphs(label: TextLabel): Glyph[] {
  const { center, right, up } = label.frame;
  const sx = label.widthScale ?? 1;
  const at = (x: number, y: number): Vec3 =>
    add3(center, add3(scale3(right, x * sx), scale3(up, y)));
  return layoutText(atlas, label.text, label.height, label.align ?? "center").quads.map((q) => ({
    centre: at(q.x + q.width / 2, q.y + q.height / 2),
    corners: [
      at(q.x, q.y),
      at(q.x + q.width, q.y),
      at(q.x, q.y + q.height),
      at(q.x + q.width, q.y + q.height),
    ],
  }));
}

const inView = (n: { x: number; y: number } | null): boolean =>
  n !== null && Math.abs(n.x) <= 1 + EPS && Math.abs(n.y) <= 1 + EPS;

describe("Property 43: the names read from the Hall_Entrance and from above", () => {
  it("shows the nearest block's cross-aisle name whole from the Hall_Entrance at ≥ 7 px", () => {
    fc.assert(
      fc.property(arbGeometry, (g) => {
        expect(g.options.aisleWidth).toBe(2);
        expect(g.entrance.pitch).toBe(ENTRANCE_PITCH);
        const camera = cameraAt(g.entrance);
        const first = g.blocks[0];
        expect(first).toBeDefined();
        const names = blockMarkLayout(g, blockTints(g), measure).names.filter(
          (n) => n.block === first?.id && n.place === "cross",
        );
        expect(names).toHaveLength(1);
        const label = (names[0] as (typeof names)[number]).label;
        const gs = glyphs(label);
        expect(gs.length).toBeGreaterThan(0);
        for (const glyph of gs) {
          for (const corner of glyph.corners) expect(inView(ndc(camera, corner))).toBe(true);
          const px = projectedEmPixels(camera, HEIGHT, glyph.centre, label.frame.up, label.height);
          expect(px).toBeGreaterThanOrEqual(LABEL_FULL_PIXELS);
        }
      }),
      { numRuns: 100 },
    );
  });

  it("shows every 0.3 m name in the lower half of the Overhead_View at 30 m at ≥ 7 px", () => {
    fc.assert(
      fc.property(
        arbGeometry.chain((g) => fc.tuple(fc.constant(g), arbOverheadPose(g.bounds))),
        ([g, pose]) => {
          const camera = cameraAt(pose);
          for (const { label } of blockMarkLayout(g, blockTints(g), measure).names) {
            if (Math.abs(label.height - BLOCK_NAME_EM) > EPS) continue;
            const gs = glyphs(label);
            const lower = gs.every((glyph) => {
              const n = ndc(camera, glyph.centre);
              return inView(n) && (n as { y: number }).y <= 0;
            });
            if (gs.length === 0 || !lower) continue;
            for (const glyph of gs) {
              const px = projectedEmPixels(
                camera,
                HEIGHT,
                glyph.centre,
                label.frame.up,
                label.height,
              );
              expect(px).toBeGreaterThanOrEqual(LABEL_FULL_PIXELS);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it("reads one Rack-top text of each Row in the lower half of the Overhead_View at ≥ 7 px", () => {
    fc.assert(
      fc.property(
        arbGeometry.chain((g) => fc.tuple(fc.constant(g), arbOverheadPose(g.bounds))),
        ([g, pose]) => {
          const camera = cameraAt(pose);
          const texts = rackTopLayout(g, blockTints(g), measure);
          const lift = vec3(0, RACK_TOP_TEXT_LIFT, 0);
          const lowerHalf = (p: Vec3): boolean => {
            const n = ndc(camera, p);
            return inView(n) && (n as { y: number }).y <= 0;
          };
          // A glyph centre, as drawn above the top face, that no Cable_Tray box hides.
          const readable = (label: TextLabel): boolean => {
            const gs = glyphs(label);
            return (
              gs.length > 0 &&
              gs.every(({ centre }) => {
                const drawn = add3(centre, lift);
                if (!inView(ndc(camera, drawn))) return false;
                if (g.cableTrays.some((t) => segmentCrossesBox(pose.position, drawn, t.box))) {
                  return false;
                }
                const px = projectedEmPixels(
                  camera,
                  HEIGHT,
                  drawn,
                  label.frame.up,
                  RACK_TOP_NAME_EM,
                );
                return px >= LABEL_FULL_PIXELS;
              })
            );
          };
          for (const row of g.rows.values()) {
            if (row.racks.length === 0) continue;
            const racksLower = row.racks.every((id) => {
              const box = g.racks.get(id)?.box;
              if (box === undefined) return false;
              return [box.min.x, box.max.x].every((x) =>
                [box.min.z, box.max.z].every((z) => lowerHalf(vec3(x, box.max.y, z))),
              );
            });
            if (!racksLower) continue;
            const own = texts.filter((t) => t.row === row.id);
            expect(own).toHaveLength(2);
            expect(own.some((t) => readable(t.label))).toBe(true);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
