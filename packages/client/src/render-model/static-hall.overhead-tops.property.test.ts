// Property 44: The Overhead_View tints only the Rack tops (hall-polish design.md; task 42.6).
// Over zoned Data_Halls of `arbZonedDataHall` laid out by `placeHall`, every Color_By_Mode, every
// frame tint, and both states of the Overhead_View. The static-hall model holds both colours of
// each box; the box shader (`renderer/static-hall.ts`) takes `topColour` for the +y face while
// `overheadTops` is 1 and `color` otherwise, which `drawnFaceColour` restates.
//
// As implemented in task 42.2, only a Rack_Frame box whose top face lies at RACK_HEIGHT (the top
// cap) takes the `rackTop` tone; the side panels end at the slots' top, under the cap, and keep
// the frame tint. The task text named the side panels too; this test checks the implemented rule.
import { COLOR_BY_MODES, type HallHealth, type KindName } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbFrameTint } from "../../test/support/arb/hall-palette.js";
import { arbZonedDataHall } from "../../test/support/arb/zoned-hall.js";
import { fixedAtlasLayout } from "../../test/support/glyph-atlas.js";
import { placeHall, RACK_HEIGHT } from "../geometry/place-hall.js";
import { atlasTextMeasure } from "../renderer/glyph-layout.js";
import { rackTopColours, rackTopLayout } from "./block-marks.js";
import { blockTints } from "./block-tint.js";
import {
  type BoxInstance,
  buildStaticHall,
  plainRackLookOf,
  type TextMeasure,
} from "./static-hall.js";

const measure: TextMeasure = (text, height) => text.length * 0.6 * height;
const ATLAS_MEASURE = atlasTextMeasure(fixedAtlasLayout());
const EMPTY_HEALTH: HallHealth = {
  dataHall: { state: "Healthy" },
  rows: {},
  racks: {},
  equipment: {},
  items: {},
};
const FACES = ["px", "nx", "py", "ny", "pz", "nz"] as const;
type Face = (typeof FACES)[number];

/** The colour that the box shader gives `face` of `box` (`overheadTops` 1 when `overhead`). */
function drawnFaceColour(box: BoxInstance, face: Face, overhead: boolean): string {
  return overhead && face === "py" ? (box.topColour ?? box.color) : box.color;
}

const keyOf = (
  b: { center: { x: number; y: number; z: number } },
  s: { x: number; y: number; z: number },
) => [b.center.x, b.center.y, b.center.z, s.x, s.y, s.z].map((v) => v.toFixed(6)).join(",");

describe("Property 44: The Overhead_View tints only the Rack tops", () => {
  // **Validates: Requirements 28.11, 28.14**
  it("gives the top faces at the Rack height the rackTop tone only while the Overhead_View is active", () => {
    fc.assert(
      fc.property(
        arbZonedDataHall({ maxRows: 8 }),
        fc.constantFrom(...COLOR_BY_MODES),
        arbFrameTint(),
        ({ dataHall, racksPerRow }, mode, frameTint) => {
          const geometry = placeHall(dataHall, { racksPerRow });
          const tints = blockTints(geometry);
          const tops = rackTopColours(geometry, tints);
          const lookOf = (kindName: KindName) => ({
            ...plainRackLookOf(kindName),
            frameTint: frameTint.colour,
          });
          const model = buildStaticHall(geometry, { health: EMPTY_HEALTH }, measure, lookOf, {
            availabilityZoneMode: mode === "availability-zone",
          });

          // Each Rack_Frame box of each Rack, by its centre and size; the top cap apart.
          const frameRack = new Map<
            string,
            { top: string | undefined; topAtRackHeight: boolean }
          >();
          const topCaps = new Set<string>();
          for (const rack of geometry.racks.values()) {
            const { sidePanels, posts, topCap, plinth } = rack.frame;
            for (const b of [
              ...sidePanels,
              posts.frontLeft,
              posts.frontRight,
              posts.rearLeft,
              posts.rearRight,
              topCap,
              plinth,
            ]) {
              const center = {
                x: (b.min.x + b.max.x) / 2,
                y: (b.min.y + b.max.y) / 2,
                z: (b.min.z + b.max.z) / 2,
              };
              const size = { x: b.max.x - b.min.x, y: b.max.y - b.min.y, z: b.max.z - b.min.z };
              const key = keyOf({ center }, size);
              frameRack.set(key, {
                top: tops.get(rack.id),
                topAtRackHeight: Math.abs(b.max.y - RACK_HEIGHT) < 1e-6,
              });
              if (b === topCap) topCaps.add(key);
            }
          }

          // Collect the mismatches and assert once: one `expect` per face is too slow at this size.
          let capsSeen = 0;
          const wrong: string[] = [];
          for (const box of model.boxes) {
            const key = keyOf(box, box.size);
            const frame = frameRack.get(key);
            if (frame !== undefined && box.color !== frameTint.colour) wrong.push(`${key} tint`);
            if (topCaps.has(key)) {
              capsSeen++;
              if (frame?.topAtRackHeight !== true) wrong.push(`${key} cap below the Rack height`);
            }
            for (const face of FACES) {
              // Inactive: every face keeps its own colour (the frame tint for the Rack_Frame).
              if (drawnFaceColour(box, face, false) !== box.color) wrong.push(`${key} ${face} off`);
              const top = frame?.top;
              const expected =
                face === "py" && frame?.topAtRackHeight === true && top !== undefined
                  ? top
                  : box.color;
              if (drawnFaceColour(box, face, true) !== expected) wrong.push(`${key} ${face} on`);
            }
          }
          expect(wrong).toEqual([]);
          // Every top cap is drawn, and each Rack in a tinted block gets its rackTop tone on it.
          expect(capsSeen).toBe(geometry.racks.size);
          for (const rack of geometry.racks.values()) {
            const row = geometry.rows.get(rack.row);
            expect(tops.get(rack.id)).toBe(
              row === undefined ? undefined : tints.get(row.block)?.rackTop,
            );
          }

          // `buildStaticHall` takes no Overhead_View input, so the Rack label lines (and the
          // Equipment face colours, which `equipment-instances.ts` builds without it either) are
          // the same in both states. The static hall draws no Rack-top text in either state: the
          // block-mark layer alone draws those, only while the Overhead_View is active (task 42.3).
          const topTexts = new Set(
            rackTopLayout(geometry, tints, ATLAS_MEASURE).map((t) => t.label.text),
          );
          const onTopFace = model.labels.filter(
            (label) =>
              label.frame.normal.y > 0.5 &&
              Math.abs(label.frame.center.y - RACK_HEIGHT) < 0.01 &&
              topTexts.has(label.text),
          );
          expect(onTopFace).toEqual([]);
        },
      ),
      { numRuns: 100 },
    );
  });
});
