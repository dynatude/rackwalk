import type { ExtensionDeclarationPublic } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  applyStoredViewLayers,
  browserStorage,
  DEFAULT_SETTINGS,
  LocalStorageSettings,
  SETTINGS_STORAGE_KEY,
  type SettingsStorage,
  sanitizeSettings,
  setReducedDetailMode,
  setViewLayer,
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
    });
    expect([...storage.items.keys()]).toEqual([SETTINGS_STORAGE_KEY]);
    expect(new LocalStorageSettings(storage).get()).toEqual({
      walkingSpeed: 3,
      reducedMotion: true,
      focusSwitchKey: "F7",
      componentDrawDistance: 40,
      viewLayersOn: {},
      reducedDetailMode: true,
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

  it("accepts the ends of each range", () => {
    const settings = new LocalStorageSettings(new MemoryStorage());
    settings.update({ walkingSpeed: 0.5, componentDrawDistance: 2 });
    expect(settings.get()).toMatchObject({ walkingSpeed: 0.5, componentDrawDistance: 2 });
    settings.update({ walkingSpeed: 5, componentDrawDistance: 40 });
    expect(settings.get()).toMatchObject({ walkingSpeed: 5, componentDrawDistance: 40 });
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
      }),
    );
    expect(new LocalStorageSettings(storage).get()).toEqual({
      walkingSpeed: 1.5,
      reducedMotion: false,
      focusSwitchKey: "F6",
      componentDrawDistance: 25,
      viewLayersOn: { network: false, generic: true },
      reducedDetailMode: true,
    });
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
      sanitizeSettings({ walkingSpeed: Number.NaN, componentDrawDistance: Infinity }),
    ).toMatchObject({
      walkingSpeed: 1.5,
      componentDrawDistance: 10,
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
