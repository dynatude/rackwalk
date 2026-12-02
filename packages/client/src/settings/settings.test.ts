import { ACCESS_ROUTES, type ExtensionDeclarationPublic } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { BackendHttpError } from "../transport/backend-client.js";
import {
  applyStoredViewLayers,
  BackendSettings,
  type BackendSettingsDeps,
  browserStorage,
  DEFAULT_SETTINGS,
  LocalStorageSettings,
  onDocumentHidden,
  type RackwalkSettings,
  SETTINGS_SAVE_DELAY_MS,
  SETTINGS_STORAGE_KEY,
  type SettingsSender,
  type SettingsStorage,
  type SettingsTimers,
  sanitizeSettings,
  setReducedDetailMode,
  setViewLayer,
  type VisibilitySource,
} from "./settings.js";

/** An in-memory stand-in for the DOM `Storage`. */
class MemoryStorage implements SettingsStorage {
  readonly items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
}

/** A storage whose every access throws, as a blocked or full `localStorage` does. */
class ThrowingStorage implements SettingsStorage {
  getItem(): string | null {
    throw new Error("SecurityError");
  }
  setItem(): void {
    throw new Error("QuotaExceededError");
  }
  removeItem(): void {
    throw new Error("SecurityError");
  }
}

function decl(name: string, viewLayer?: string): ExtensionDeclarationPublic {
  return {
    name,
    entityKinds: [],
    equipmentKinds: [],
    rackKinds: [],
    componentKinds: [],
    linkKinds: [],
    associationKinds: [],
    operations: [],
    ...(viewLayer === undefined ? {} : { viewLayer }),
  };
}

const DECLS = [decl("compute"), decl("network", "Network"), decl("storage", "Storage")];

describe("LocalStorageSettings", () => {
  it("starts with the defaults of design choice 27 when nothing is stored", () => {
    const settings = new LocalStorageSettings(new MemoryStorage()).get();
    expect(settings).toEqual({
      walkingSpeed: 1.5,
      reducedMotion: false,
      focusSwitchKey: "F6",
      componentDrawDistance: 10,
      viewLayersOn: {},
      reducedDetailMode: false,
      lookSensitivity: 1,
      invertedLook: false,
      fieldOfView: 60,
      sound: false,
      colorByMode: "none",
    });
  });

  it("stores updates under the versioned key and reads them in a new Session", () => {
    const storage = new MemoryStorage();
    new LocalStorageSettings(storage).update({
      walkingSpeed: 3,
      reducedMotion: true,
      focusSwitchKey: "F7",
      componentDrawDistance: 40,
      reducedDetailMode: true,
      lookSensitivity: 2.5,
      invertedLook: true,
      fieldOfView: 70,
      sound: true,
      colorByMode: "host-cpu",
    });
    expect([...storage.items.keys()]).toEqual([SETTINGS_STORAGE_KEY]);
    expect(new LocalStorageSettings(storage).get()).toEqual({
      walkingSpeed: 3,
      reducedMotion: true,
      focusSwitchKey: "F7",
      componentDrawDistance: 40,
      viewLayersOn: {},
      reducedDetailMode: true,
      lookSensitivity: 2.5,
      invertedLook: true,
      fieldOfView: 70,
      sound: true,
      colorByMode: "host-cpu",
    });
  });

  it("ignores out-of-range or malformed patch fields and keeps the current values", () => {
    const settings = new LocalStorageSettings(new MemoryStorage());
    settings.update({ walkingSpeed: 2 });
    settings.update({ walkingSpeed: 5.01, componentDrawDistance: 1.99, focusSwitchKey: "" });
    expect(settings.get().walkingSpeed).toBe(2);
    expect(settings.get().componentDrawDistance).toBe(10);
    expect(settings.get().focusSwitchKey).toBe("F6");
  });

  it("ignores out-of-range or malformed patches of the hall-polish fields", () => {
    const settings = new LocalStorageSettings(new MemoryStorage());
    settings.update({ lookSensitivity: 2, fieldOfView: 50, colorByMode: "vm-size" });
    settings.update({
      lookSensitivity: 4.01,
      fieldOfView: 44.9,
      colorByMode: "rainbow" as RackwalkSettings["colorByMode"],
      invertedLook: "yes" as unknown as boolean,
      sound: 1 as unknown as boolean,
    });
    expect(settings.get()).toMatchObject({
      lookSensitivity: 2,
      fieldOfView: 50,
      colorByMode: "vm-size",
      invertedLook: false,
      sound: false,
    });
  });

  it("accepts the ends of each range", () => {
    const settings = new LocalStorageSettings(new MemoryStorage());
    settings.update({
      walkingSpeed: 0.5,
      componentDrawDistance: 2,
      lookSensitivity: 0.25,
      fieldOfView: 45,
    });
    expect(settings.get()).toMatchObject({
      walkingSpeed: 0.5,
      componentDrawDistance: 2,
      lookSensitivity: 0.25,
      fieldOfView: 45,
    });
    settings.update({
      walkingSpeed: 5,
      componentDrawDistance: 40,
      lookSensitivity: 4,
      fieldOfView: 75,
    });
    expect(settings.get()).toMatchObject({
      walkingSpeed: 5,
      componentDrawDistance: 40,
      lookSensitivity: 4,
      fieldOfView: 75,
    });
  });

  it("returns copies, so changing a returned value changes no stored setting", () => {
    const settings = new LocalStorageSettings(new MemoryStorage());
    const copy = settings.get();
    copy.walkingSpeed = 4;
    copy.viewLayersOn.network = false;
    expect(settings.get()).toEqual({ ...DEFAULT_SETTINGS, viewLayersOn: {} });
  });

  it("drops each out-of-range or malformed stored field to its default and keeps the rest", () => {
    const storage = new MemoryStorage();
    storage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        walkingSpeed: 9,
        reducedMotion: "yes",
        focusSwitchKey: 6,
        componentDrawDistance: 25,
        viewLayersOn: { network: false, storage: "off", generic: true },
        reducedDetailMode: true,
        lookSensitivity: 0.1,
        invertedLook: true,
        fieldOfView: "60",
        sound: true,
        colorByMode: "availability-zone",
      }),
    );
    expect(new LocalStorageSettings(storage).get()).toEqual({
      walkingSpeed: 1.5,
      reducedMotion: false,
      focusSwitchKey: "F6",
      componentDrawDistance: 25,
      viewLayersOn: { network: false, generic: true },
      reducedDetailMode: true,
      lookSensitivity: 1,
      invertedLook: true,
      fieldOfView: 60,
      sound: true,
      colorByMode: "availability-zone",
    });
  });

  it("reads a stored value of the earlier shape with each hall-polish field at its default", () => {
    expect(
      sanitizeSettings({
        walkingSpeed: 2,
        reducedMotion: true,
        focusSwitchKey: "F7",
        componentDrawDistance: 12,
        viewLayersOn: { network: false },
        reducedDetailMode: true,
      }),
    ).toEqual({
      ...DEFAULT_SETTINGS,
      walkingSpeed: 2,
      reducedMotion: true,
      focusSwitchKey: "F7",
      componentDrawDistance: 12,
      viewLayersOn: { network: false },
      reducedDetailMode: true,
    });
  });

  it("drops a stored Color_By_Mode outside COLOR_BY_MODES to none", () => {
    expect(sanitizeSettings({ colorByMode: "toString" }).colorByMode).toBe("none");
    expect(sanitizeSettings({ colorByMode: 3 }).colorByMode).toBe("none");
  });

  it.each([
    ["text that is not JSON", "{not json"],
    ["a JSON array", "[1, 2]"],
    ["a JSON number", "42"],
    ["JSON null", "null"],
  ])("falls back to the defaults when the storage holds %s", (_label, text) => {
    const storage = new MemoryStorage();
    storage.setItem(SETTINGS_STORAGE_KEY, text);
    expect(new LocalStorageSettings(storage).get()).toEqual({
      ...DEFAULT_SETTINGS,
      viewLayersOn: {},
    });
  });

  it("never throws on a storage that throws, and keeps updates for the Session", () => {
    const settings = new LocalStorageSettings(new ThrowingStorage());
    expect(settings.get()).toEqual({ ...DEFAULT_SETTINGS, viewLayersOn: {} });
    expect(() => settings.update({ reducedDetailMode: true })).not.toThrow();
    expect(settings.get().reducedDetailMode).toBe(true);
  });

  it("keeps the settings in memory when there is no storage", () => {
    const settings = new LocalStorageSettings(null);
    settings.update({ walkingSpeed: 2.5 });
    expect(settings.get().walkingSpeed).toBe(2.5);
  });

  it("treats non-finite stored numbers as malformed", () => {
    expect(
      sanitizeSettings({
        walkingSpeed: Number.NaN,
        componentDrawDistance: Infinity,
        lookSensitivity: Number.NaN,
        fieldOfView: -Infinity,
      }),
    ).toMatchObject({
      walkingSpeed: 1.5,
      componentDrawDistance: 10,
      lookSensitivity: 1,
      fieldOfView: 60,
    });
  });
});

describe("browserStorage", () => {
  it("returns null where reading localStorage throws or none exists", () => {
    const blocked = Object.defineProperty({}, "localStorage", {
      get() {
        throw new Error("SecurityError");
      },
    });
    expect(browserStorage(blocked)).toBeNull();
    expect(browserStorage({})).toBeNull();
  });

  it("returns a storage that has getItem, setItem, and removeItem", () => {
    const storage = new MemoryStorage();
    expect(browserStorage({ localStorage: storage })).toBe(storage);
  });
});

describe("View_Layers and the Reduced_Detail_Mode", () => {
  it("turns on every declared View_Layer when nothing is stored, and lists no Extension without one", () => {
    const settings = new LocalStorageSettings(new MemoryStorage());
    expect([...applyStoredViewLayers(DECLS, settings)].sort()).toEqual(["network", "storage"]);
  });

  it("applies the stored state, keyed by Extension name, on receipt of the list in a new Session", () => {
    const storage = new MemoryStorage();
    const first = new LocalStorageSettings(storage);
    setViewLayer(first, "network", false);
    setViewLayer(first, "storage", false);
    setViewLayer(first, "storage", true);
    expect(first.get().viewLayersOn).toEqual({ network: false, storage: true });

    const next = new LocalStorageSettings(storage);
    expect([...applyStoredViewLayers(DECLS, next)]).toEqual(["storage"]);
  });

  it("keys by Extension name, not by the View_Layer display name", () => {
    const settings = new LocalStorageSettings(new MemoryStorage());
    setViewLayer(settings, "Network", false);
    expect(applyStoredViewLayers(DECLS, settings).has("network")).toBe(true);
  });

  it("ignores a stored state for an Extension without a View_Layer", () => {
    const settings = new LocalStorageSettings(new MemoryStorage());
    setViewLayer(settings, "compute", true);
    expect(applyStoredViewLayers(DECLS, settings).has("compute")).toBe(false);
  });

  it("treats Extension names that are Object.prototype members as ordinary keys", () => {
    const storage = new MemoryStorage();
    const decls = [decl("constructor", "C"), decl("__proto__", "P"), decl("toString", "T")];
    const settings = new LocalStorageSettings(storage);
    expect([...applyStoredViewLayers(decls, settings)].sort()).toEqual([
      "__proto__",
      "constructor",
      "toString",
    ]);
    setViewLayer(settings, "__proto__", false);
    setViewLayer(settings, "constructor", false);
    const next = new LocalStorageSettings(storage);
    expect([...applyStoredViewLayers(decls, next)]).toEqual(["toString"]);
  });

  it("stores the Reduced_Detail_Mode choice for the next Session", () => {
    const storage = new MemoryStorage();
    setReducedDetailMode(new LocalStorageSettings(storage), true);
    expect(new LocalStorageSettings(storage).get().reducedDetailMode).toBe(true);
    setReducedDetailMode(new LocalStorageSettings(storage), false);
    expect(new LocalStorageSettings(storage).get().reducedDetailMode).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// BackendSettings (access-and-audit design choice 15; Req 1.15, 1.16)
// ---------------------------------------------------------------------------------------------

/** Timers on a manual clock: `advance` runs every callback that comes due, in time order. */
class FakeTimers implements SettingsTimers {
  now = 0;
  #next = 1;
  readonly #due = new Map<number, { at: number; callback: () => void }>();
  setTimeout(callback: () => void, ms: number): unknown {
    const id = this.#next++;
    this.#due.set(id, { at: this.now + ms, callback });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.#due.delete(handle as number);
  }
  get pending(): number {
    return this.#due.size;
  }
  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      let first: [number, { at: number; callback: () => void }] | undefined;
      for (const entry of this.#due) {
        if (entry[1].at <= end && (first === undefined || entry[1].at < first[1].at)) first = entry;
      }
      if (first === undefined) break;
      this.#due.delete(first[0]);
      this.now = first[1].at;
      first[1].callback();
    }
    this.now = end;
  }
}

interface SentPut {
  path: string;
  body: RackwalkSettings;
  options: { keepalive?: boolean } | undefined;
  resolve(): void;
  reject(error: unknown): void;
}

/** A `SettingsSender` whose answers the test gives: each `put` stays open until settled. */
class ManualSender implements SettingsSender {
  readonly puts: SentPut[] = [];
  put(path: string, body: unknown, options?: { keepalive?: boolean }): Promise<unknown> {
    return new Promise((resolve, reject) => {
      this.puts.push({
        path,
        body: structuredClone(body) as RackwalkSettings,
        options,
        resolve: () => resolve({ status: 204, body: undefined }),
        reject,
      });
    });
  }
  last(): SentPut {
    const put = this.puts.at(-1);
    if (put === undefined) throw new Error("No PUT was sent.");
    return put;
  }
}

/** A page-hidden source that the test fires by hand. */
class HiddenSource {
  readonly listeners = new Set<() => void>();
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  fire(): void {
    for (const listener of this.listeners) listener();
  }
}

/** Lets the promise chains of settled saves run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

function backendSettings(overrides: Partial<BackendSettingsDeps> = {}) {
  const timers = new FakeTimers();
  const backend = new ManualSender();
  const hidden = new HiddenSource();
  const warnings: { message: string; detail: Record<string, unknown> | undefined }[] = [];
  const settings = new BackendSettings({
    initial: { ...DEFAULT_SETTINGS, viewLayersOn: {} },
    backend,
    localStorage: null,
    onPageHidden: hidden.subscribe,
    timers,
    logger: { warn: (message, detail) => warnings.push({ message, detail }) },
    ...overrides,
  });
  return { settings, timers, backend, hidden, warnings };
}

describe("BackendSettings", () => {
  it("starts from the stored settings, cleaned field by field, and sends nothing", () => {
    const { settings, backend } = backendSettings({
      initial: {
        ...DEFAULT_SETTINGS,
        walkingSpeed: 9,
        componentDrawDistance: 25,
        viewLayersOn: {},
      },
    });
    expect(settings.get()).toEqual({
      ...DEFAULT_SETTINGS,
      componentDrawDistance: 25,
      viewLayersOn: {},
    });
    expect(backend.puts).toHaveLength(0);
  });

  it("sends the whole settings once, 1 second after the last of several changes", async () => {
    const { settings, timers, backend } = backendSettings();
    settings.update({ walkingSpeed: 2 });
    timers.advance(SETTINGS_SAVE_DELAY_MS - 1);
    settings.update({ reducedMotion: true });
    timers.advance(SETTINGS_SAVE_DELAY_MS - 1);
    expect(backend.puts).toHaveLength(0);

    timers.advance(1);
    expect(backend.puts).toHaveLength(1);
    expect(backend.last()).toMatchObject({
      path: ACCESS_ROUTES.settings,
      body: { ...DEFAULT_SETTINGS, walkingSpeed: 2, reducedMotion: true, viewLayersOn: {} },
      options: undefined,
    });
    backend.last().resolve();
    await settle();
    timers.advance(10 * SETTINGS_SAVE_DELAY_MS);
    expect(backend.puts).toHaveLength(1);
  });

  it("cleans the hall-polish fields of the stored settings and sends their changes", () => {
    const { settings, timers, backend } = backendSettings({
      initial: { ...DEFAULT_SETTINGS, lookSensitivity: 9, fieldOfView: 70, viewLayersOn: {} },
    });
    expect(settings.get()).toEqual({ ...DEFAULT_SETTINGS, fieldOfView: 70, viewLayersOn: {} });

    const changed = {
      lookSensitivity: 0.25,
      invertedLook: true,
      fieldOfView: 45,
      sound: true,
      colorByMode: "vm-size",
    } as const;
    settings.update(changed);
    timers.advance(SETTINGS_SAVE_DELAY_MS);
    expect(backend.puts).toHaveLength(1);
    expect(backend.last().body).toEqual({ ...DEFAULT_SETTINGS, ...changed, viewLayersOn: {} });
  });

  it("sends a pending change at once with keepalive when the page is hidden", async () => {
    const { settings, timers, backend, hidden } = backendSettings();
    hidden.fire();
    expect(backend.puts).toHaveLength(0);

    settings.update({ reducedDetailMode: true });
    hidden.fire();
    expect(backend.puts).toHaveLength(1);
    expect(backend.last().options).toEqual({ keepalive: true });
    expect(backend.last().body.reducedDetailMode).toBe(true);
    expect(timers.pending).toBe(0);

    backend.last().resolve();
    await settle();
    hidden.fire();
    timers.advance(10 * SETTINGS_SAVE_DELAY_MS);
    expect(backend.puts).toHaveLength(1);
  });

  it("keeps saves in order: a save that comes due while one is in flight waits for it", async () => {
    const { settings, timers, backend } = backendSettings();
    settings.update({ walkingSpeed: 2 });
    timers.advance(SETTINGS_SAVE_DELAY_MS);
    settings.update({ walkingSpeed: 3 });
    timers.advance(SETTINGS_SAVE_DELAY_MS);
    expect(backend.puts).toHaveLength(1);

    backend.puts[0]?.resolve();
    await settle();
    expect(backend.puts).toHaveLength(2);
    expect(backend.puts.map((put) => put.body.walkingSpeed)).toEqual([2, 3]);
  });

  it("keeps a failed save pending, logs only the HTTP status, and retries at the next change", async () => {
    const { settings, timers, backend, warnings } = backendSettings();
    settings.update({ focusSwitchKey: "F8" });
    timers.advance(SETTINGS_SAVE_DELAY_MS);
    backend.last().reject(new BackendHttpError(503, ACCESS_ROUTES.settings));
    await settle();

    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.detail).toEqual({ status: 503 });
    expect(JSON.stringify(warnings)).not.toContain("F8");
    expect(backend.puts).toHaveLength(1);

    settings.update({ walkingSpeed: 2 });
    timers.advance(SETTINGS_SAVE_DELAY_MS);
    expect(backend.puts).toHaveLength(2);
    expect(backend.last().body).toMatchObject({ focusSwitchKey: "F8", walkingSpeed: 2 });
  });

  it("retries a failed save when the page is hidden", async () => {
    const { settings, timers, backend, hidden } = backendSettings();
    settings.update({ reducedMotion: true });
    timers.advance(SETTINGS_SAVE_DELAY_MS);
    backend.last().reject(new BackendHttpError(500, ACCESS_ROUTES.settings));
    await settle();

    hidden.fire();
    expect(backend.puts).toHaveLength(2);
    expect(backend.last().options).toEqual({ keepalive: true });
    expect(backend.last().body.reducedMotion).toBe(true);
  });

  it("on the first Session without stored settings, moves the local settings to the backend", async () => {
    const storage = new MemoryStorage();
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ walkingSpeed: 3, reducedMotion: true }));
    const { settings, backend } = backendSettings({ initial: null, localStorage: storage });

    expect(settings.get()).toMatchObject({ walkingSpeed: 3, reducedMotion: true });
    expect(backend.puts).toHaveLength(1);
    expect(backend.last().body).toMatchObject({ walkingSpeed: 3, reducedMotion: true });
    expect(storage.getItem(SETTINGS_STORAGE_KEY)).not.toBeNull();

    backend.last().resolve();
    await settle();
    expect(storage.getItem(SETTINGS_STORAGE_KEY)).toBeNull();
  });

  it("keeps the local key when moving the local settings fails, and removes it after a later save", async () => {
    const storage = new MemoryStorage();
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ walkingSpeed: 4 }));
    const { settings, timers, backend } = backendSettings({ initial: null, localStorage: storage });

    backend.last().reject(new BackendHttpError(500, ACCESS_ROUTES.settings));
    await settle();
    expect(storage.getItem(SETTINGS_STORAGE_KEY)).not.toBeNull();

    settings.update({ reducedDetailMode: true });
    timers.advance(SETTINGS_SAVE_DELAY_MS);
    expect(backend.last().body).toMatchObject({ walkingSpeed: 4, reducedDetailMode: true });
    backend.last().resolve();
    await settle();
    expect(storage.getItem(SETTINGS_STORAGE_KEY)).toBeNull();
  });

  it("with nothing stored anywhere, starts from the defaults and sends nothing", () => {
    const { settings, backend } = backendSettings({
      initial: null,
      localStorage: new MemoryStorage(),
    });
    expect(settings.get()).toEqual({ ...DEFAULT_SETTINGS, viewLayersOn: {} });
    expect(backend.puts).toHaveLength(0);
  });

  it("stops the timer and the page-hidden listener when disposed", () => {
    const { settings, timers, backend, hidden } = backendSettings();
    settings.update({ walkingSpeed: 2 });
    settings.dispose();
    expect(hidden.listeners.size).toBe(0);
    timers.advance(10 * SETTINGS_SAVE_DELAY_MS);
    expect(backend.puts).toHaveLength(0);
  });
});

describe("onDocumentHidden", () => {
  it("runs the listener only at a visibilitychange that leaves the document hidden", () => {
    const handlers = new Set<() => void>();
    const source: VisibilitySource & { hidden: boolean } = {
      hidden: false,
      addEventListener: (_type, listener) => handlers.add(listener),
      removeEventListener: (_type, listener) => handlers.delete(listener),
    };
    let calls = 0;
    const unsubscribe = onDocumentHidden(source)(() => {
      calls++;
    });
    for (const handler of handlers) handler();
    source.hidden = true;
    for (const handler of handlers) handler();
    expect(calls).toBe(1);
    unsubscribe();
    expect(handlers.size).toBe(0);
  });
});
