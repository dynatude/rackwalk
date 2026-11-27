// The Rackwalk_Settings of one User (hall-view design.md, Components and Interfaces, "Settings";
// design choices 8, 27, and 28; Requirement 2, criterion 1; Requirement 8, criteria 5 and 6;
// Requirement 9, criterion 5; Requirement 10, criteria 13 to 15 and 22).
//
// Until access-and-audit, the settings live in the browser under one versioned key, behind the
// `Settings` interface, which access-and-audit replaces with a backend-backed store (design
// choice 8). `LocalStorageSettings` reads the stored settings once, when it is created, so a new
// Session is a new `LocalStorageSettings` over the same storage.
//
// Stored values are checked field by field: a field that is missing, malformed, or out of the
// range of design choice 27 drops to its default, and the other fields keep their stored values.
// A storage that throws on access (a security or quota error) or holds text that is not JSON
// yields the defaults; nothing here throws because of what the storage holds or does.
//
// `viewLayersOn` is keyed by Extension name (`ExtensionDeclarationPublic.name`, design choice 28).
// A View_Layer absent from it is on (design choice 27).
//
// The module is pure apart from the injected storage: it imports neither `three` nor the DOM
// globals (design choice 3).
import type { ExtensionDeclarationPublic } from "@rackwalk/contract";

/** The per-User settings of the Rackwalk_Client (design.md, "Settings"). */
export interface RackwalkSettings {
  /** Meters per second, 0.5 to 5, default 1.5 (design choice 27; Req 2.1). */
  walkingSpeed: number;
  /** Whether the User asks for reduced motion in the Rackwalk_Settings (Req 9.5). */
  reducedMotion: boolean;
  /** The `KeyboardEvent.key` of the Focus_Switch_Key, default "F6" (design choice 10). */
  focusSwitchKey: string;
  /** Meters, 2 to 40, default 10 (design choice 27). */
  componentDrawDistance: number;
  /** Whether each View_Layer is on, keyed by Extension name (design choice 28). */
  viewLayersOn: Record<string, boolean>;
  /** Whether the Reduced_Detail_Mode is on; only the User changes it (Req 8.5, 8.6). */
  reducedDetailMode: boolean;
}

/** The store of the Rackwalk_Settings (design.md, "Settings"; design choice 8). */
export interface Settings {
  get(): RackwalkSettings;
  update(patch: Partial<RackwalkSettings>): void;
}

/** The part of the DOM `Storage` interface that `LocalStorageSettings` uses. */
export interface SettingsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** A closed numeric range, inclusive at both ends. */
export interface Range {
  min: number;
  max: number;
}

/** The walking speed range in meters per second (design choice 27). */
export const WALKING_SPEED_RANGE: Readonly<Range> = Object.freeze({ min: 0.5, max: 5 });
/** The Component_Draw_Distance range in meters (design choice 27). */
export const COMPONENT_DRAW_DISTANCE_RANGE: Readonly<Range> = Object.freeze({ min: 2, max: 40 });
/** The longest Focus_Switch_Key value accepted; `KeyboardEvent.key` values are short. */
export const FOCUS_SWITCH_KEY_MAX_LENGTH = 32;

/** The storage key; the version suffix changes when the stored shape changes (design choice 8). */
export const SETTINGS_STORAGE_KEY = "rackwalk.settings.v1";

/** The defaults of design choice 27 and the glossary. */
export const DEFAULT_SETTINGS: Readonly<RackwalkSettings> = Object.freeze({
  walkingSpeed: 1.5,
  reducedMotion: false,
  focusSwitchKey: "F6",
  componentDrawDistance: 10,
  viewLayersOn: Object.freeze({}) as Record<string, boolean>,
  reducedDetailMode: false,
});

/** A fresh copy of the defaults, safe for the caller to change. */
export function defaultSettings(): RackwalkSettings {
  return copySettings(DEFAULT_SETTINGS);
}

function inRange(value: unknown, range: Readonly<Range>): value is number {
  return (
    typeof value === "number" && Number.isFinite(value) && value >= range.min && value <= range.max
  );
}

function isFocusSwitchKey(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= FOCUS_SWITCH_KEY_MAX_LENGTH &&
    value.trim() === value
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The boolean entries of a stored `viewLayersOn`; an entry whose value is not a boolean is left
 * out, so that View_Layer is on. `Object.fromEntries` defines own properties, so a key such as
 * `__proto__` stays an ordinary entry.
 */
function viewLayersFrom(value: unknown): Record<string, boolean> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
    ),
  );
}

/**
 * The settings that a stored value holds: each field that is missing, malformed, or out of range
 * takes its default (design choice 27). Accepts any value, including the result of `JSON.parse`.
 */
export function sanitizeSettings(value: unknown): RackwalkSettings {
  const stored = isRecord(value) ? value : {};
  return {
    walkingSpeed: inRange(stored.walkingSpeed, WALKING_SPEED_RANGE)
      ? stored.walkingSpeed
      : DEFAULT_SETTINGS.walkingSpeed,
    reducedMotion:
      typeof stored.reducedMotion === "boolean"
        ? stored.reducedMotion
        : DEFAULT_SETTINGS.reducedMotion,
    focusSwitchKey: isFocusSwitchKey(stored.focusSwitchKey)
      ? stored.focusSwitchKey
      : DEFAULT_SETTINGS.focusSwitchKey,
    componentDrawDistance: inRange(stored.componentDrawDistance, COMPONENT_DRAW_DISTANCE_RANGE)
      ? stored.componentDrawDistance
      : DEFAULT_SETTINGS.componentDrawDistance,
    viewLayersOn: viewLayersFrom(stored.viewLayersOn),
    reducedDetailMode:
      typeof stored.reducedDetailMode === "boolean"
        ? stored.reducedDetailMode
        : DEFAULT_SETTINGS.reducedDetailMode,
  };
}

/**
 * `current` with the valid fields of `patch` applied. A patch field that is malformed or out of
 * range is ignored and the current value stays, so a bad patch never resets a setting.
 */
export function applyPatch(
  current: RackwalkSettings,
  patch: Partial<RackwalkSettings>,
): RackwalkSettings {
  const next = copySettings(current);
  if (inRange(patch.walkingSpeed, WALKING_SPEED_RANGE)) next.walkingSpeed = patch.walkingSpeed;
  if (typeof patch.reducedMotion === "boolean") next.reducedMotion = patch.reducedMotion;
  if (isFocusSwitchKey(patch.focusSwitchKey)) next.focusSwitchKey = patch.focusSwitchKey;
  if (inRange(patch.componentDrawDistance, COMPONENT_DRAW_DISTANCE_RANGE)) {
    next.componentDrawDistance = patch.componentDrawDistance;
  }
  if (patch.viewLayersOn !== undefined) next.viewLayersOn = viewLayersFrom(patch.viewLayersOn);
  if (typeof patch.reducedDetailMode === "boolean")
    next.reducedDetailMode = patch.reducedDetailMode;
  return next;
}

function copySettings(settings: Readonly<RackwalkSettings>): RackwalkSettings {
  return { ...settings, viewLayersOn: { ...settings.viewLayersOn } };
}

/**
 * The Rackwalk_Settings in browser storage under `SETTINGS_STORAGE_KEY` (design choice 8). A
 * `null` storage, for a browser that offers none, keeps the settings in memory for the Session.
 */
export class LocalStorageSettings implements Settings {
  readonly #storage: SettingsStorage | null;
  #current: RackwalkSettings;

  constructor(storage: SettingsStorage | null) {
    this.#storage = storage;
    this.#current = this.#read();
  }

  get(): RackwalkSettings {
    return copySettings(this.#current);
  }

  update(patch: Partial<RackwalkSettings>): void {
    this.#current = applyPatch(this.#current, patch);
    this.#write();
  }

  #read(): RackwalkSettings {
    if (this.#storage === null) return defaultSettings();
    let text: string | null;
    try {
      text = this.#storage.getItem(SETTINGS_STORAGE_KEY);
    } catch {
      return defaultSettings();
    }
    if (text === null) return defaultSettings();
    try {
      return sanitizeSettings(JSON.parse(text));
    } catch {
      return defaultSettings();
    }
  }

  #write(): void {
    if (this.#storage === null) return;
    try {
      this.#storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(this.#current));
    } catch {
      // A quota or security error leaves the settings in memory for this Session.
    }
  }
}

/**
 * The browser's `localStorage`, or `null` where reading it throws (a security error) or the
 * environment has none. `host` defaults to `globalThis`; tests pass their own.
 */
export function browserStorage(host: object = globalThis): SettingsStorage | null {
  try {
    const storage: unknown = (host as { localStorage?: unknown }).localStorage;
    if (
      isRecord(storage) &&
      typeof storage.getItem === "function" &&
      typeof storage.setItem === "function" &&
      typeof storage.removeItem === "function"
    ) {
      return storage as unknown as SettingsStorage;
    }
    return null;
  } catch {
    return null;
  }
}

/** Whether the stored settings turn the View_Layer of the Extension `name` off. */
function storedOff(viewLayersOn: Readonly<Record<string, boolean>>, name: string): boolean {
  return Object.hasOwn(viewLayersOn, name) && viewLayersOn[name] === false;
}

/**
 * The names of the Extensions whose View_Layer is on, applied on each receipt of the Data_Hall
 * list (Req 10.15, 10.22; design choice 28): each Extension that declares a View_Layer is on or
 * off as the settings store, and on where they store nothing. An Extension without a View_Layer
 * is never in the set; its kinds are always shown.
 */
export function applyStoredViewLayers(
  decls: readonly ExtensionDeclarationPublic[],
  settings: Settings,
): ReadonlySet<string> {
  const { viewLayersOn } = settings.get();
  const on = new Set<string>();
  for (const decl of decls) {
    if (decl.viewLayer === undefined) continue;
    if (!storedOff(viewLayersOn, decl.name)) on.add(decl.name);
  }
  return on;
}

/** Turns the View_Layer of the Extension `extensionName` on or off and stores it (Req 10.13, 10.14). */
export function setViewLayer(settings: Settings, extensionName: string, on: boolean): void {
  const viewLayersOn = { ...settings.get().viewLayersOn, [extensionName]: on };
  settings.update({ viewLayersOn });
}

/** Stores the User's choice of the Reduced_Detail_Mode, which applies in every Data_Hall (Req 8.5, 8.6). */
export function setReducedDetailMode(settings: Settings, on: boolean): void {
  settings.update({ reducedDetailMode: on });
}
