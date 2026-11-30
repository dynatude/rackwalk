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

  it("does not set overscroll-behavior on #overlay-root, so the panels keep scrolling", async () => {
    const rules = await styleRules();
    expect(rules.has("#overlay-root")).toBe(true);
    expect(rules.get("#overlay-root")).not.toMatch(/overscroll-behavior/);
  });
});
