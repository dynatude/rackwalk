// fast-check arbitraries over the hall palette (hall-polish tasks.md, task 2.6; design.md,
// "The shading model and Base_Lighting", Property 10).
//
// `HALL_PALETTE` lists every colour that the Hall_View draws as a surface: the hall colours of
// `HALL_COLOURS` and the Health_State colours of the Status_LEDs and Rack_Beacon light bands.
// `arbHallPalette` draws one named entry, and `arbSurfaceColour` draws the on-screen colour of one
// entry on one face under Base_Lighting, the input of `applyFog`. The frame tints of the
// registered Rack_Looks are entries too (task 3.3), and `FRAME_TINTS` lists them with the plain
// frame tint for Property 4. The face colours of the registered Color_By_Modes (the `stepPalette`
// palettes that `faceColourFor` asks for) and the Availability_Zone tints are entries too (task
// 4.7); `arbStepPalette` draws any palette that `stepPalette` gives, for Property 9. The Decoration
// colours (task 8.4) are `hall.*` entries already; `DECORATION_COLOURS` names them for Property 2.
import type { HealthState, KindName } from "@rackwalk/contract";
import fc from "fast-check";
import { COMPUTE_CLIENT_PART } from "../../../src/extensions/compute/appearances.js";
import { GENERIC_CLIENT_PART } from "../../../src/extensions/generic/appearances.js";
import { NETWORK_CLIENT_PART } from "../../../src/extensions/network/appearances.js";
import {
  HALL_COLOURS,
  type HallColourName,
  HEALTH_COLOURS,
} from "../../../src/overlays/palette.js";
import {
  buildAppearanceRegistry,
  PLAIN_RACK_LOOK,
  type RackLook,
  resolveRackLook,
} from "../../../src/render-model/appearances.js";
import {
  AVAILABILITY_ZONE_TINTS,
  STEP_PALETTE_MAX,
  stepPalette,
} from "../../../src/render-model/color-by.js";
import { stepsOf } from "../../../src/render-model/quantity.js";
import { CUBE_FACES, onScreenColour, type ShadedFace } from "../../../src/render-model/shading.js";

/** One colour of the hall palette. */
export interface HallPaletteEntry {
  /** Where the colour comes from, such as `hall.rackFrame` or `health.Critical`. */
  readonly name: string;
  /** The opaque `#rrggbb` sRGB base colour. */
  readonly colour: string;
  /** Whether the surface gives off its own light and keeps its colour on every face. */
  readonly emissive: boolean;
  /** Whether the surface is a status light, which takes the fog at half strength (Req 5.11). */
  readonly statusLight: boolean;
}

/** One palette colour as the canvas receives it on one face, before the fog. */
export interface SurfaceColour {
  readonly entry: HallPaletteEntry;
  readonly face: ShadedFace;
  /** `onScreenColour(entry.colour, face)`. */
  readonly onScreen: string;
}

const EMISSIVE_HALL_COLOURS: ReadonlySet<string> = new Set(["lightFixture"]);

/** The client parts that the Rackwalk_Client registers, in the order of `app/bootstrap.ts`. */
const CLIENT_PARTS = [COMPUTE_CLIENT_PART, GENERIC_CLIENT_PART, NETWORK_CLIENT_PART] as const;

/** One frame tint that the Hall_View draws: a registered Rack_Look's, or the plain one. */
export interface FrameTint {
  /** `rackLook.<overview appearance id>`, or `rackLook.plain`. */
  readonly name: string;
  /** The opaque `#rrggbb` frame tint. */
  readonly colour: string;
}

/**
 * The Rack_Looks registered through `buildAppearanceRegistry` from the client parts, each resolved
 * by `resolveRackLook` for a Rack_Kind that names its Overview_Map appearance. Only appearances
 * that the registry keeps and that carry a `rackLook` count.
 */
export const REGISTERED_RACK_LOOKS: readonly RackLook[] = (() => {
  const { registry } = buildAppearanceRegistry(CLIENT_PARTS);
  return CLIENT_PARTS.flatMap((part) => part.appearances.overview ?? [])
    .map((appearance) =>
      resolveRackLook(registry, {
        name: appearance.id as KindName,
        overviewAppearanceId: appearance.id,
      }),
    )
    .filter((look) => look.source === "appearance");
})();

/** The frame tints of the registered Rack_Looks followed by the plain frame tint. */
export const FRAME_TINTS: readonly FrameTint[] = [
  ...REGISTERED_RACK_LOOKS.map((look) => ({
    name: `rackLook.${look.kindName}`,
    colour: look.frameTint,
  })),
  { name: "rackLook.plain", colour: PLAIN_RACK_LOOK.frameTint },
];

/** One frame tint of `FRAME_TINTS`. */
export function arbFrameTint(): fc.Arbitrary<FrameTint> {
  return fc.constantFrom(...FRAME_TINTS);
}

/** One palette that `stepPalette` gives, with the step count it was asked for. */
export interface StepPaletteEntry {
  readonly n: number;
  readonly colours: readonly string[];
}

/** A whole number from 1 to `STEP_PALETTE_MAX`, the sizes that `stepPalette` accepts. */
export const arbStepPaletteSize: fc.Arbitrary<number> = fc.integer({
  min: 1,
  max: STEP_PALETTE_MAX,
});

/** One palette of `stepPalette`, of any accepted size. */
export function arbStepPalette(): fc.Arbitrary<StepPaletteEntry> {
  return arbStepPaletteSize.map((n) => ({ n, colours: stepPalette(n) }));
}

/**
 * The palettes that the registered Color_By_Modes of the client parts draw: for each mode,
 * `stepPalette` of its scale's step count plus one, the size that `faceColourFor` asks for.
 */
export const REGISTERED_STEP_PALETTES: readonly (StepPaletteEntry & { readonly mode: string })[] =
  (() => {
    const { registry } = buildAppearanceRegistry(CLIENT_PARTS);
    return registry.colorByModes().map(({ mode }) => {
      const n = Math.min(stepsOf(mode.scale) + 1, STEP_PALETTE_MAX);
      return { mode: mode.id, n, colours: stepPalette(n) };
    });
  })();

/** One tint of `AVAILABILITY_ZONE_TINTS`. */
export function arbAvailabilityZoneTint(): fc.Arbitrary<string> {
  return fc.constantFrom(...AVAILABILITY_ZONE_TINTS);
}

export const HALL_PALETTE: readonly HallPaletteEntry[] = [
  ...REGISTERED_STEP_PALETTES.flatMap((palette) =>
    palette.colours.map((colour, step) => ({
      name: `stepPalette.${palette.mode}.${step}`,
      colour,
      emissive: false,
      statusLight: false,
    })),
  ),
  ...AVAILABILITY_ZONE_TINTS.map((colour, i) => ({
    name: `availabilityZoneTint.${i}`,
    colour,
    emissive: false,
    statusLight: false,
  })),
  ...REGISTERED_RACK_LOOKS.map((look) => ({
    name: `rackLook.${look.kindName}`,
    colour: look.frameTint,
    emissive: false,
    statusLight: false,
  })),
  ...Object.entries(HALL_COLOURS).map(([name, colour]) => ({
    name: `hall.${name}`,
    colour,
    emissive: EMISSIVE_HALL_COLOURS.has(name),
    statusLight: false,
  })),
  ...(Object.entries(HEALTH_COLOURS) as [HealthState, string][]).map(([state, colour]) => ({
    name: `health.${state}`,
    colour,
    emissive: true,
    statusLight: true,
  })),
];

/** One named entry of the hall palette. */
export function arbHallPalette(): fc.Arbitrary<HallPaletteEntry> {
  return fc.constantFrom(...HALL_PALETTE);
}

/**
 * The `HALL_COLOURS` names of the Decoration (hall-polish design choice 7; Requirement 1,
 * criterion 8): the Cold_Aisle and Hot_Aisle tints, the walls, the door, the Cooling_Units, the
 * aisle sign plates, the floor tiles, the ceiling, and the Light_Fixtures.
 */
export const DECORATION_COLOUR_NAMES = [
  "coldAisle",
  "hotAisle",
  "wall",
  "door",
  "coolingUnit",
  "aisleSign",
  "floorTile",
  "ceiling",
  "lightFixture",
] as const satisfies readonly HallColourName[];

/** The hall palette entries of the Decoration colours, in the order of `DECORATION_COLOUR_NAMES`. */
export const DECORATION_COLOURS: readonly HallPaletteEntry[] = DECORATION_COLOUR_NAMES.map(
  (name) => {
    const entry = HALL_PALETTE.find((e) => e.name === `hall.${name}`);
    if (entry === undefined) throw new Error(`hall.${name} is not in the hall palette`);
    return entry;
  },
);

/** One Decoration colour of `DECORATION_COLOURS`. */
export function arbDecorationColour(): fc.Arbitrary<HallPaletteEntry> {
  return fc.constantFrom(...DECORATION_COLOURS);
}

/** One palette colour on one face: emissive entries on `"emissive"`, others on any box face. */
export function arbSurfaceColour(): fc.Arbitrary<SurfaceColour> {
  return arbHallPalette().chain((entry) =>
    (entry.emissive
      ? fc.constant<ShadedFace>("emissive")
      : fc.constantFrom<ShadedFace>(...CUBE_FACES)
    ).map((face) => ({ entry, face, onScreen: onScreenColour(entry.colour, face) })),
  );
}
