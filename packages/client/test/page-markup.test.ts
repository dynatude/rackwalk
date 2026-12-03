import { describe, expect, it } from "vitest";

/** The part of `node:fs/promises` that this test uses; the client has no Node types. */
interface PageFs {
  readFile(path: URL, encoding: "utf8"): Promise<string>;
}

async function nodeFs(): Promise<PageFs> {
  const specifier = "node:fs/promises";
  return (await import(/* @vite-ignore */ specifier)) as PageFs;
}

const INDEX_URL = new URL("../index.html", import.meta.url);

/** The declarations of each top-level rule in the page's `<style>` block, by normalized selector. */
async function styleRules(): Promise<Map<string, string>> {
  const html = await (await nodeFs()).readFile(INDEX_URL, "utf8");
  const style = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? "";
  const css = style.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = new Map<string, string>();
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = (match[1] ?? "")
      .split(",")
      .map((part) => part.trim())
      .join(", ");
    rules.set(selector, (rules.get(selector) ?? "") + (match[2] ?? ""));
  }
  return rules;
}

function setsOverscrollNone(declarations: string | undefined): boolean {
  return /(^|[;\s])overscroll-behavior\s*:\s*none\s*(;|$)/.test(declarations ?? "");
}

describe("page markup (Requirements 7.1, 7.2, 7.4)", () => {
  it("sets overscroll-behavior: none on html, body", async () => {
    const rules = await styleRules();
    expect(setsOverscrollNone(rules.get("html, body"))).toBe(true);
  });

  it("sets overscroll-behavior: none on #hall-canvas", async () => {
    const rules = await styleRules();
    expect(setsOverscrollNone(rules.get("#hall-canvas"))).toBe(true);
  });

  it("keeps the Hall_View canvas in its own colours under forced colors (hall-polish Req 23.7)", async () => {
    const rules = await styleRules();
    expect(rules.get("#hall-canvas")).toMatch(/(^|[;\s])forced-color-adjust\s*:\s*none\s*(;|$)/);
  });

  it("does not set overscroll-behavior on #overlay-root, so the panels keep scrolling", async () => {
    const rules = await styleRules();
    expect(rules.has("#overlay-root")).toBe(true);
    expect(rules.get("#overlay-root")).not.toMatch(/overscroll-behavior/);
  });
});

describe("page markup of the overlay hierarchy (hall-polish Requirements 11.1, 11.5, 11.7)", () => {
  it("lays #overlay-root over the Hall_View as a grid that lets pointer input through", async () => {
    const rules = await styleRules();
    const root = rules.get("#overlay-root") ?? "";
    expect(root).toMatch(/(^|[;\s])position\s*:\s*fixed\s*(;|$)/);
    expect(root).toMatch(/(^|[;\s])inset\s*:\s*0\s*(;|$)/);
    expect(root).toMatch(/(^|[;\s])display\s*:\s*grid\s*(;|$)/);
    expect(root).toMatch(/(^|[;\s])pointer-events\s*:\s*none\s*(;|$)/);
    // Children outside the regions, such as the Confirmation_Dialog, still take pointer input.
    expect(rules.get("#overlay-root > :not([data-overlay-region])")).toMatch(
      /pointer-events\s*:\s*auto/,
    );
  });
});

/** An absolute URL with a scheme, or a protocol-relative URL in `url(...)`, `src=`, or `href=`. */
const OTHER_ORIGIN_URL =
  /\b(?:https?|wss?|ftp):\/\/|url\(\s*["']?\/\/|\b(?:src|href)\s*=\s*["']\/\/|@import\s/i;

describe("bundled assets come from the Rackwalk_Backend's origin (Requirements 1.1, 9.1)", () => {
  for (const relative of [
    "../index.html",
    "../src/overlays/styles.ts",
    "../src/renderer/fonts.ts",
  ]) {
    it(`${relative} names no URL of another origin`, async () => {
      const text = await (await nodeFs()).readFile(new URL(relative, import.meta.url), "utf8");
      expect(text).not.toMatch(OTHER_ORIGIN_URL);
    });
  }

  it("resolves every bundled font file on the page's own origin", async () => {
    const { BUNDLED_FONT_FILES } = await import("../src/renderer/fonts.js");
    const origin = "https://rackwalk.test";
    expect(BUNDLED_FONT_FILES).toHaveLength(3);
    for (const file of BUNDLED_FONT_FILES) {
      expect(new URL(file.url, origin).origin).toBe(origin);
    }
  });

  it("resolves the bundled IBM Plex Mono file on the page's own origin (task 56.1)", async () => {
    const { MONO_FONT_FILE } = await import("../src/renderer/fonts.js");
    const origin = "https://rackwalk.test";
    expect(MONO_FONT_FILE.url).toMatch(/ibm-plex-mono-latin-500-normal/);
    expect(new URL(MONO_FONT_FILE.url, origin).origin).toBe(origin);
  });
});
