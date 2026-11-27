// Feature: hall-view, Property 11: Health_Summary highlight.
// For all displayed states and picked Health_Summary counts, the highlighted Hall_Items equal the
// Equipment items of the count's Equipment_Kind, or the Links of the count's Link_Kind, that have
// the count's Health_State, and the Overview_Map highlights equal the Racks that hold such an
// Equipment item or the Equipment of a Component that such a Link connects; and picking the same
// count again, activating the Clear_Selection_Control, or turning off the View_Layer of the
// count's Link_Kind leaves no Health_Summary highlight.
//
// **Validates: Requirements 3.8, 3.14, 3.15, 3.22**
//
// The oracle reads the generated `LayoutAndState` and the declaration structure directly, not the
// displayed state. An Equipment item is highlighted while its placement's entity is in `entities`,
// and a Link while both endpoint Components and their entities are held, each in its
// `health.equipment` or `health.items` Health_State, or Unknown where the entry is missing (the
// rules of Property 10). A Rack is highlighted while it holds such an Equipment item, or the
// Equipment item of an endpoint entity of such a Link, and lies in a Row that the geometry was
// built from: some cases build the geometry from a subset of the Rows, as the Overview_Map draws
// only the Racks of the geometry.
//
// Picks are drawn from the counts of held items, from any declared kind with either category, and
// from a kind that nothing declares, with any Health_State. The View_Layer that is turned off is
// named by an Extension name or, as a decoy, by a View_Layer display name (design choice 28); only
// the Extension name of a layered Extension that declares the pick's Link_Kind clears the pick.
// Each case drops some health entries and, in half the cases, holds unresolved references.
import {
  type ComponentKey,
  type EntityKey,
  type HealthState,
  type KindName,
  type LayoutAndState,
  type RackId,
  SEVERITY_ORDER,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbPublicDeclarations,
  type PublicDeclarationSet,
} from "../../test/support/arb/declarations.js";
import { arbLayoutAndState, pick as pickOne } from "../../test/support/arb/hall-state.js";
import { placeHall } from "../geometry/place-hall.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import {
  clearSummaryPick,
  type HighlightSet,
  type SummaryPick,
  summaryHighlight,
  summaryPickAfterLayerOff,
  toggleSummaryPick,
} from "./summary.js";

const NUM_RUNS = 150;
const TEST_TIMEOUT_MS = 120_000;

/** A kind name that no declaration declares and no item has. */
const ABSENT_KIND = "Absent_Kind" as KindName;

interface Case {
  set: PublicDeclarationSet;
  response: LayoutAndState;
  g: fc.GeneratorValue;
}

const arbCase: fc.Arbitrary<Case> = arbPublicDeclarations().chain((set) =>
  fc.record({
    set: fc.constant(set),
    response: fc.boolean().chain((dangling) => arbLayoutAndState(set, { dangling })),
    g: fc.gen(),
  }),
);

/** A highlight as sorted key lists, so that comparisons ignore Set order. */
interface Keys {
  equipment: string[];
  links: string[];
  racks: string[];
}

const EMPTY: Keys = { equipment: [], links: [], racks: [] };

const sorted = (values: Iterable<string>): string[] => [...values].sort();

function keysOf(highlight: HighlightSet): Keys {
  return {
    equipment: sorted(highlight.equipment),
    links: sorted(highlight.links),
    racks: sorted(highlight.racks),
  };
}

/** A copy of the response without the health entries that `g` drops, about one in four. */
function dropHealth(response: LayoutAndState, g: fc.GeneratorValue): LayoutAndState {
  const copy = structuredClone(response);
  for (const record of [copy.health.equipment, copy.health.items] as Record<string, unknown>[]) {
    for (const key of Object.keys(record).sort()) {
      if (g(fc.integer, { min: 0, max: 3 }) === 0) delete record[key];
    }
  }
  return copy;
}

/** The highlight that the oracle expects for the pick (see the header). */
function expectedHighlight(
  response: LayoutAndState,
  placedRacks: ReadonlySet<string>,
  pick: SummaryPick | null,
): Keys {
  if (pick === null) return EMPTY;
  const entityKeys = new Set<string>(response.entities.map((e) => e.key));
  const placementOf = new Map<EntityKey, { kind: KindName; rack: RackId }>();
  for (const row of response.dataHall.rows) {
    for (const rack of row.racks) {
      for (const p of rack.placements) {
        if (entityKeys.has(p.entityKey)) {
          placementOf.set(p.entityKey, { kind: p.equipmentKind, rack: rack.id });
        }
      }
    }
  }
  const equipment = new Set<string>();
  const links = new Set<string>();
  const racks = new Set<string>();
  const addRackOf = (entity: EntityKey): void => {
    const placement = placementOf.get(entity);
    if (placement !== undefined && placedRacks.has(placement.rack)) racks.add(placement.rack);
  };

  if (pick.category === "equipment") {
    for (const [key, placement] of placementOf) {
      if (placement.kind !== pick.kind) continue;
      if ((response.health.equipment[key]?.state ?? "Unknown") !== pick.state) continue;
      equipment.add(key);
      addRackOf(key);
    }
  } else {
    const entityOf = new Map<ComponentKey, EntityKey>(
      response.components.map((c) => [c.key, c.entityKey]),
    );
    for (const link of response.links) {
      if (link.kind !== pick.kind) continue;
      const ends = link.endpoints.map((end) => entityOf.get(end));
      if (ends.some((entity) => entity === undefined || !entityKeys.has(entity))) continue;
      if ((response.health.items[link.key]?.state ?? "Unknown") !== pick.state) continue;
      links.add(link.key);
      for (const entity of ends) if (entity !== undefined) addRackOf(entity);
    }
  }
  return { equipment: sorted(equipment), links: sorted(links), racks: sorted(racks) };
}

/** The pick after the View_Layer named `extension` is turned off, as the oracle expects it. */
function expectedAfterLayerOff(
  set: PublicDeclarationSet,
  pick: SummaryPick | null,
  extension: string,
): SummaryPick | null {
  if (pick === null || pick.category !== "link") return pick;
  const owner = set.structure.linkKinds.find((lk) => lk.name === pick.kind)?.extension;
  const layered = set.declarations.some((d) => d.name === extension && d.viewLayer !== undefined);
  return owner === extension && layered ? null : pick;
}

function samePickOracle(a: SummaryPick, b: SummaryPick): boolean {
  return a.kind === b.kind && a.category === b.category && a.state === b.state;
}

/** One picked count (see the header). */
function drawPick(
  g: fc.GeneratorValue,
  set: PublicDeclarationSet,
  response: LayoutAndState,
): SummaryPick {
  const placements = response.dataHall.rows.flatMap((row) =>
    row.racks.flatMap((rack) => rack.placements),
  );
  const mode = g(fc.nat, { max: 3 });
  if (mode === 0 && placements.length > 0) {
    const p = pickOne(g, placements);
    const state: HealthState = response.health.equipment[p.entityKey]?.state ?? "Unknown";
    return { kind: p.equipmentKind, category: "equipment", state };
  }
  if (mode === 1 && response.links.length > 0) {
    const link = pickOne(g, response.links);
    const state: HealthState = response.health.items[link.key]?.state ?? "Unknown";
    return { kind: link.kind, category: "link", state };
  }
  // Any kind with either category, so mismatched categories and absent kinds are drawn too.
  const kinds = [
    ...set.structure.equipmentKinds.map((k) => k.name),
    ...set.structure.linkKinds.map((k) => k.name),
    ABSENT_KIND,
  ];
  return {
    kind: pickOne(g, kinds),
    category: pickOne(g, ["equipment", "link"] as const),
    state: pickOne(g, SEVERITY_ORDER),
  };
}

describe("Feature: hall-view, Property 11: Health_Summary highlight", () => {
  it(
    "highlights the items of the picked count and their Racks, and clears on re-pick, clear, and layer off",
    () => {
      let equipmentHighlighted = 0;
      let linksHighlighted = 0;
      let racksLeftOut = 0;
      let clearedByLayerOff = 0;

      fc.assert(
        fc.property(arbCase, ({ set, response, g }) => {
          const served = dropHealth(response, g);
          const state = fromLayoutAndState(served);
          const allRows = served.dataHall.rows;
          const geometryRows =
            g(fc.nat, { max: 2 }) > 0 ? allRows : allRows.filter(() => g(fc.boolean));
          const geometry = placeHall({ ...served.dataHall, rows: geometryRows });
          const placedRacks = new Set<string>(
            geometryRows.flatMap((row) => row.racks.map((rack) => rack.id)),
          );
          const allRacks = new Set<string>(
            allRows.flatMap((row) => row.racks.map((rack) => rack.id)),
          );

          const pick = drawPick(g, set, served);
          const other = drawPick(g, set, served);
          const want = expectedHighlight(served, placedRacks, pick);
          const shown = (p: SummaryPick | null): Keys =>
            keysOf(summaryHighlight(state, geometry, p));

          // The highlight of the pick (Req 3.8), and none without a pick.
          expect(shown(pick)).toEqual(want);
          expect(shown(null)).toEqual(EMPTY);

          // Picking a count from no pick or from another count shows that count's highlight.
          expect(toggleSummaryPick(null, pick)).toEqual(pick);
          expect(toggleSummaryPick(other, pick)).toEqual(samePickOracle(other, pick) ? null : pick);

          // Picking the same count again leaves no highlight (Req 3.14).
          const again = toggleSummaryPick(pick, { ...pick });
          expect(again).toBeNull();
          expect(shown(again)).toEqual(EMPTY);

          // The Clear_Selection_Control leaves no highlight (Req 3.15).
          expect(clearSummaryPick(pick)).toBeNull();
          expect(clearSummaryPick(null)).toBeNull();
          expect(shown(clearSummaryPick(pick))).toEqual(EMPTY);

          // Turning off a View_Layer, named by an Extension name or a display-name decoy (Req 3.22).
          const names = [
            ...set.declarations.map((d) => d.name),
            ...set.declarations.flatMap((d) => (d.viewLayer !== undefined ? [d.viewLayer] : [])),
          ];
          const extension = pickOne(g, names);
          const after = summaryPickAfterLayerOff(pick, set.declarations, extension);
          expect(after).toEqual(expectedAfterLayerOff(set, pick, extension));
          expect(shown(after)).toEqual(after === null ? EMPTY : want);

          // Turning off the View_Layer of the Extension that declares a picked Link_Kind: the
          // drawn pick, and a pick of a Link of a layered Extension, so that the case of a shown
          // Link highlight that the layer clears is drawn often enough to count.
          const layeredOwner = (kind: KindName): string | undefined => {
            const owner = set.structure.linkKinds.find((lk) => lk.name === kind)?.extension;
            const decl = set.declarations.find((d) => d.name === owner);
            return decl?.viewLayer !== undefined ? owner : undefined;
          };
          const checkLayerOff = (linkPick: SummaryPick): void => {
            const owner = layeredOwner(linkPick.kind);
            if (linkPick.category !== "link" || owner === undefined) return;
            const off = summaryPickAfterLayerOff(linkPick, set.declarations, owner);
            expect(off).toBeNull();
            expect(shown(off)).toEqual(EMPTY);
            if (expectedHighlight(served, placedRacks, linkPick).links.length > 0) {
              clearedByLayerOff += 1;
            }
          };
          checkLayerOff(pick);
          const layeredLinks = served.links.filter((link) => layeredOwner(link.kind) !== undefined);
          if (layeredLinks.length > 0) {
            const link = pickOne(g, layeredLinks);
            checkLayerOff({
              kind: link.kind,
              category: "link",
              state: served.health.items[link.key]?.state ?? "Unknown",
            });
          }

          if (want.equipment.length > 0 && want.racks.length > 0) equipmentHighlighted += 1;
          if (want.links.length > 0 && want.racks.length > 0) linksHighlighted += 1;
          if (
            expectedHighlight(served, allRacks, pick).racks.length > want.racks.length &&
            want.equipment.length + want.links.length > 0
          ) {
            racksLeftOut += 1;
          }
        }),
        { numRuns: NUM_RUNS },
      );

      expect(equipmentHighlighted).toBeGreaterThan(0);
      expect(linksHighlighted).toBeGreaterThan(0);
      expect(racksLeftOut).toBeGreaterThan(0);
      expect(clearedByLayerOff).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
