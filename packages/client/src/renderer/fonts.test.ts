// Unit tests of the bundled font loading (hall-polish tasks.md, task 12.3; Requirements 1.1, 9.1).
import { describe, expect, it } from "vitest";
import { loadThreeRenderer } from "../app/bootstrap-three.js";
import {
  BUNDLED_FONT_FAMILY,
  BUNDLED_FONT_STACK,
  FALLBACK_FONT_STACK,
  type FontLoadEnv,
  loadAllBundledFonts,
  loadBundledFonts,
  loadMonoFont,
  MONO_FONT_FAMILY,
  MONO_FONT_STACK,
} from "./fonts.js";

interface Deferred {
  resolve(): void;
  reject(error: Error): void;
  promise: Promise<void>;
}

function deferred(): Deferred {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface FakeFace {
  readonly family: string;
  readonly source: string;
  readonly weight: string | undefined;
  readonly loading: Deferred;
  load(): Promise<void>;
}

/** A fake `FontFace` whose `load()` settles only when the test says so, and a fake `document.fonts`. */
function fakeEnv() {
  const created: FakeFace[] = [];
  const added: FakeFace[] = [];
  const warnings: { message: string; detail?: Record<string, unknown> }[] = [];
  class FakeFontFace implements FakeFace {
    readonly loading = deferred();
    readonly family: string;
    readonly source: string;
    readonly weight: string | undefined;
    constructor(family: string, source: string, descriptors?: FontFaceDescriptors) {
      this.family = family;
      this.source = source;
      this.weight = descriptors?.weight;
      created.push(this);
    }
    load(): Promise<void> {
      return this.loading.promise;
    }
  }
  const env: FontLoadEnv<FakeFace> = {
    FontFace: FakeFontFace,
    fonts: { add: (face) => added.push(face) },
    logger: {
      warn: (message, detail) => {
        warnings.push(detail === undefined ? { message } : { message, detail });
      },
    },
  };
  const face = (weight: string): FakeFace => {
    const found = created.find((f) => f.weight === weight);
    if (found === undefined) throw new Error(`no face of weight ${weight}`);
    return found;
  };
  return { env, created, added, warnings, face };
}

/** Lets every pending promise reaction run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

function track<T>(promise: Promise<T>): { settled: () => boolean; promise: Promise<T> } {
  let done = false;
  promise.then(
    () => {
      done = true;
    },
    () => {
      done = true;
    },
  );
  return { settled: () => done, promise };
}

describe("loadBundledFonts", () => {
  it("adds one FontFace per weight of the bundled family to document.fonts", async () => {
    const { env, created, added } = fakeEnv();
    const loading = loadBundledFonts(env);
    expect(created.map((f) => f.weight)).toEqual(["400", "500", "700"]);
    expect(added).toEqual(created);
    for (const f of created) {
      expect(f.family).toBe(BUNDLED_FONT_FAMILY);
      expect(f.source).toMatch(/format\("woff2"\)$/);
      f.loading.resolve();
    }
    expect(await loading).toBe(BUNDLED_FONT_STACK);
  });

  it("resolves only after all three weights have loaded", async () => {
    const { env, face, warnings } = fakeEnv();
    const loading = track(loadBundledFonts(env));
    face("400").loading.resolve();
    face("700").loading.resolve();
    await flush();
    expect(loading.settled()).toBe(false);
    face("500").loading.resolve();
    expect(await loading.promise).toBe(BUNDLED_FONT_STACK);
    expect(warnings).toEqual([]);
  });

  it("gives the fallback stack and one log entry when a weight fails", async () => {
    const { env, face, warnings } = fakeEnv();
    const loading = loadBundledFonts(env);
    face("400").loading.resolve();
    face("500").loading.reject(new Error("network"));
    face("700").loading.resolve();
    expect(await loading).toBe(FALLBACK_FONT_STACK);
    expect(FALLBACK_FONT_STACK).toBe("system-ui, sans-serif");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.detail).toEqual({ family: BUNDLED_FONT_FAMILY, failedWeights: ["500"] });
  });

  it("logs once even when every weight fails", async () => {
    const { env, created, warnings } = fakeEnv();
    const loading = loadBundledFonts(env);
    for (const f of created) f.loading.reject(new Error("blocked"));
    expect(await loading).toBe(FALLBACK_FONT_STACK);
    expect(warnings).toHaveLength(1);
  });
});

describe("loadMonoFont (task 56.1)", () => {
  it("adds one FontFace of IBM Plex Mono Medium and gives its stack once loaded", async () => {
    const { env, created, added, warnings } = fakeEnv();
    const loading = loadMonoFont(env);
    expect(created.map((f) => [f.family, f.weight])).toEqual([[MONO_FONT_FAMILY, "500"]]);
    expect(added).toEqual(created);
    expect(created[0]?.source).toMatch(/format\("woff2"\)$/);
    created[0]?.loading.resolve();
    expect(await loading).toBe(MONO_FONT_STACK);
    expect(warnings).toEqual([]);
  });

  it("gives the fallback stack and one log entry when it fails", async () => {
    const { env, created, warnings } = fakeEnv();
    const loading = loadMonoFont(env);
    created[0]?.loading.reject(new Error("network"));
    expect(await loading).toBe(FALLBACK_FONT_STACK);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.detail).toEqual({ family: MONO_FONT_FAMILY, failedWeights: ["500"] });
  });

  it("loads the Sans weights and Mono together, each with its own fallback", async () => {
    const { env, created, warnings } = fakeEnv();
    const loading = loadAllBundledFonts(env);
    expect(created.map((f) => f.family)).toEqual([
      BUNDLED_FONT_FAMILY,
      BUNDLED_FONT_FAMILY,
      BUNDLED_FONT_FAMILY,
      MONO_FONT_FAMILY,
    ]);
    for (const f of created.slice(0, 3)) f.loading.resolve();
    created[3]?.loading.reject(new Error("blocked"));
    expect(await loading).toEqual({ sans: BUNDLED_FONT_STACK, mono: FALLBACK_FONT_STACK });
    expect(warnings).toHaveLength(1);
  });
});

describe("loadThreeRenderer", () => {
  it("gives the renderer factory, which builds the atlases, only after all four faces loaded", async () => {
    const { env, created, face } = fakeEnv();
    const factory = track(loadThreeRenderer(env));
    face("400").loading.resolve();
    face("500").loading.resolve();
    face("700").loading.resolve();
    await flush();
    expect(factory.settled()).toBe(false);
    created[3]?.loading.resolve();
    expect(typeof (await factory.promise)).toBe("function");
  });

  it("still gives the renderer factory when a weight fails", async () => {
    const { env, created, warnings } = fakeEnv();
    const factory = loadThreeRenderer(env);
    created[0]?.loading.reject(new Error("network"));
    created[1]?.loading.resolve();
    created[2]?.loading.resolve();
    created[3]?.loading.resolve();
    expect(typeof (await factory)).toBe("function");
    expect(warnings).toHaveLength(1);
  });
});
