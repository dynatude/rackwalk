// The Rackwalk_Settings of one User, shared by the Rackwalk_Client and the Rackwalk_Backend
// (access-and-audit design.md, design choice 15; Data Models, "Contract: Rackwalk_Settings").
//
// The type, the ranges, and the defaults moved here unchanged from the client's
// `packages/client/src/settings/settings.ts` (hall-view design choice 27), which re-exports them,
// so the backend validates a stored or submitted value with the same ranges that the client uses.
// `rackwalkSettingsSchema` checks a whole settings object at once: the backend uses it for
// `PUT /api/settings` and for the rows of `user_settings`. The client keeps its field-by-field
// `sanitizeSettings` and `applyPatch`, which drop a bad field to its default instead of rejecting
// the object.
import { z } from "zod";
import type { ExpectTrue, IsJson } from "./json.js";

/** The per-User settings of the Rackwalk_Client (hall-view design.md, "Settings"). */
export interface RackwalkSettings {
  /** Meters per second, 0.5 to 5, default 1.5 (hall-view design choice 27; hall-view Req 2.1). */
  walkingSpeed: number;
  /** Whether the User asks for reduced motion in the Rackwalk_Settings (hall-view Req 9.5). */
  reducedMotion: boolean;
  /** The `KeyboardEvent.key` of the Focus_Switch_Key, default "F6" (hall-view design choice 10). */
  focusSwitchKey: string;
  /** Meters, 2 to 40, default 10 (hall-view design choice 27). */
  componentDrawDistance: number;
  /** Whether each View_Layer is on, keyed by Extension name (hall-view design choice 28). */
  viewLayersOn: Record<string, boolean>;
  /** Whether the Reduced_Detail_Mode is on; only the User changes it (hall-view Req 8.5, 8.6). */
  reducedDetailMode: boolean;
}

/** A closed numeric range of one Rackwalk_Setting, inclusive at both ends. */
export interface RackwalkSettingsRange {
  min: number;
  max: number;
}

/** The walking speed range in meters per second (hall-view design choice 27). */
export const WALKING_SPEED_RANGE: Readonly<RackwalkSettingsRange> = Object.freeze({
  min: 0.5,
  max: 5,
});
/** The Component_Draw_Distance range in meters (hall-view design choice 27). */
export const COMPONENT_DRAW_DISTANCE_RANGE: Readonly<RackwalkSettingsRange> = Object.freeze({
  min: 2,
  max: 40,
});
/** The longest Focus_Switch_Key value accepted; `KeyboardEvent.key` values are short. */
export const FOCUS_SWITCH_KEY_MAX_LENGTH = 32;

/** The most View_Layer entries that `viewLayersOn` may hold (design choice 15). */
export const VIEW_LAYERS_ON_MAX_ENTRIES = 256;
/** The longest Extension name accepted as a `viewLayersOn` key (design choice 15). */
export const VIEW_LAYER_KEY_MAX_LENGTH = 128;

/** The defaults of hall-view design choice 27 and the glossary. */
export const DEFAULT_SETTINGS: Readonly<RackwalkSettings> = Object.freeze({
  walkingSpeed: 1.5,
  reducedMotion: false,
  focusSwitchKey: "F6",
  componentDrawDistance: 10,
  viewLayersOn: Object.freeze({}) as Record<string, boolean>,
  reducedDetailMode: false,
});

function rangeNumber(range: Readonly<RackwalkSettingsRange>) {
  // Zod 4 numbers reject NaN and the infinities, so the value is finite.
  return z.number().min(range.min).max(range.max);
}

/** Whether a value is a plain object, as `JSON.parse` builds one. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * The entries of `viewLayersOn`. The value is checked as a list of entries and rebuilt with
 * `Object.fromEntries`, which defines own properties, because `z.record` assigns each entry to
 * its output and so drops a key such as `__proto__`, which the client keeps as an ordinary
 * Extension name (`packages/client/src/settings/settings.ts`, `viewLayersFrom`).
 */
const viewLayersOnSchema = z
  .custom<Record<string, unknown>>(isPlainObject, {
    message: "viewLayersOn is not an object.",
  })
  .transform((value) => Object.entries(value))
  .pipe(
    z
      .array(z.tuple([z.string().min(1).max(VIEW_LAYER_KEY_MAX_LENGTH), z.boolean()]))
      .max(VIEW_LAYERS_ON_MAX_ENTRIES, {
        message: `viewLayersOn holds more than ${VIEW_LAYERS_ON_MAX_ENTRIES} entries.`,
      }),
  )
  .transform((entries): Record<string, boolean> => Object.fromEntries(entries));

/**
 * A whole `RackwalkSettings` object within the ranges of hall-view design choice 27 (design
 * choice 15). Strict: an unknown key is rejected. The Focus_Switch_Key is 1 to
 * `FOCUS_SWITCH_KEY_MAX_LENGTH` characters without leading or trailing white space, as the
 * client's field check accepts it, and `viewLayersOn` holds at most `VIEW_LAYERS_ON_MAX_ENTRIES`
 * boolean entries whose keys have 1 to `VIEW_LAYER_KEY_MAX_LENGTH` characters.
 */
export const rackwalkSettingsSchema = z.strictObject({
  walkingSpeed: rangeNumber(WALKING_SPEED_RANGE),
  reducedMotion: z.boolean(),
  focusSwitchKey: z
    .string()
    .min(1)
    .max(FOCUS_SWITCH_KEY_MAX_LENGTH)
    .refine((value) => value.trim() === value, {
      message: "The Focus_Switch_Key has leading or trailing white space.",
    }),
  componentDrawDistance: rangeNumber(COMPONENT_DRAW_DISTANCE_RANGE),
  viewLayersOn: viewLayersOnSchema,
  reducedDetailMode: z.boolean(),
});

// ---------------------------------------------------------------------------------------------
// Compile-time checks
// ---------------------------------------------------------------------------------------------

// The settings travel to the Rackwalk_Client and into SQLite as JSON.
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type SettingsIsJson = ExpectTrue<IsJson<RackwalkSettings>>;

// The schema's output is exactly `RackwalkSettings`, so a parsed value needs no cast.
type SchemaOutput = z.output<typeof rackwalkSettingsSchema>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type SchemaMatchesSettings = ExpectTrue<
  [SchemaOutput] extends [RackwalkSettings]
    ? [RackwalkSettings] extends [SchemaOutput]
      ? true
      : false
    : false
>;
