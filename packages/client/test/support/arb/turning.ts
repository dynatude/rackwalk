// fast-check arbitraries for turning (turning-needs-right-button tasks.md, task 1.3; design.md,
// Properties 1 to 4). The property tests of tasks 1.4, 1.5, 2.4, and 4.4 share them.
//
// - `arbTurnPose` draws poses at any floor point, with `arbHeading()` and a pitch within
//   ±`PITCH_LIMIT` (`arbPitch()`, level often).
// - `arbHeldTurns` draws the held turn sets: none, left, right, and both.
// - `arbFrameSeconds` draws frame times: negative, 0, small, around and above `MAX_WALK_SECONDS`,
//   `NaN`, and ±`Infinity`.
// - `arbTurnAngle` draws turn angles: finite non-zero (`arbFiniteTurnAngle`), 0, −0, `NaN`, and
//   ±`Infinity`.
// - `arbScrollPixels`, `arbDeltaX`, `arbDeltaMode`, and `arbCanvasWidth` draw the inputs of the
//   Sideways_Scroll conversion.
// - `arbTurnKeyPress` draws Turn_Key presses (`KeyQ`, `ArrowLeft`, `KeyE`, `ArrowRight`) with any
//   produced character, Shift state, and Ctrl/Alt/Meta state; `arbFocusSwitchKey` draws
//   Focus_Switch_Key values that include the characters a Turn_Key can produce; and
//   `arbTurnKeyCase` pairs a press with a Focus_Switch_Key that sometimes equals its character.
//
// Test support only: nothing under `src/` that is not a test imports this file.
import fc from "fast-check";
import { EYE_HEIGHT, type Pose } from "../../../src/geometry/place-hall.js";
import { vec3 } from "../../../src/geometry/vec.js";
import type { KeyInput } from "../../../src/input/key-map.js";
import {
  MAX_WALK_SECONDS,
  type TurnDirection,
} from "../../../src/navigation/navigation-controller.js";
import { arbHeading, arbPitch } from "./geometry.js";

// ---------------------------------------------------------------------------------------------
// Poses, held turns, frame times, and turn angles
// ---------------------------------------------------------------------------------------------

/** A finite double from `min` to `max`. */
const finite = (min: number, max: number): fc.Arbitrary<number> =>
  fc.double({ min, max, noNaN: true, noDefaultInfinity: true });

/**
 * Poses at any floor point from −1000 m to 1000 m on both axes, at the eye height, with any
 * heading (`arbHeading`, −4π to 4π) and a pitch within ±`PITCH_LIMIT` (`arbPitch`, 0 often).
 */
export function arbTurnPose(): fc.Arbitrary<Pose> {
  return fc
    .record({
      x: fc.oneof(fc.constant(0), finite(-1000, 1000)),
      z: fc.oneof(fc.constant(0), finite(-1000, 1000)),
      heading: arbHeading(),
      pitch: arbPitch(),
    })
    .map(({ x, z, heading, pitch }) => ({ position: vec3(x, EYE_HEIGHT, z), heading, pitch }));
}

/** The four held turn sets, each drawn as a new `Set`. */
export const HELD_TURN_SETS: readonly (readonly TurnDirection[])[] = [
  [],
  ["left"],
  ["right"],
  ["left", "right"],
];

/** The held turn sets: the empty set, `{left}`, `{right}`, and `{left, right}`. */
export function arbHeldTurns(): fc.Arbitrary<ReadonlySet<TurnDirection>> {
  return fc
    .constantFrom(...HELD_TURN_SETS)
    .map((directions) => new Set<TurnDirection>(directions) as ReadonlySet<TurnDirection>);
}

/**
 * Frame times in seconds: negative, 0 and −0, small (up to 50 ms), around `MAX_WALK_SECONDS`
 * (within 1 ms, and exactly), above it (up to 10 minutes), `NaN`, and ±`Infinity`.
 */
export function arbFrameSeconds(): fc.Arbitrary<number> {
  return fc.oneof(
    { weight: 1, arbitrary: finite(-10, -Number.MIN_VALUE) },
    { weight: 1, arbitrary: fc.constantFrom(0, -0) },
    { weight: 4, arbitrary: finite(0, 0.05) },
    {
      weight: 2,
      arbitrary: fc.oneof(
        fc.constant(MAX_WALK_SECONDS),
        finite(MAX_WALK_SECONDS - 0.001, MAX_WALK_SECONDS + 0.001),
      ),
    },
    { weight: 2, arbitrary: finite(MAX_WALK_SECONDS, 600) },
    {
      weight: 1,
      arbitrary: fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
    },
  );
}

/**
 * Finite non-zero turn angles in radians: tiny, a few common turns, and any angle from −8π to 8π.
 */
export function arbFiniteTurnAngle(): fc.Arbitrary<number> {
  return fc
    .oneof(
      fc.constantFrom(
        Number.MIN_VALUE,
        -Number.MIN_VALUE,
        1e-9,
        Math.PI / 2,
        -Math.PI / 2,
        Math.PI,
        -Math.PI,
        2 * Math.PI,
      ),
      finite(-8 * Math.PI, 8 * Math.PI),
    )
    .filter((angle) => angle !== 0);
}

/** Turn angles: finite non-zero often, and 0, −0, `NaN`, and ±`Infinity`. */
export function arbTurnAngle(): fc.Arbitrary<number> {
  return fc.oneof(
    { weight: 4, arbitrary: arbFiniteTurnAngle() },
    {
      weight: 1,
      arbitrary: fc.constantFrom(
        0,
        -0,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
      ),
    },
  );
}

// ---------------------------------------------------------------------------------------------
// The Sideways_Scroll
// ---------------------------------------------------------------------------------------------

/**
 * Finite Scroll_Pixels: 0, whole pixels from −5000 to 5000, and fractional pixels between, as
 * trackpads report them.
 */
export function arbScrollPixels(): fc.Arbitrary<number> {
  return fc.oneof(fc.constant(0), fc.integer({ min: -5000, max: 5000 }), finite(-5000, 5000));
}

/** Wheel `deltaX` values: finite (0 and −0 often), `NaN`, and ±`Infinity`. */
export function arbDeltaX(): fc.Arbitrary<number> {
  return fc.oneof(
    { weight: 4, arbitrary: arbScrollPixels() },
    { weight: 1, arbitrary: fc.constantFrom(0, -0) },
    { weight: 1, arbitrary: finite(-1e6, 1e6) },
    {
      weight: 1,
      arbitrary: fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
    },
  );
}

/** Wheel `deltaMode` values: pixel (0), line (1), page (2), and other integers. */
export function arbDeltaMode(): fc.Arbitrary<number> {
  return fc.oneof(
    { weight: 3, arbitrary: fc.constantFrom(0, 1, 2) },
    { weight: 1, arbitrary: fc.integer() },
  );
}

/** Canvas widths in CSS pixels: 0, negative, and positive, whole and fractional. */
export function arbCanvasWidth(): fc.Arbitrary<number> {
  return fc.oneof(
    fc.constantFrom(0, 1920, 1280),
    fc.integer({ min: -4000, max: -1 }),
    fc.integer({ min: 1, max: 8000 }),
    finite(-4000, 8000),
  );
}

// ---------------------------------------------------------------------------------------------
// Turn_Key presses and Focus_Switch_Key values
// ---------------------------------------------------------------------------------------------

/** The physical code of each Turn_Key and the direction that it turns. */
export const TURN_KEY_CODES: Readonly<Record<string, TurnDirection>> = {
  KeyQ: "left",
  ArrowLeft: "left",
  KeyE: "right",
  ArrowRight: "right",
};

/**
 * The characters that a Turn_Key can produce on common layouts, and the named values of the
 * arrows: Q and E in both cases, the AZERTY "a", Dvorak "'" and ".", the arrows, and a dead key.
 */
export const TURN_KEY_CHARACTERS: readonly string[] = [
  "q",
  "Q",
  "e",
  "E",
  "a",
  "A",
  "'",
  '"',
  ".",
  ">",
  "й",
  "у",
  "ArrowLeft",
  "ArrowRight",
  "Dead",
  "Unidentified",
];

/** Any produced character: the Turn_Key characters often, and any one grapheme. */
export function arbProducedKey(): fc.Arbitrary<string> {
  return fc.oneof(
    { weight: 3, arbitrary: fc.constantFrom(...TURN_KEY_CHARACTERS) },
    { weight: 2, arbitrary: fc.string({ unit: "grapheme", minLength: 1, maxLength: 1 }) },
    { weight: 1, arbitrary: fc.constantFrom(" ", ",", "F6", "PageUp", "End", "Escape") },
  );
}

/** Which Ctrl/Alt/Meta states to draw: none held, at least one held, or any. */
export type CommandModifiers = "none" | "some" | "any";

export interface TurnKeyPress {
  readonly input: KeyInput;
  /** The direction of the press's Turn_Key, by its code. */
  readonly direction: TurnDirection;
}

export interface TurnKeyPressOptions {
  /** The Ctrl/Alt/Meta states to draw; default `"any"`. */
  readonly modifiers?: CommandModifiers;
}

function arbCommandModifiers(
  which: CommandModifiers,
): fc.Arbitrary<Pick<KeyInput, "ctrlKey" | "altKey" | "metaKey">> {
  const none = { ctrlKey: false, altKey: false, metaKey: false };
  const any = fc.record({ ctrlKey: fc.boolean(), altKey: fc.boolean(), metaKey: fc.boolean() });
  if (which === "none") return fc.constant(none);
  if (which === "some") return any.filter((m) => m.ctrlKey || m.altKey || m.metaKey);
  return any;
}

/**
 * Presses of a Turn_Key (`KeyQ`, `ArrowLeft`, `KeyE`, `ArrowRight`) with any produced character,
 * any Shift state, and the Ctrl/Alt/Meta states of `options.modifiers`.
 */
export function arbTurnKeyPress(options: TurnKeyPressOptions = {}): fc.Arbitrary<TurnKeyPress> {
  return fc
    .record({
      code: fc.constantFrom(...Object.keys(TURN_KEY_CODES)),
      key: arbProducedKey(),
      shiftKey: fc.boolean(),
      modifiers: arbCommandModifiers(options.modifiers ?? "any"),
    })
    .map(({ code, key, shiftKey, modifiers }) => ({
      input: { code, key, shiftKey, ...modifiers },
      direction: TURN_KEY_CODES[code] ?? "left",
    }));
}

/**
 * Focus_Switch_Key values: the default F6 and other named keys, the characters a Turn_Key can
 * produce, and any one grapheme.
 */
export function arbFocusSwitchKey(): fc.Arbitrary<string> {
  return fc.oneof(
    { weight: 2, arbitrary: fc.constantFrom("F6", "F2", "F8", "Tab", "`") },
    { weight: 3, arbitrary: fc.constantFrom(...TURN_KEY_CHARACTERS) },
    { weight: 1, arbitrary: fc.string({ unit: "grapheme", minLength: 1, maxLength: 1 }) },
  );
}

export interface TurnKeyCase extends TurnKeyPress {
  readonly focusSwitchKey: string;
}

/**
 * A Turn_Key press and a Focus_Switch_Key that is sometimes the press's own character, in the
 * same or the other case, so that the Focus_Switch_Key binding can win over the Turn_Key.
 */
export function arbTurnKeyCase(options: TurnKeyPressOptions = {}): fc.Arbitrary<TurnKeyCase> {
  return arbTurnKeyPress(options).chain((press) =>
    fc
      .oneof(
        { weight: 3, arbitrary: arbFocusSwitchKey() },
        { weight: 1, arbitrary: fc.constant(press.input.key) },
        {
          weight: 1,
          arbitrary: fc.constantFrom(press.input.key.toUpperCase(), press.input.key.toLowerCase()),
        },
      )
      .map((focusSwitchKey) => ({ ...press, focusSwitchKey })),
  );
}
