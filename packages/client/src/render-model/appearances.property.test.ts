// Feature: hall-view, Property 3: Appearance-or-plain fallback.
// For all Equipment_Kinds, Component_Kinds, Link_Kinds, and Rack_Kinds and any appearance
// registry, an item of the kind is built from the kind's appearance when the registry provides the
// kind's appearance identifier, and otherwise as the plain fallback (a plain unit labelled with the
// Equipment_Kind name, a plain marker labelled with the Component_Kind name, a plain line labelled
// with the Link_Kind name in the tooltip, or an Overview_Map cell labelled with the Rack_Kind
// name), and never both.
//
// **Validates: Requirements 1.10, 1.11, 3.10, 3.19, 10.2, 10.3, 10.10**
//
// Registries come two ways. Built registries come from generated client parts through
// `buildAppearanceRegistry` and, separately, through `registerClientPart` one part at a time; the
// oracle replays the registration rules on its own (first part of an Extension wins, first
// identifier in a category wins, an Overview_Map look equal to the plain cell's or to an accepted
// one is left out) to know which identifiers each registry provides. Raw registries are plain maps
// behind the `AppearanceRegistry` interface, so any registry is covered, not only built ones.
// Extension names, identifiers, and Overview_Map looks come from small pools, so duplicate parts,
// duplicate identifiers, one identifier in several categories, and look clashes are all common,
// and kinds name both registered and unregistered identifiers.
import type { KindName } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type AppearanceCategory,
  type AppearanceRegistry,
  BOTH_FACES,
  buildAppearanceRegistry,
  type ClientExtensionPart,
  type ComponentAppearance,
  EMPTY_APPEARANCE_REGISTRY,
  type EquipmentAppearance,
  type KindRef,
  type LinkAppearance,
  type OverviewAppearance,
  type OverviewOutline,
  type OverviewPattern,
  PLAIN_OVERVIEW_LOOK,
  registerClientPart,
  resolveAppearance,
} from "./appearances.js";

const NUM_RUNS = 200;

const CATEGORIES: readonly AppearanceCategory[] = ["equipment", "component", "link", "overview"];
const OUTLINES: readonly OverviewOutline[] = ["solid", "double", "dashed", "dotted", "thick"];
const PATTERNS: readonly OverviewPattern[] = [
  "none",
  "diagonal-hatch",
  "cross-hatch",
  "dots",
  "horizontal-lines",
];

const arbId = fc.constantFrom("a", "b", "c", "d", "e", "f");
/** Identifiers that kinds may name: the pool above plus ones that no appearance uses. */
const arbKindId = fc.oneof(arbId, fc.constantFrom("unregistered", ""), fc.string());
const arbKindName = fc.string({ minLength: 1, maxLength: 12 }).map((name) => name as KindName);
const arbStyle = fc.constantFrom("s1", "s2", "s3");

const arbEquipment: fc.Arbitrary<EquipmentAppearance> = fc.record({
  id: arbId,
  faceStyle: arbStyle,
  statusLed: fc.constant(true as const),
});
const arbComponent: fc.Arbitrary<ComponentAppearance> = fc.record({
  id: arbId,
  markerStyle: arbStyle,
});
const arbLink: fc.Arbitrary<LinkAppearance> = fc.record({ id: arbId, lineStyle: arbStyle });
const arbOverview: fc.Arbitrary<OverviewAppearance> = fc.record({
  id: arbId,
  outline: fc.constantFrom(...OUTLINES),
  pattern: fc.constantFrom(...PATTERNS),
});

const arbPart: fc.Arbitrary<ClientExtensionPart> = fc.record({
  extension: fc.constantFrom("Compute", "Network", "Generic", "Storage"),
  appearances: fc.record(
    {
      equipment: fc.array(arbEquipment, { maxLength: 4 }),
      component: fc.array(arbComponent, { maxLength: 4 }),
      link: fc.array(arbLink, { maxLength: 4 }),
      overview: fc.array(arbOverview, { maxLength: 4 }),
    },
    { requiredKeys: [] },
  ),
});

const arbKindRef: fc.Arbitrary<KindRef> = fc
  .tuple(fc.constantFrom(...CATEGORIES), arbKindName, arbKindId)
  .map(
    ([category, name, id]): KindRef =>
      category === "overview"
        ? { category, kind: { name, overviewAppearanceId: id } }
        : { category, kind: { name, appearanceId: id } },
  );

type AnyAppearance =
  | EquipmentAppearance
  | ComponentAppearance
  | LinkAppearance
  | OverviewAppearance;
type ModelTables = Record<AppearanceCategory, Map<string, AnyAppearance>>;

/** The identifiers each category provides after registering the parts, replayed independently. */
function modelTables(parts: readonly ClientExtensionPart[]): ModelTables {
  const tables: ModelTables = {
    equipment: new Map(),
    component: new Map(),
    link: new Map(),
    overview: new Map(),
  };
  const seen = new Set<string>();
  for (const part of parts) {
    if (seen.has(part.extension)) {
      continue;
    }
    seen.add(part.extension);
    for (const category of CATEGORIES) {
      const table = tables[category];
      for (const appearance of part.appearances[category] ?? []) {
        if (table.has(appearance.id)) {
          continue;
        }
        if (category === "overview") {
          const look = appearance as OverviewAppearance;
          const clashes = [
            PLAIN_OVERVIEW_LOOK,
            ...(table.values() as Iterable<OverviewAppearance>),
          ];
          if (clashes.some((o) => o.outline === look.outline && o.pattern === look.pattern)) {
            continue;
          }
        }
        table.set(appearance.id, appearance);
      }
    }
  }
  return tables;
}

function rawRegistry(tables: ModelTables): AppearanceRegistry {
  return {
    equipment: (id) => tables.equipment.get(id) as EquipmentAppearance | undefined,
    component: (id) => tables.component.get(id) as ComponentAppearance | undefined,
    link: (id) => tables.link.get(id) as LinkAppearance | undefined,
    overview: (id) => tables.overview.get(id) as OverviewAppearance | undefined,
  };
}

const idOf = (ref: KindRef): string =>
  ref.category === "overview" ? ref.kind.overviewAppearanceId : ref.kind.appearanceId;

/** Checks one resolution against the appearance that the registry is known to provide. */
function expectResolution(
  ref: KindRef,
  registry: AppearanceRegistry,
  provided: AnyAppearance | undefined,
): void {
  const resolved = resolveAppearance(ref, registry);
  expect(resolved.category).toBe(ref.category);
  expect(resolved.kindName).toBe(ref.kind.name);
  // Never both: exactly one of the two forms is present.
  expect("appearance" in resolved).not.toBe("plain" in resolved);

  if (provided !== undefined) {
    expect(resolved.source).toBe("appearance");
    if (resolved.source === "appearance") {
      expect(resolved.appearance).toBe(provided);
    }
    return;
  }

  expect(resolved.source).toBe("plain");
  if (resolved.source !== "plain") {
    return;
  }
  const name = ref.kind.name;
  switch (resolved.category) {
    case "equipment":
      expect(resolved.plain).toEqual({
        shape: "plain-unit",
        statusLed: true,
        label: { text: name, faces: BOTH_FACES },
      });
      break;
    case "component":
      expect(resolved.plain).toEqual({ shape: "plain-marker", label: name });
      break;
    case "link":
      expect(resolved.plain).toEqual({ shape: "plain-line", tooltipLabel: name });
      break;
    case "overview":
      expect(resolved.plain).toEqual({
        shape: "labelled-cell",
        label: name,
        ...PLAIN_OVERVIEW_LOOK,
      });
      break;
  }
}

describe("Property 3: Appearance-or-plain fallback", () => {
  it("resolves every kind against built registries to its appearance or its plain fallback", () => {
    fc.assert(
      fc.property(
        fc.array(arbPart, { maxLength: 6 }),
        fc.array(arbKindRef, { minLength: 1, maxLength: 20 }),
        (parts, refs) => {
          const tables = modelTables(parts);
          const built = buildAppearanceRegistry(parts).registry;
          let stepped = EMPTY_APPEARANCE_REGISTRY;
          for (const part of parts) {
            stepped = registerClientPart(stepped, part).registry;
          }
          for (const ref of refs) {
            const provided = tables[ref.category].get(idOf(ref));
            expectResolution(ref, built, provided);
            expectResolution(ref, stepped, provided);
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("resolves every kind against any registry to its appearance or its plain fallback", () => {
    fc.assert(
      fc.property(
        fc.array(arbPart, { maxLength: 6 }),
        fc.array(arbKindRef, { minLength: 1, maxLength: 20 }),
        (parts, refs) => {
          // Any registry: the raw tables keep every generated appearance, look clashes included.
          const tables: ModelTables = {
            equipment: new Map(),
            component: new Map(),
            link: new Map(),
            overview: new Map(),
          };
          for (const part of parts) {
            for (const category of CATEGORIES) {
              for (const appearance of part.appearances[category] ?? []) {
                tables[category].set(appearance.id, appearance);
              }
            }
          }
          const registry = rawRegistry(tables);
          for (const ref of refs) {
            expectResolution(ref, registry, tables[ref.category].get(idOf(ref)));
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
