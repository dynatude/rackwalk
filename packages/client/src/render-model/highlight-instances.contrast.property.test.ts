// Property 18: Every label meets the label contrast (hall-polish design.md; task 10.7).
//
// **Validates: Requirements 9.11, 10.3, 13.10**
//
// The oracle is `onScreenContrast` of `render-model/shading.ts`. Labels (text quads) and highlight
// outlines are drawn unlit, so their colour is `"emissive"`; the surface behind them takes the face
// shade of the face it lies on:
// - the Rack label (top cap) and the Rack_Slot numbers (posts) lie on the Rack_Frame tint of a
//   Rack_Look, checked on every box face;
// - the Row sign lies on the Cooling_Unit's end face, the aisle sign text on its plate, checked on
//   every vertical face;
// - the face labels lie on what `faceInstances` (`equipment-instances.ts`) draws behind them: the
//   face plate in its unit shade (`PLATE_COLOURS`), where no backing is drawn, and the dark label
//   backing (`LABEL_BACKING_COLOUR`) wherever the plate takes a Color_By face colour
//   (`stepPalette(1)` to `stepPalette(256)` and `AVAILABILITY_ZONE_TINTS`; task 10.7, user
//   decision: a dark backing, the palette kept);
// - the overlay text styles sit on opaque overlay surfaces.
// Every outline style (Hover_Outline, Focus_Outline, Selected_Item highlight, Change_Pulse, the
// Association_Highlights, and the See_Through_Outline of each) carries the dark rim of
// `OUTLINE_RIM_PIXELS` on both sides of each line (`highlightCross`, task 10.7, user decision), on
// Equipment and Components and on both edges of each Link rail. Every outline is therefore seen
// against the rim, whatever face, Color_By colour, or Rack_Frame lies beyond it; no outline is
// drawn without the rim, so the rim is the surface that each outline is held to 3 against.
import type { PanelFace } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbStepPalette, FRAME_TINTS } from "../../test/support/arb/hall-palette.js";
import { type PlaneRect, vec3 } from "../geometry/vec.js";
import {
  HALL_COLOURS,
  HALL_TEXT_COLOURS,
  type HallTextColourName,
  OVERLAY_TEXT_STYLES,
} from "../overlays/palette.js";
import { AVAILABILITY_ZONE_TINTS, STEP_PALETTE_MAX, stepPalette } from "./color-by.js";
import { faceInstances, PLAIN_FACE_STYLE, PLATE_COLOURS } from "./equipment-instances.js";
import {
  associationStyle,
  CHANGE_PULSE_STYLE,
  FOCUS_STYLE,
  type HighlightStyle,
  HOVER_STYLE,
  highlightCross,
  LINK_HOLLOW_SHARE,
  OUTLINE_RIM_COLOUR,
  OUTLINE_RIM_PIXELS,
  SELECTED_STYLE,
  seeThroughStyle,
} from "./highlight-instances.js";
import { CUBE_FACES, type CubeFace, onScreenContrast } from "./shading.js";

const LABEL_CONTRAST = 4.5;
const OUTLINE_CONTRAST = 3;
const NUM_RUNS = 1000;

/** A surface colour and the faces on which a label lies over it. */
interface Backdrop {
  readonly name: string;
  readonly colour: string;
  readonly faces: readonly CubeFace[];
}

const VERTICAL: readonly CubeFace[] = ["px", "nx", "pz", "nz"];
const FRONT_REAR: readonly CubeFace[] = ["pz", "nz"];

const FRAME_BACKDROPS: readonly Backdrop[] = FRAME_TINTS.map((t) => ({
  name: t.name,
  colour: t.colour,
  faces: CUBE_FACES,
}));

// ---- Face labels: what `faceInstances` draws behind them -------------------------------------

/** A one-Rack_Slot Equipment face of the 0.480 m face width, facing +z. */
const FACE_RECT: PlaneRect = {
  center: vec3(0, 0, 0),
  normal: vec3(0, 0, 1),
  right: vec3(1, 0, 0),
  up: vec3(0, 1, 0),
  width: 0.48,
  height: 0.0425,
};
const BOTH_FACES: readonly PanelFace[] = ["front", "rear"];

/**
 * The surface behind the face label and the label's colour, as `faceInstances` lays out a face
 * whose plate takes `plateColour`: the backing where it draws one, else the plate.
 */
function drawnFaceLabel(plateColour: string, colorByFace: boolean, panel: PanelFace) {
  const face = faceInstances(panel, FACE_RECT, {
    health: "Healthy",
    style: PLAIN_FACE_STYLE,
    plateColour,
    colorByFace,
    marker: undefined,
    label: { text: "Resource", faces: BOTH_FACES },
    power: undefined,
  });
  const label = face.labels[0];
  if (label === undefined) throw new Error("faceInstances drew no face label");
  return { surface: face.labelBacking?.color ?? face.plate.color, text: label.color };
}

/** The surface behind a face label on a face of `colour`, named after what it is. */
function faceLabelBackdrop(name: string, colour: string, colorByFace: boolean): Backdrop {
  const { surface } = drawnFaceLabel(colour, colorByFace, "front");
  const rear = drawnFaceLabel(colour, colorByFace, "rear").surface;
  if (rear !== surface) throw new Error(`front and rear of ${name} differ behind the label`);
  return {
    name: surface === colour ? name : `${name} (backing ${surface})`,
    colour: surface,
    faces: FRONT_REAR,
  };
}

/** The face plates in their unit shades, under the Color_By_Mode None: no backing. */
const PLATE_LABEL_BACKDROPS: readonly Backdrop[] = Object.entries(PLATE_COLOURS).map(
  ([name, colour]) => faceLabelBackdrop(`plate.${name}`, colour, false),
);

/** Every Color_By face colour: the Availability_Zone tints and each distinct step colour. */
const COLOR_BY_FACES: readonly (readonly [string, string])[] = (() => {
  const seen = new Map<string, string>();
  AVAILABILITY_ZONE_TINTS.forEach((colour, i) => {
    if (!seen.has(colour)) seen.set(colour, `availabilityZoneTint.${i}`);
  });
  for (let n = 1; n <= STEP_PALETTE_MAX; n++) {
    stepPalette(n).forEach((colour, i) => {
      if (!seen.has(colour)) seen.set(colour, `stepPalette(${n})[${i}]`);
    });
  }
  return [...seen].map(([colour, name]) => [name, colour] as const);
})();

const COLOR_BY_LABEL_BACKDROPS: readonly Backdrop[] = COLOR_BY_FACES.map(([name, colour]) =>
  faceLabelBackdrop(name, colour, true),
);

const arbColorByFace: fc.Arbitrary<readonly [string, string]> = fc.oneof(
  fc.constantFrom(
    ...AVAILABILITY_ZONE_TINTS.map((c, i) => [`availabilityZoneTint.${i}`, c] as const),
  ),
  arbStepPalette().chain((p) =>
    fc
      .nat({ max: p.colours.length - 1 })
      .map((i) => [`stepPalette(${p.n})[${i}]`, p.colours[i] as string] as const),
  ),
);

/** A face colour with the Color_By flag that goes with it, and the backdrop the model draws. */
const arbFaceLabelBackdrop: fc.Arbitrary<Backdrop> = fc.oneof(
  fc.constantFrom(...PLATE_LABEL_BACKDROPS),
  arbColorByFace.map(([name, colour]) => faceLabelBackdrop(name, colour, true)),
);

/** The surfaces behind each label colour; a new label colour must be given its surfaces here. */
const LABEL_BACKDROPS: Readonly<Record<HallTextColourName, readonly Backdrop[]>> = {
  rackLabel: FRAME_BACKDROPS,
  slotNumber: FRAME_BACKDROPS,
  rowSign: [{ name: "hall.coolingUnit", colour: HALL_COLOURS.coolingUnit, faces: VERTICAL }],
  rowSignDetail: [{ name: "hall.coolingUnit", colour: HALL_COLOURS.coolingUnit, faces: VERTICAL }],
  aisleSign: [{ name: "hall.aisleSign", colour: HALL_COLOURS.aisleSign, faces: VERTICAL }],
  faceLabel: [...PLATE_LABEL_BACKDROPS, ...COLOR_BY_LABEL_BACKDROPS],
};

const LABEL_NAMES = Object.keys(HALL_TEXT_COLOURS) as HallTextColourName[];

function arbLabelBackdrop(name: HallTextColourName): fc.Arbitrary<Backdrop> {
  return name === "faceLabel" ? arbFaceLabelBackdrop : fc.constantFrom(...LABEL_BACKDROPS[name]);
}

// ---- Outlines: the rim around every line -----------------------------------------------------

const IN_VIEW_STYLES: readonly (readonly [string, HighlightStyle])[] = [
  ["hover", HOVER_STYLE],
  ["focus", FOCUS_STYLE],
  ["selected", SELECTED_STYLE],
  ["change-pulse", CHANGE_PULSE_STYLE],
  ...[0, 1, 2, 3, 4, 5].map((k) => [`association(${k})`, associationStyle(k)] as const),
];

const OUTLINE_STYLES: readonly (readonly [string, HighlightStyle])[] = [
  ...IN_VIEW_STYLES,
  ...IN_VIEW_STYLES.map(
    ([name, style]) => [`see-through(${name})`, seeThroughStyle(style)] as const,
  ),
];

/** The outline against the rim beside it: both unlit. */
function outlineOverRim(colour: string): number {
  return onScreenContrast(
    { colour, face: "emissive" },
    { colour: OUTLINE_RIM_COLOUR, face: "emissive" },
  );
}

/**
 * The rim that `highlightCross` draws beside each edge of the lit band of a line of half width
 * `halfPixels`: undefined where every pixel within `OUTLINE_RIM_PIXELS` beyond each edge is rim,
 * else the first offset where it is not.
 */
function missingRim(halfPixels: number, hollow: number): string | undefined {
  const inner = hollow * halfPixels;
  const steps = 8;
  for (let i = 1; i <= steps; i++) {
    const t = (OUTLINE_RIM_PIXELS * i) / steps;
    if (highlightCross(halfPixels + t, halfPixels, hollow) !== "rim") return `outer +${t}`;
    if (highlightCross(-(halfPixels + t), halfPixels, hollow) !== "rim") return `outer -${t}`;
    if (hollow > 0 && inner - t > 0 && highlightCross(inner - t, halfPixels, hollow) !== "rim") {
      return `inner -${t}`;
    }
  }
  if (highlightCross(halfPixels, halfPixels, hollow) !== "lit") return "edge not lit";
  return undefined;
}

// ---- Sweeps -------------------------------------------------------------------------------------

function contrastOver(colour: string, backdrop: Backdrop, face: CubeFace): number {
  return onScreenContrast({ colour, face: "emissive" }, { colour: backdrop.colour, face });
}

interface Failure {
  readonly what: string;
  readonly over: string;
  readonly face: CubeFace | "emissive";
  readonly ratio: number;
}

/** Every pair below `min`, worst first. */
function sweep(
  items: readonly (readonly [string, string])[],
  backdropsOf: (what: string) => readonly Backdrop[],
  min: number,
): Failure[] {
  const failures: Failure[] = [];
  for (const [what, colour] of items) {
    for (const backdrop of backdropsOf(what)) {
      for (const face of backdrop.faces) {
        const ratio = contrastOver(colour, backdrop, face);
        if (ratio < min) failures.push({ what, over: backdrop.name, face, ratio });
      }
    }
  }
  return failures.sort((a, b) => a.ratio - b.ratio);
}

function summary(failures: readonly Failure[]): { count: number; worst: Failure | undefined } {
  return { count: failures.length, worst: failures[0] };
}

describe("Property 18: Every label meets the label contrast", () => {
  it("draws every Hall_View label at least 4.5 against the surface behind it", () => {
    fc.assert(
      fc.property(
        fc
          .constantFrom(...LABEL_NAMES)
          .chain((name) =>
            arbLabelBackdrop(name).chain((backdrop) =>
              fc.constantFrom(...backdrop.faces).map((face) => ({ name, backdrop, face })),
            ),
          ),
        ({ name, backdrop, face }) => {
          const ratio = contrastOver(HALL_TEXT_COLOURS[name], backdrop, face);
          expect(ratio, `${name} over ${backdrop.name} on ${face}`).toBeGreaterThanOrEqual(
            LABEL_CONTRAST,
          );
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("holds 4.5 for every label colour over every surface behind it (full sweep)", () => {
    const failures = sweep(
      LABEL_NAMES.map((name) => [name, HALL_TEXT_COLOURS[name]] as const),
      (name) => LABEL_BACKDROPS[name as HallTextColourName],
      LABEL_CONTRAST,
    );
    expect(summary(failures)).toEqual({ count: 0, worst: undefined });
  });

  it("draws the face label colour that faceInstances lays out at least 4.5 over its plate or backing", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constantFrom(...Object.values(PLATE_COLOURS)).map((c) => [c, false] as const),
          arbColorByFace.map(([, c]) => [c, true] as const),
        ),
        fc.constantFrom(...BOTH_FACES),
        ([colour, colorByFace], panel) => {
          const { surface, text } = drawnFaceLabel(colour, colorByFace, panel);
          const ratio = onScreenContrast(
            { colour: text, face: "emissive" },
            { colour: surface, face: panel === "front" ? "pz" : "nz" },
          );
          expect(ratio, `${text} over ${surface} (face ${colour})`).toBeGreaterThanOrEqual(
            LABEL_CONTRAST,
          );
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("draws every overlay text style at least 4.5 against its opaque surface", () => {
    fc.assert(
      fc.property(fc.constantFrom(...OVERLAY_TEXT_STYLES), (style) => {
        const ratio = onScreenContrast(
          { colour: style.text, face: "emissive" },
          { colour: style.background, face: "emissive" },
        );
        expect(ratio, style.name).toBeGreaterThanOrEqual(LABEL_CONTRAST);
      }),
      { numRuns: 100 },
    );
  });

  it("draws the rim beside both edges of every outline line, at every line width", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...OUTLINE_STYLES),
        fc.boolean(),
        fc.double({ min: 0, max: 40, noNaN: true }),
        ([name, style], onLink, extra) => {
          // The half width in pixels: at least half the least pixel width, as the vertex shader
          // takes it, and wider where the world width covers more pixels.
          const halfPixels = (onLink ? style.linkMinPixels : style.lineMinPixels) / 2 + extra;
          const hollow = onLink ? LINK_HOLLOW_SHARE : 0;
          expect(missingRim(halfPixels, hollow), `${name} at ${halfPixels} px`).toBeUndefined();
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("draws every outline style at least 3 against the rim around it (full sweep)", () => {
    const failures: Failure[] = [];
    for (const [name, style] of OUTLINE_STYLES) {
      const ratio = outlineOverRim(style.colour);
      if (ratio < OUTLINE_CONTRAST) {
        failures.push({ what: name, over: OUTLINE_RIM_COLOUR, face: "emissive", ratio });
      }
    }
    failures.sort((a, b) => a.ratio - b.ratio);
    expect(summary(failures)).toEqual({ count: 0, worst: undefined });
  });
});
