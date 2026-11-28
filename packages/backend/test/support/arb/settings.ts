// fast-check arbitraries for Rackwalk_Settings (access-and-audit tasks.md, tasks 8.7, 8.10, and
// 11.x; design.md, design choice 15, Property 15; Req 1.15, 1.16).
//
// - `arbRackwalkSettings` gives settings within the ranges of hall-view design choice 27 and of
//   `rackwalkSettingsSchema`: both ends of each numeric range and values between them; a
//   Focus_Switch_Key of 1 to 32 UTF-16 code units without surrounding white space, from function
//   key names, single non-ASCII characters, combining sequences, characters outside the BMP, and
//   exactly 32 code units; and a `viewLayersOn` of 0 to 256 entries whose keys have 1 to 128
//   code units, among them keys that are Object.prototype members (`__proto__`, `constructor`),
//   keys of exactly 128 code units, and keys with quotes, control characters, U+0000, and U+2028.
//   Some settings serialize to more than the 16 KiB that `PUT /api/settings` takes.
// - `arbInvalidSettings` gives values that each break the settings in one known way: a number
//   just outside its range, NaN, an infinity, a value of the wrong type, a Focus_Switch_Key that is
//   empty, too long, or surrounded by white space, a `viewLayersOn` of 257 entries, with an empty
//   or too long key, a value that is no boolean, or no object, an unknown key, or a missing key.
//   Each stays invalid after a JSON round trip, which turns NaN and the infinities into `null` and
//   drops `undefined`.
// - `isWithinSettingsRanges` checks a value against the ranges directly, without the schema, so a
//   test can check what the schema accepts.
//
// The strings are well-formed UTF-16: a client sends its settings as UTF-8 JSON.
import {
  COMPONENT_DRAW_DISTANCE_RANGE,
  FOCUS_SWITCH_KEY_MAX_LENGTH,
  type RackwalkSettings,
  type RackwalkSettingsRange,
  VIEW_LAYER_KEY_MAX_LENGTH,
  VIEW_LAYERS_ON_MAX_ENTRIES,
  WALKING_SPEED_RANGE,
} from "@rackwalk/contract";
import fc from "fast-check";

/** The keys of `RackwalkSettings`, sorted. */
export const SETTINGS_KEYS: readonly (keyof RackwalkSettings)[] = Object.freeze([
  "componentDrawDistance",
  "focusSwitchKey",
  "reducedDetailMode",
  "reducedMotion",
  "viewLayersOn",
  "walkingSpeed",
]);

/** `viewLayersOn` keys that are members of Object.prototype. */
export const PROTOTYPE_MEMBER_KEYS: readonly string[] = Object.freeze([
  "__proto__",
  "constructor",
  "toString",
  "hasOwnProperty",
]);

// ---------------------------------------------------------------------------------------------
// Settings within their ranges
// ---------------------------------------------------------------------------------------------

/** A number within `range`: either end, or any double between them. */
export function arbInRange(range: Readonly<RackwalkSettingsRange>): fc.Arbitrary<number> {
  return fc.oneof(
    { arbitrary: fc.constantFrom(range.min, range.max), weight: 2 },
    { arbitrary: fc.integer({ min: Math.ceil(range.min), max: Math.floor(range.max) }), weight: 1 },
    { arbitrary: fc.double({ min: range.min, max: range.max, noNaN: true }), weight: 3 },
  );
}

const FOCUS_KEYS = [
  "F6",
  "F1",
  "F12",
  "Escape",
  "Tab",
  "a",
  "ß",
  "é",
  "e\u0301",
  "日",
  "😀",
  "a b",
  "k".repeat(FOCUS_SWITCH_KEY_MAX_LENGTH),
  "😀".repeat(FOCUS_SWITCH_KEY_MAX_LENGTH / 2),
] as const;

/** A Focus_Switch_Key that the schema accepts. */
export const arbFocusSwitchKey: fc.Arbitrary<string> = fc.oneof(
  { arbitrary: fc.constantFrom(...FOCUS_KEYS), weight: 2 },
  {
    arbitrary: fc
      .string({ unit: "grapheme", minLength: 1, maxLength: 8 })
      .map((value) => value.trim())
      .filter((value) => value.length >= 1 && value.length <= FOCUS_SWITCH_KEY_MAX_LENGTH),
    weight: 2,
  },
  {
    arbitrary: fc
      .string({ unit: "grapheme-ascii", minLength: 1, maxLength: FOCUS_SWITCH_KEY_MAX_LENGTH })
      .map((value) => value.trim())
      .filter((value) => value.length >= 1),
    weight: 1,
  },
);

const VIEW_LAYER_KEYS = [
  "Network",
  "Generic",
  "Compute",
  "network-topology",
  ...PROTOTYPE_MEMBER_KEYS,
  " ",
  'a"b',
  "a\\b",
  "\u0000",
  "\n",
  "\u2028",
  "\uFEFF",
  "日本",
  "😀",
  "n".repeat(VIEW_LAYER_KEY_MAX_LENGTH),
  "日".repeat(VIEW_LAYER_KEY_MAX_LENGTH),
  "😀".repeat(VIEW_LAYER_KEY_MAX_LENGTH / 2),
] as const;

export interface ViewLayersOnOptions {
  /** Keys never to generate, such as `__proto__` for a path that rejects it. */
  readonly excludeKeys?: readonly string[];
}

/** A `viewLayersOn` key that the schema accepts. */
export function arbViewLayerKey(options: ViewLayersOnOptions = {}): fc.Arbitrary<string> {
  const exclude = new Set(options.excludeKeys ?? []);
  return fc
    .oneof(
      { arbitrary: fc.constantFrom(...VIEW_LAYER_KEYS), weight: 1 },
      { arbitrary: fc.string({ unit: "grapheme", minLength: 1, maxLength: 12 }), weight: 3 },
      { arbitrary: fc.string({ unit: "grapheme-ascii", minLength: 1, maxLength: 24 }), weight: 2 },
    )
    .filter(
      (key) => key.length >= 1 && key.length <= VIEW_LAYER_KEY_MAX_LENGTH && !exclude.has(key),
    );
}

/** A `viewLayersOn` of 0 to 256 entries, at times exactly 256, as a plain object. */
export function arbViewLayersOn(
  options: ViewLayersOnOptions = {},
): fc.Arbitrary<Record<string, boolean>> {
  const key = arbViewLayerKey(options);
  return fc
    .oneof(
      { arbitrary: fc.integer({ min: 0, max: 8 }), weight: 6 },
      { arbitrary: fc.integer({ min: 9, max: VIEW_LAYERS_ON_MAX_ENTRIES - 1 }), weight: 1 },
      { arbitrary: fc.constant(VIEW_LAYERS_ON_MAX_ENTRIES), weight: 1 },
    )
    .chain((count) =>
      fc.tuple(
        fc.uniqueArray(key, { minLength: count, maxLength: count }),
        fc.array(fc.boolean(), { minLength: count, maxLength: count }),
      ),
    )
    .map(([keys, values]) =>
      // `Object.fromEntries` defines own properties, so `__proto__` stays an ordinary entry.
      Object.fromEntries(keys.map((name, index) => [name, values[index] ?? true])),
    );
}

/** Rackwalk_Settings within their ranges (file header). */
export function arbRackwalkSettings(
  options: ViewLayersOnOptions = {},
): fc.Arbitrary<RackwalkSettings> {
  // Plain objects, as `JSON.parse` builds them; `fc.record` builds some without a prototype.
  return fc.record(
    {
      walkingSpeed: arbInRange(WALKING_SPEED_RANGE),
      reducedMotion: fc.boolean(),
      focusSwitchKey: arbFocusSwitchKey,
      componentDrawDistance: arbInRange(COMPONENT_DRAW_DISTANCE_RANGE),
      viewLayersOn: arbViewLayersOn(options),
      reducedDetailMode: fc.boolean(),
    },
    { noNullPrototype: true },
  );
}

// ---------------------------------------------------------------------------------------------
// Settings broken in one known way
// ---------------------------------------------------------------------------------------------

function arbOutOfRange(range: Readonly<RackwalkSettingsRange>): fc.Arbitrary<unknown> {
  return fc.oneof(
    fc.double({ max: range.min, maxExcluded: true, noNaN: true }),
    fc.double({ min: range.max, minExcluded: true, noNaN: true }),
    fc.constantFrom(Number.NaN, String(range.min), null, true),
  );
}

const arbNotBoolean: fc.Arbitrary<unknown> = fc.constantFrom("false", "true", 0, 1, null, []);

const arbBadFocusSwitchKey: fc.Arbitrary<unknown> = fc.oneof(
  fc.constantFrom(
    "",
    "k".repeat(FOCUS_SWITCH_KEY_MAX_LENGTH + 1),
    " F6",
    "F6 ",
    "F6\t",
    "\nF6",
    "\u00A0F6",
    "\uFEFFF6",
    " ",
    6,
    null,
  ),
  fc.string({ minLength: FOCUS_SWITCH_KEY_MAX_LENGTH + 1, maxLength: 40 }),
);

const arbBadViewLayersOn: fc.Arbitrary<unknown> = fc.oneof(
  fc.constant(
    Object.fromEntries(
      Array.from({ length: VIEW_LAYERS_ON_MAX_ENTRIES + 1 }, (_, index) => [
        `layer-${index}`,
        true,
      ]),
    ),
  ),
  fc.constant({ "": true }),
  fc.constant({ ["n".repeat(VIEW_LAYER_KEY_MAX_LENGTH + 1)]: false }),
  fc.constant({ Network: "on" }),
  fc.constant({ Network: 1 }),
  fc.constant({ Network: true, Generic: null }),
  fc.constantFrom(null, [], [["Network", true]], "Network", 1, true),
);

type Breakage =
  | { readonly kind: "replace"; readonly key: keyof RackwalkSettings; readonly value: unknown }
  | { readonly kind: "missing"; readonly key: keyof RackwalkSettings }
  | { readonly kind: "unknown-key"; readonly key: string; readonly value: unknown };

const arbBreakage: fc.Arbitrary<Breakage> = fc.oneof(
  arbOutOfRange(WALKING_SPEED_RANGE).map((value) => ({
    kind: "replace" as const,
    key: "walkingSpeed" as const,
    value,
  })),
  arbOutOfRange(COMPONENT_DRAW_DISTANCE_RANGE).map((value) => ({
    kind: "replace" as const,
    key: "componentDrawDistance" as const,
    value,
  })),
  fc
    .tuple(fc.constantFrom("reducedMotion" as const, "reducedDetailMode" as const), arbNotBoolean)
    .map(([key, value]) => ({ kind: "replace" as const, key, value })),
  arbBadFocusSwitchKey.map((value) => ({
    kind: "replace" as const,
    key: "focusSwitchKey" as const,
    value,
  })),
  arbBadViewLayersOn.map((value) => ({
    kind: "replace" as const,
    key: "viewLayersOn" as const,
    value,
  })),
  fc.constantFrom(...SETTINGS_KEYS).map((key) => ({ kind: "missing" as const, key })),
  fc
    .tuple(
      fc.constantFrom("theme", "walkingspeed", "WalkingSpeed", "settings", "version"),
      fc.jsonValue(),
    )
    .map(([key, value]) => ({ kind: "unknown-key" as const, key, value })),
);

/** One invalid settings value and how it was broken (file header). */
export interface InvalidSettingsCase {
  readonly value: Record<string, unknown>;
  readonly breakage: Breakage;
}

/** Settings within their ranges, broken in one known way (file header). */
export const arbInvalidSettings: fc.Arbitrary<InvalidSettingsCase> = fc
  .tuple(arbRackwalkSettings(), arbBreakage)
  .map(([settings, breakage]) => {
    const value: Record<string, unknown> = { ...settings };
    switch (breakage.kind) {
      case "replace":
        value[breakage.key] = breakage.value;
        break;
      case "missing":
        delete value[breakage.key];
        break;
      case "unknown-key":
        value[breakage.key] = breakage.value;
        break;
    }
    return { value, breakage };
  });

// ---------------------------------------------------------------------------------------------
// The range check without the schema
// ---------------------------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function inRange(value: unknown, range: Readonly<RackwalkSettingsRange>): boolean {
  return (
    typeof value === "number" && Number.isFinite(value) && value >= range.min && value <= range.max
  );
}

/**
 * Whether `value` is a plain object with exactly the keys of `RackwalkSettings`, each within the
 * ranges of hall-view design choice 27 and design choice 15.
 */
export function isWithinSettingsRanges(value: unknown): value is RackwalkSettings {
  if (!isPlainObject(value)) return false;
  if (JSON.stringify(Object.keys(value).sort()) !== JSON.stringify(SETTINGS_KEYS)) return false;
  const { focusSwitchKey, viewLayersOn } = value;
  return (
    inRange(value.walkingSpeed, WALKING_SPEED_RANGE) &&
    inRange(value.componentDrawDistance, COMPONENT_DRAW_DISTANCE_RANGE) &&
    typeof value.reducedMotion === "boolean" &&
    typeof value.reducedDetailMode === "boolean" &&
    typeof focusSwitchKey === "string" &&
    focusSwitchKey.length >= 1 &&
    focusSwitchKey.length <= FOCUS_SWITCH_KEY_MAX_LENGTH &&
    focusSwitchKey.trim() === focusSwitchKey &&
    isPlainObject(viewLayersOn) &&
    Object.keys(viewLayersOn).length <= VIEW_LAYERS_ON_MAX_ENTRIES &&
    Object.entries(viewLayersOn).every(
      ([key, on]) =>
        key.length >= 1 && key.length <= VIEW_LAYER_KEY_MAX_LENGTH && typeof on === "boolean",
    )
  );
}
