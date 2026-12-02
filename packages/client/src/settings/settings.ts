// The Rackwalk_Settings of one User (hall-view design.md, Components and Interfaces, "Settings";
// design choices 8, 27, and 28; Requirement 2, criterion 1; Requirement 8, criteria 5 and 6;
// Requirement 9, criterion 5; Requirement 10, criteria 13 to 15 and 22).
//
// Until access-and-audit, the settings lived in the browser under one versioned key, behind the
// `Settings` interface (design choice 8). `LocalStorageSettings` reads the stored settings once,
// when it is created, so a new Session is a new `LocalStorageSettings` over the same storage.
// access-and-audit stores the settings on the Rackwalk_Backend through `BackendSettings`
// (access-and-audit design choice 15), which moves the settings of `LocalStorageSettings` to the
// backend on the User's first Session without stored settings.
//
// Stored values are checked field by field: a field that is missing, malformed, or out of the
// range of design choice 27 (or, for the fields that hall-polish adds, of hall-polish design
// choice 18) drops to its default, and the other fields keep their stored values. A value of the
// earlier shape, without the hall-polish fields, reads with each of them at its default.
// A storage that throws on access (a security or quota error) or holds text that is not JSON
// yields the defaults; nothing here throws because of what the storage holds or does.
//
// `viewLayersOn` is keyed by Extension name (`ExtensionDeclarationPublic.name`, design choice 28).
// A View_Layer absent from it is on (design choice 27).
//
// `RackwalkSettings`, its ranges, and its defaults live in `@rackwalk/contract`, so the backend
// checks stored and submitted settings with the same ranges (access-and-audit design choice 15).
// This module re-exports them under their earlier names, `Range` included.
//
// The module is pure apart from the injected storage, the injected backend sender, the page-hidden
// subscription, and the timers: it imports neither `three` nor the DOM globals (design choice 3).
import {
  ACCESS_ROUTES,
  COLOR_BY_MODES,
  COMPONENT_DRAW_DISTANCE_RANGE,
  type ColorByModeId,
  DEFAULT_SETTINGS,
  type ExtensionDeclarationPublic,
  FIELD_OF_VIEW_RANGE,
  FOCUS_SWITCH_KEY_MAX_LENGTH,
  LOOK_SENSITIVITY_RANGE,
  type RackwalkSettings,
  type RackwalkSettingsRange,
  WALKING_SPEED_RANGE,
} from "@rackwalk/contract";

export {
  COMPONENT_DRAW_DISTANCE_RANGE,
  DEFAULT_SETTINGS,
  FIELD_OF_VIEW_RANGE,
  FOCUS_SWITCH_KEY_MAX_LENGTH,
  LOOK_SENSITIVITY_RANGE,
  type RackwalkSettings,
  WALKING_SPEED_RANGE,
};

/** A closed numeric range, inclusive at both ends. */
export type Range = RackwalkSettingsRange;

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

/** The storage key; the version suffix changes when the stored shape changes (design choice 8). */
export const SETTINGS_STORAGE_KEY = "rackwalk.settings.v1";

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

function isColorByMode(value: unknown): value is ColorByModeId {
  return typeof value === "string" && (COLOR_BY_MODES as readonly string[]).includes(value);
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
    lookSensitivity: inRange(stored.lookSensitivity, LOOK_SENSITIVITY_RANGE)
      ? stored.lookSensitivity
      : DEFAULT_SETTINGS.lookSensitivity,
    invertedLook:
      typeof stored.invertedLook === "boolean"
        ? stored.invertedLook
        : DEFAULT_SETTINGS.invertedLook,
    fieldOfView: inRange(stored.fieldOfView, FIELD_OF_VIEW_RANGE)
      ? stored.fieldOfView
      : DEFAULT_SETTINGS.fieldOfView,
    sound: typeof stored.sound === "boolean" ? stored.sound : DEFAULT_SETTINGS.sound,
    colorByMode: isColorByMode(stored.colorByMode)
      ? stored.colorByMode
      : DEFAULT_SETTINGS.colorByMode,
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
  if (inRange(patch.lookSensitivity, LOOK_SENSITIVITY_RANGE)) {
    next.lookSensitivity = patch.lookSensitivity;
  }
  if (typeof patch.invertedLook === "boolean") next.invertedLook = patch.invertedLook;
  if (inRange(patch.fieldOfView, FIELD_OF_VIEW_RANGE)) next.fieldOfView = patch.fieldOfView;
  if (typeof patch.sound === "boolean") next.sound = patch.sound;
  if (isColorByMode(patch.colorByMode)) next.colorByMode = patch.colorByMode;
  return next;
}

function copySettings(settings: Readonly<RackwalkSettings>): RackwalkSettings {
  return { ...settings, viewLayersOn: { ...settings.viewLayersOn } };
}

/**
 * The settings stored under `SETTINGS_STORAGE_KEY`, sanitized field by field, or `null` where the
 * storage is absent, holds nothing under the key, throws on access, or holds text that is not
 * JSON.
 */
export function readStoredSettings(storage: SettingsStorage | null): RackwalkSettings | null {
  if (storage === null) return null;
  let text: string | null;
  try {
    text = storage.getItem(SETTINGS_STORAGE_KEY);
  } catch {
    return null;
  }
  if (text === null) return null;
  try {
    return sanitizeSettings(JSON.parse(text));
  } catch {
    return null;
  }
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
    return readStoredSettings(this.#storage) ?? defaultSettings();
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

// ---------------------------------------------------------------------------------------------
// The Rackwalk_Settings stored on the Rackwalk_Backend (access-and-audit design choice 15)
// ---------------------------------------------------------------------------------------------

/** The time without a further change after which `BackendSettings` sends a change (design choice 15). */
export const SETTINGS_SAVE_DELAY_MS = 1_000;

/** The part of the `BackendClient` that `BackendSettings` uses; the `BackendClient` satisfies it. */
export interface SettingsSender {
  /** Rejects for a status that is not 2xx; the transport itself reports a 401 as the Session's end. */
  put(path: string, body: unknown, options?: { keepalive?: boolean }): Promise<unknown>;
}

/** The timer functions that `BackendSettings` uses; the browser's globals satisfy them. */
export interface SettingsTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** Where `BackendSettings` reports a failed save. Never handed the settings themselves. */
export interface SettingsLogger {
  warn(message: string, detail?: Record<string, unknown>): void;
}

export interface BackendSettingsDeps {
  /** `SessionInfo.settings`: the settings that the backend stores for the User, or `null`. */
  initial: RackwalkSettings | null;
  /** Sends `PUT /api/settings`. */
  backend: SettingsSender;
  /**
   * The browser storage of `LocalStorageSettings`, read only where `initial` is `null`: settings
   * found there are stored on the backend and the local key is removed once the backend took them.
   */
  localStorage: SettingsStorage | null;
  /**
   * Subscribes to the page being hidden and returns the unsubscribe function, such as
   * `onDocumentHidden(document)`. Without it, a pending change waits for its timer.
   */
  onPageHidden?: (listener: () => void) => () => void;
  /** The browser's timers unless a test injects its own. */
  timers?: SettingsTimers;
  logger?: SettingsLogger;
  /**
   * Called after each `update`, such as for the Hall_Renderer to mark its frame dirty (hall-polish
   * Requirement 21, criterion 1).
   */
  onUpdate?: () => void;
}

const defaultSettingsTimers: SettingsTimers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) =>
    globalThis.clearTimeout(handle as Parameters<typeof globalThis.clearTimeout>[0]),
};

/**
 * The Rackwalk_Settings of the signed-in User, stored on the Rackwalk_Backend (access-and-audit
 * design choice 15; Req 1.15, 1.16). It replaces `LocalStorageSettings` behind the `Settings`
 * interface.
 *
 * - The settings are kept in memory and start from `SessionInfo.settings`, checked field by field
 *   with `sanitizeSettings`.
 * - Each `update` restarts a timer of `SETTINGS_SAVE_DELAY_MS`; when it fires, the whole settings
 *   object is sent with `PUT /api/settings`. A save that is due while another is in flight waits
 *   for it, so the saves reach the backend in order.
 * - When the page is hidden, a pending change is sent at once with `keepalive`, so it outlives the
 *   page.
 * - Where the backend stores nothing for the User and this browser holds settings that
 *   `LocalStorageSettings` stored, those settings are used and sent at once, and the local key is
 *   removed after the backend took them.
 * - A failed save keeps the change pending: it is sent again with the next change or when the
 *   page is hidden.
 */
export class BackendSettings implements Settings {
  readonly #backend: SettingsSender;
  readonly #timers: SettingsTimers;
  readonly #logger: SettingsLogger | undefined;
  readonly #onUpdate: (() => void) | undefined;
  readonly #unsubscribe: () => void;
  #current: RackwalkSettings;
  /** Whether the in-memory settings hold a change that the backend has not taken. */
  #pending = false;
  #timer: { handle: unknown } | undefined;
  #inFlight: Promise<void> | undefined;
  /** A save came due while another was in flight. */
  #saveAfterInFlight = false;
  /** The browser storage whose settings were moved to the backend, until a save succeeds. */
  #migratedFrom: SettingsStorage | null = null;
  #disposed = false;

  constructor(deps: BackendSettingsDeps) {
    this.#backend = deps.backend;
    this.#timers = deps.timers ?? defaultSettingsTimers;
    this.#logger = deps.logger;
    this.#onUpdate = deps.onUpdate;
    if (deps.initial !== null) {
      this.#current = sanitizeSettings(deps.initial);
    } else {
      const local = readStoredSettings(deps.localStorage);
      this.#current = local ?? defaultSettings();
      if (local !== null) {
        this.#migratedFrom = deps.localStorage;
        this.#pending = true;
      }
    }
    this.#unsubscribe = deps.onPageHidden?.(() => this.#pageHidden()) ?? (() => {});
    if (this.#pending) void this.#save(false);
  }

  get(): RackwalkSettings {
    return copySettings(this.#current);
  }

  update(patch: Partial<RackwalkSettings>): void {
    this.#current = applyPatch(this.#current, patch);
    if (this.#disposed) return;
    this.#onUpdate?.();
    this.#pending = true;
    this.#cancelTimer();
    const timer = {
      handle: this.#timers.setTimeout(() => {
        if (this.#timer !== timer) return;
        this.#timer = undefined;
        this.#saveDue();
      }, SETTINGS_SAVE_DELAY_MS),
    };
    this.#timer = timer;
  }

  /**
   * Sends a pending change now instead of at its timer, with `keepalive` where asked. Resolves
   * when the save settles; a failure is logged, never thrown.
   */
  flush(options: { keepalive?: boolean } = {}): Promise<void> {
    this.#cancelTimer();
    if (!this.#pending || this.#disposed) return this.#inFlight ?? Promise.resolve();
    return this.#save(options.keepalive === true);
  }

  /** Stops the timer and the page-hidden listener; a pending change is not sent. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#cancelTimer();
    this.#unsubscribe();
  }

  #cancelTimer(): void {
    if (this.#timer === undefined) return;
    this.#timers.clearTimeout(this.#timer.handle);
    this.#timer = undefined;
  }

  #pageHidden(): void {
    if (!this.#pending || this.#disposed) return;
    this.#cancelTimer();
    // Sent at once even while another save is in flight: the page may not come back.
    void this.#save(true);
  }

  #saveDue(): void {
    if (!this.#pending || this.#disposed) return;
    if (this.#inFlight !== undefined) {
      this.#saveAfterInFlight = true;
      return;
    }
    void this.#save(false);
  }

  async #save(keepalive: boolean): Promise<void> {
    this.#pending = false;
    const body = copySettings(this.#current);
    const attempt = this.#send(body, keepalive);
    this.#inFlight = attempt;
    await attempt;
    if (this.#inFlight !== attempt) return;
    this.#inFlight = undefined;
    if (this.#saveAfterInFlight) {
      this.#saveAfterInFlight = false;
      if (this.#timer === undefined) this.#saveDue();
    }
  }

  async #send(body: RackwalkSettings, keepalive: boolean): Promise<void> {
    try {
      await this.#backend.put(ACCESS_ROUTES.settings, body, keepalive ? { keepalive } : undefined);
    } catch (error) {
      this.#pending = true;
      const status = (error as { status?: unknown } | null)?.status;
      this.#logger?.warn("The Rackwalk_Settings could not be stored on the backend.", {
        status: typeof status === "number" ? status : null,
      });
      return;
    }
    this.#removeMigratedKey();
  }

  #removeMigratedKey(): void {
    const storage = this.#migratedFrom;
    if (storage === null) return;
    this.#migratedFrom = null;
    try {
      storage.removeItem(SETTINGS_STORAGE_KEY);
    } catch {
      // A blocked storage keeps the key; the backend now holds the settings, which take precedence.
    }
  }
}

/** The part of the DOM `Document` that `onDocumentHidden` uses. */
export interface VisibilitySource {
  readonly hidden: boolean;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

/**
 * The `onPageHidden` subscription of `BackendSettings` over a document: the listener runs at each
 * `visibilitychange` that leaves the document hidden.
 */
export function onDocumentHidden(source: VisibilitySource): (listener: () => void) => () => void {
  return (listener) => {
    const handler = (): void => {
      if (source.hidden) listener();
    };
    source.addEventListener("visibilitychange", handler);
    return () => source.removeEventListener("visibilitychange", handler);
  };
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
