// The source check that the kind-free core of the Quantity_Gauges and Color_By_Modes names no kind
// and no field of any Extension (hall-polish Requirement 1, criterion 3; task 4.8). The client parts
// of the Extensions register the gauges, traffic marks, and modes with their fields; the core in
// `render-model/quantity.ts` and `render-model/color-by.ts` only reads what they register.
import { COMPUTE_KINDS } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { COMPUTE_CLIENT_PART } from "../src/extensions/compute/appearances.js";
import { GENERIC_CLIENT_PART } from "../src/extensions/generic/appearances.js";
import { NETWORK_CLIENT_PART } from "../src/extensions/network/appearances.js";
import { COMPUTE_PUBLIC_DECLARATION } from "./support/arb/declarations.js";

/** The part of `node:fs/promises` that this test uses; the client has no Node types. */
interface SourceFs {
  readFile(path: URL, encoding: "utf8"): Promise<string>;
  readdir(path: URL): Promise<string[]>;
}

async function nodeFs(): Promise<SourceFs> {
  const specifier = "node:fs/promises";
  return (await import(/* @vite-ignore */ specifier)) as SourceFs;
}

const CORE_SOURCES = ["quantity.ts", "color-by.ts"].map((file) => ({
  file,
  url: new URL(`../src/render-model/${file}`, import.meta.url),
}));

/**
 * The kinds of the Network_Extension and the Generic_Extension, whose declarations live in
 * packages that the client does not import.
 */
const OTHER_EXTENSION_KINDS = [
  "Switch",
  "Switch_Equipment",
  "Network_Rack",
  "Network_Port",
  "Virtual_Interface",
  "Network",
  "Network_Membership",
  "Network_Cable",
  "Generic_Resource",
  "Generic_Equipment",
  "Generic_Rack",
];

const CLIENT_PARTS = [COMPUTE_CLIENT_PART, NETWORK_CLIENT_PART, GENERIC_CLIENT_PART];

/** The values of every `field`, `inField`, `outField`, and `id` property in a client part. */
function namesIn(value: unknown, into: Set<string>): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) namesIn(item, into);
  } else if (typeof value === "object" && value !== null) {
    for (const [key, inner] of Object.entries(value)) {
      if (["field", "inField", "outField", "id"].includes(key) && typeof inner === "string") {
        into.add(inner);
      } else {
        namesIn(inner, into);
      }
    }
  }
  return into;
}

/** The registrable mode identifiers that `color-by.ts` may name, such as `availability-zone`. */
const CORE_MODE_IDS = new Set(
  CLIENT_PARTS.flatMap((part) => part.colorByModes ?? []).map((mode) => mode.id),
);

/** Every kind name, declared field, registered field, and appearance identifier of an Extension. */
function extensionNames(): Set<string> {
  const names = new Set<string>([...Object.values(COMPUTE_KINDS), ...OTHER_EXTENSION_KINDS]);
  const d = COMPUTE_PUBLIC_DECLARATION;
  for (const kind of [
    ...d.entityKinds,
    ...d.equipmentKinds,
    ...d.rackKinds,
    ...d.componentKinds,
    ...d.linkKinds,
    ...d.associationKinds,
  ]) {
    names.add(kind.name);
  }
  for (const kind of d.entityKinds) {
    for (const field of kind.fields) names.add(field.name);
  }
  for (const part of CLIENT_PARTS) namesIn(part.appearances, names);
  for (const part of CLIENT_PARTS) {
    for (const mode of part.colorByModes ?? []) {
      names.add(mode.field);
      for (const id of mode.appearances) names.add(id);
    }
  }
  // A mode identifier is a core `COLOR_BY_MODES` value from the contract, not an Extension name.
  for (const id of CORE_MODE_IDS) names.delete(id);
  return names;
}

/** The identifiers and hyphenated words of a source, with its comments removed. */
function tokensOf(source: string): Set<string> {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
  return new Set(code.match(/[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*/g) ?? []);
}

describe("the kind-free Quantity_Gauge and Color_By core (hall-polish Req 1.3)", () => {
  const names = extensionNames();

  it("collects the names that the check looks for", () => {
    for (const name of [
      COMPUTE_KINDS.vmServer,
      "vcpuCount",
      "memoryBytes",
      "cpuUtilization",
      "trafficInBitsPerSecond",
      "linkState",
      "compute-vm-server",
      "Network_Port",
    ]) {
      expect(names).toContain(name);
    }
  });

  it("finds an Extension field in a client part's source, so the scan would catch one", async () => {
    const fs = await nodeFs();
    const source = await fs.readFile(
      new URL("../src/extensions/compute/appearances.ts", import.meta.url),
      "utf8",
    );
    const tokens = tokensOf(source);
    expect(tokens).toContain("vcpuCount");
    expect(tokens).toContain("compute-vm-server");
  });

  for (const { file, url } of CORE_SOURCES) {
    it(`render-model/${file} names no kind and no field of any Extension`, async () => {
      const fs = await nodeFs();
      const tokens = tokensOf(await fs.readFile(url, "utf8"));
      expect([...names].filter((name) => tokens.has(name))).toEqual([]);
    });
  }
});

// The source check of the one kind-name comparison that chooses a look (hall-polish Requirement
// 1, criterion 3; task 7.3): `faceContentOf` in `render-model/face-furniture.ts` compares the kind
// name with VM_Server and Host_Server, so that every VM_Server carries the VM_Marker and no
// Host_Server does. Every other look comes from the appearance registered under the kind's
// appearance identifier.

/** The source folders of the Hall_Renderer. */
const RENDERER_DIRS = ["render-model", "renderer", "geometry"];

/**
 * The comparisons outside `faceContentOf` that exist for the VM_Marker alone and choose no look
 * from an appearance: whether a face's VM_Marker is shown this frame (`faceIndicators`), and the
 * VM_Marker furniture of the table that callers without a registry use. `changeMark` is listed
 * here too although it is not about the VM_Marker: it decides whether a VM's Power_State change
 * counts for the Change_Pulse (hall-polish Requirement 16, criterion 1) and picks no look.
 */
const VM_MARKER_ONLY = [
  "render-model/draw-set.ts:faceIndicators",
  "geometry/face-layout.ts:DEFAULT_FACE_FURNITURE",
  // Whether a VM's Power_State change counts for the Change_Pulse (Req 16.1); picks no look.
  "render-model/change-pulse.ts:changeMark",
];

/** A source with its comments blanked, keeping every line in place. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, " ");
}

/** A pattern that finds a comparison of a value with a fixed kind name. */
function kindComparison(kindNames: readonly string[]): RegExp {
  const fixed = `(?:COMPUTE_KINDS\\.\\w+|["'\`](?:${kindNames.join("|")})["'\`])`;
  return new RegExp(
    [
      `(?:===|!==|==|!=)\\s*${fixed}`,
      `${fixed}\\s*(?:===|!==|==|!=)`,
      `\\bcase\\s+${fixed}`,
      `\\[\\s*${fixed}\\s*\\]\\s*:`,
    ].join("|"),
  );
}

/** `file:declaration` for each line of `source` that compares with a fixed kind name. */
function comparisonsIn(file: string, source: string, pattern: RegExp): string[] {
  const found: string[] = [];
  let declaration = "(module)";
  for (const line of withoutComments(source).split("\n")) {
    const top = /^(?:export\s+)?(?:async\s+)?(?:function\*?|const|let|class)\s+(\w+)/.exec(line);
    if (top?.[1] !== undefined) declaration = top[1];
    if (pattern.test(line)) found.push(`${file}:${declaration}`);
  }
  return found;
}

describe("the one kind-name comparison of the Hall_Renderer (hall-polish Req 1.3)", () => {
  const kindNames = [
    ...new Set([
      ...Object.values(COMPUTE_KINDS),
      ...OTHER_EXTENSION_KINDS,
      ...COMPUTE_PUBLIC_DECLARATION.equipmentKinds.map((k) => k.name),
      ...COMPUTE_PUBLIC_DECLARATION.rackKinds.map((k) => k.name),
    ]),
  ];
  const pattern = kindComparison(kindNames);

  async function rendererComparisons(): Promise<Map<string, string>> {
    const fs = await nodeFs();
    const out = new Map<string, string>();
    for (const dir of RENDERER_DIRS) {
      const base = new URL(`../src/${dir}/`, import.meta.url);
      for (const name of await fs.readdir(base)) {
        if (!/\.tsx?$/.test(name) || /\.test\.tsx?$/.test(name)) continue;
        const source = await fs.readFile(new URL(name, base), "utf8");
        for (const at of comparisonsIn(`${dir}/${name}`, source, pattern)) out.set(at, source);
      }
    }
    return out;
  }

  it("finds a comparison with a fixed kind name, so the scan would catch one", () => {
    const sample = [
      "function a(kind) {",
      "  return kind === COMPUTE_KINDS.vmServer;",
      "}",
      'const b = (kind) => "Switch_Equipment" !== kind;',
      "function c(kind) {",
      "  switch (kind) { case 'Generic_Equipment': return 1; }",
      "}",
      "const d = { [COMPUTE_KINDS.hostRack]: 1 };",
      "// kind === COMPUTE_KINDS.vmServer in a comment is not code",
    ].join("\n");
    expect(comparisonsIn("x.ts", sample, pattern)).toEqual([
      "x.ts:a",
      "x.ts:b",
      "x.ts:c",
      "x.ts:d",
    ]);
  });

  it("compares a kind name with a fixed name in faceContentOf only, for the VM_Marker", async () => {
    const found = await rendererComparisons();
    const places = [...found.keys()];
    expect(places).toContain("render-model/face-furniture.ts:faceContentOf");
    expect(places.filter((p) => !VM_MARKER_ONLY.includes(p))).toEqual([
      "render-model/face-furniture.ts:faceContentOf",
    ]);
    // The comparisons outside faceContentOf choose no look: their modules resolve no appearance.
    for (const place of places) {
      if (place.endsWith(":faceContentOf")) continue;
      expect(found.get(place), place).not.toMatch(/\bresolveAppearance\b|\bresolveRackLook\b/);
    }
  });

  it("compares in faceContentOf with VM_Server and Host_Server only, for the VM_Marker", async () => {
    const fs = await nodeFs();
    const source = withoutComments(
      await fs.readFile(new URL("../src/render-model/face-furniture.ts", import.meta.url), "utf8"),
    );
    const start = source.indexOf("export function faceContentOf(");
    expect(start).toBeGreaterThanOrEqual(0);
    const end = source.indexOf("\n}\n", start);
    const body = source.slice(start, end);
    const compared = body.match(/const (\w+) = kindName === COMPUTE_KINDS\.\w+;/g) ?? [];
    expect(compared).toEqual([
      "const vmServer = kindName === COMPUTE_KINDS.vmServer;",
      "const hostServer = kindName === COMPUTE_KINDS.hostServer;",
    ]);
    // The appearance comes from the registry under the kind's appearance identifier.
    expect(body).toMatch(/resolveAppearance\(\{ category: "equipment", kind \}, registry\)/);
    // The hostServer flag is read only to leave face markers, and their variants
    // (network-topology design choice 21), off Host_Servers.
    expect(body.match(/(?<!\.)\bhostServer\b/g)).toHaveLength(3);
    expect(body).toMatch(
      /vmServer \? VM_MARKER : hostServer \? undefined : fromAppearance\?\.marker/,
    );
  });
});
