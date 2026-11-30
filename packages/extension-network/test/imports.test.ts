// The Network_Extension depends only on `@rackwalk/contract` (network-topology Req 13, criterion 2;
// design choice 1): the package's `dependencies` hold nothing else, and no source file in `src/`
// that is not a test imports any other package, so the extension takes effect only through the
// contract's extension points.
//
// The package compiles without Node.js types, so the test reads its files through Vite's
// `import.meta.glob`, which Vitest expands when it loads the test, instead of through `node:fs`.
import { describe, expect, it } from "vitest";

declare global {
  interface ImportMeta {
    /** Vite's glob import, in the eager form with one export of each matched module. */
    glob<T>(
      patterns: string | string[],
      options: { eager: true; import: "default"; query?: string },
    ): Record<string, T>;
  }
}

const manifests = import.meta.glob<{ dependencies?: Record<string, string> }>("../package.json", {
  eager: true,
  import: "default",
});

/** The text of every `.ts` file in `src/` that is not a test, by path from this folder. */
const sources = import.meta.glob<string>(["../src/**/*.ts", "!../src/**/*.test.ts"], {
  eager: true,
  import: "default",
  query: "?raw",
});

/** The module specifiers of the static imports, re-exports, and dynamic imports of a source text. */
function specifiers(text: string): string[] {
  const patterns = [
    /\b(?:import|export)\s[^;]*?\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  return patterns.flatMap((pattern) =>
    [...text.matchAll(pattern)].flatMap(([, specifier]) =>
      specifier === undefined ? [] : [specifier],
    ),
  );
}

describe("the package's imports (Req 13.2)", () => {
  it("declares @rackwalk/contract as its only dependency", () => {
    const manifest = manifests["../package.json"];
    expect(manifest?.dependencies).toEqual({ "@rackwalk/contract": "*" });
  });

  it("imports no package other than @rackwalk/contract from a source file", () => {
    const files = Object.keys(sources);
    expect(files).toContain("../src/declaration.ts");
    expect(files.some((file) => file.endsWith(".test.ts"))).toBe(false);
    const foreign = Object.entries(sources).flatMap(([file, text]) =>
      specifiers(text)
        .filter((specifier) => !specifier.startsWith(".") && specifier !== "@rackwalk/contract")
        .map((specifier) => `${file}: ${specifier}`),
    );
    expect(foreign).toEqual([]);
  });

  it("finds the imports of a source text", () => {
    const text = [
      'import { a } from "@rackwalk/contract";',
      'import type { B } from "./b.js";',
      "import {\n  c,\n  d,\n} from 'other-package';",
      'export { e } from "../e.js";',
      'import "side-effect";',
      'const f = await import("dynamic");',
    ].join("\n");
    expect(specifiers(text).sort()).toEqual(
      ["../e.js", "./b.js", "@rackwalk/contract", "dynamic", "other-package", "side-effect"].sort(),
    );
  });
});
