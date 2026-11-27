// Feature: hall-view, Property 10: Health_Summary counts.
// For all displayed states and settings of the View_Layers, the Health_Summary count for an
// Equipment_Kind and a Health_State equals the number of Equipment items of that Equipment_Kind in
// that Health_State in the current Data_Hall, and, for a Link_Kind of an Extension whose
// View_Layer is on, the count for that Link_Kind and a Health_State equals the number of that
// Data_Hall's Links of the Link_Kind in that Health_State.
//
// **Validates: Requirements 3.7, 3.16**
//
// The oracle reads the generated `LayoutAndState` and the declarations directly, not the displayed
// state. An Equipment item counts while its placement's entity is in `entities` (a fresh state
// holds every Rack and Row of its placements), and a Link while both endpoint Components and
// their entities are held; each counts in its `health.equipment` or `health.items` Health_State,
// or Unknown where the entry is missing. Every declared Equipment_Kind is listed in declaration
// order, then the undeclared kinds of counted Equipment in code-unit order. A Link_Kind is listed
// exactly when its Extension's name is in `layersOn` or the Extension declares no View_Layer
// (design choice 28).
//
// The generated View_Layer display names (`Layer N`) differ from the Extension names (`ExtN`),
// and the View_Layer settings mix in display names as decoys, so code that keyed `layersOn` by the
// display name fails. Each case also drops some health entries, leaves out a suffix of the
// declarations so some Equipment_Kinds are undeclared, and, in half the cases, holds unresolved
// references. Equipment counts are compared across two View_Layer settings (Req 4.21), and the
// totals are checked against the counted items.
import type {
  ComponentKey,
  EntityKey,
  ExtensionDeclarationPublic,
  HealthState,
  KindName,
  LayoutAndState,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbPublicDeclarations,
  type PublicDeclarationSet,
} from "../../test/support/arb/declarations.js";
import { arbLayoutAndState } from "../../test/support/arb/hall-state.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import { healthSummary, type StateCounts, type SummaryCounts } from "./summary.js";

const NUM_RUNS = 150;
const TEST_TIMEOUT_MS = 120_000;

interface Case {
  set: PublicDeclarationSet;
  response: LayoutAndState;
  /** How many declarations, from the first, the summary is given. */
  declCount: number;
  /** Extension names whose View_Layer is on, in the first and the second setting. */
  layersA: string[];
  layersB: string[];
  /** View_Layer display names mixed into both settings; they must turn nothing on. */
  decoys: string[];
  /** Draws which health entries are dropped, about one in four, in key order. */
  g: fc.GeneratorValue;
}

const arbCase: fc.Arbitrary<Case> = arbPublicDeclarations().chain((set) => {
  const layered = set.declarations.filter((d) => d.viewLayer !== undefined);
  const names = layered.map((d) => d.name);
  const displayNames = layered.map((d) => d.viewLayer ?? "");
  return fc.record({
    set: fc.constant(set),
    response: fc.boolean().chain((dangling) => arbLayoutAndState(set, { dangling })),
    declCount: fc.integer({ min: 0, max: set.declarations.length }),
    layersA: fc.subarray(names),
    layersB: fc.subarray(names),
    decoys: fc.subarray(displayNames),
    g: fc.gen(),
  });
});

function zero(): StateCounts {
  return { Critical: 0, Degraded: 0, Unknown: 0, Healthy: 0 };
}

function total(counts: StateCounts): number {
  return counts.Critical + counts.Degraded + counts.Unknown + counts.Healthy;
}

/** A copy of the response without the health entries that `g` drops. */
function dropHealth(response: LayoutAndState, g: fc.GeneratorValue): LayoutAndState {
  const copy = structuredClone(response);
  for (const record of [copy.health.equipment, copy.health.items] as Record<string, unknown>[]) {
    for (const key of Object.keys(record).sort()) {
      if (g(fc.integer, { min: 0, max: 3 }) === 0) delete record[key];
    }
  }
  return copy;
}

/** The Health_Summary that the oracle expects (see the header). */
function expected(
  response: LayoutAndState,
  decls: readonly ExtensionDeclarationPublic[],
  layersOn: ReadonlySet<string>,
): SummaryCounts {
  const entityKeys = new Set<EntityKey>(response.entities.map((e) => e.key));

  const declared: KindName[] = [];
  for (const decl of decls) {
    for (const kind of decl.equipmentKinds) {
      if (!declared.includes(kind.name)) declared.push(kind.name);
    }
  }
  const byKind = new Map<KindName, StateCounts>(declared.map((k) => [k, zero()]));
  const undeclared: KindName[] = [];
  for (const row of response.dataHall.rows) {
    for (const rack of row.racks) {
      for (const p of rack.placements) {
        if (!entityKeys.has(p.entityKey)) continue;
        let counts = byKind.get(p.equipmentKind);
        if (counts === undefined) {
          counts = zero();
          byKind.set(p.equipmentKind, counts);
          undeclared.push(p.equipmentKind);
        }
        const state: HealthState = response.health.equipment[p.entityKey]?.state ?? "Unknown";
        counts[state] += 1;
      }
    }
  }
  undeclared.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const componentEntity = new Map<ComponentKey, EntityKey>(
    response.components.map((c) => [c.key, c.entityKey]),
  );
  const endpointHeld = (key: ComponentKey): boolean => {
    const entity = componentEntity.get(key);
    return entity !== undefined && entityKeys.has(entity);
  };
  const links: SummaryCounts["links"] = [];
  for (const decl of decls) {
    if (decl.viewLayer !== undefined && !layersOn.has(decl.name)) continue;
    for (const kind of decl.linkKinds) {
      const counts = zero();
      for (const link of response.links) {
        if (link.kind !== kind.name) continue;
        if (!endpointHeld(link.endpoints[0]) || !endpointHeld(link.endpoints[1])) continue;
        counts[response.health.items[link.key]?.state ?? "Unknown"] += 1;
      }
      links.push({ kind: kind.name, extension: decl.name, counts });
    }
  }

  return {
    equipment: [...declared, ...undeclared].map((kind) => ({
      kind,
      counts: byKind.get(kind) ?? zero(),
    })),
    links,
  };
}

describe("Feature: hall-view, Property 10: Health_Summary counts", () => {
  it(
    "counts every Equipment_Kind whatever View_Layers are on and the Link_Kinds of the on View_Layers",
    () => {
      let layeredLinksCounted = 0;
      let undeclaredKinds = 0;
      let missingHealth = 0;

      fc.assert(
        fc.property(arbCase, ({ set, response, declCount, layersA, layersB, decoys, g }) => {
          const served = dropHealth(response, g);
          const state = fromLayoutAndState(served);
          const decls = set.declarations.slice(0, declCount);
          const onA = new Set([...layersA, ...decoys]);
          const onB = new Set([...layersB, ...decoys]);

          const summaryA = healthSummary(state, decls, onA);
          const summaryB = healthSummary(state, decls, onB);
          const wantA = expected(served, decls, new Set(layersA));
          expect(summaryA).toEqual(wantA);
          expect(summaryB).toEqual(expected(served, decls, new Set(layersB)));

          // Equipment counts do not depend on the View_Layers (Req 4.21).
          expect(summaryB.equipment).toEqual(summaryA.equipment);
          // The display names alone turn no View_Layer on.
          expect(healthSummary(state, decls, new Set(decoys)).links).toEqual(
            expected(served, decls, new Set()).links,
          );

          // Totals: every counted Equipment item and Link is counted once.
          const entityKeys = new Set(served.entities.map((e) => e.key));
          const placed = served.dataHall.rows
            .flatMap((row) => row.racks.flatMap((rack) => rack.placements))
            .filter((p) => entityKeys.has(p.entityKey)).length;
          expect(summaryA.equipment.reduce((n, e) => n + total(e.counts), 0)).toBe(placed);
          const shownKinds = new Set(summaryA.links.map((l) => l.kind));
          const heldComponents = new Set(
            served.components.filter((c) => entityKeys.has(c.entityKey)).map((c) => c.key),
          );
          const shownLinks = served.links.filter(
            (l) =>
              shownKinds.has(l.kind) &&
              heldComponents.has(l.endpoints[0]) &&
              heldComponents.has(l.endpoints[1]),
          ).length;
          expect(summaryA.links.reduce((n, l) => n + total(l.counts), 0)).toBe(shownLinks);

          // Every declaration with every View_Layer on, so that the counts of layered Link_Kinds
          // are checked in every case that holds such a Link, not only when the drawn slice and
          // setting happen to include its Extension.
          const allLayered = new Set(
            set.declarations.filter((d) => d.viewLayer !== undefined).map((d) => d.name),
          );
          const summaryAll = healthSummary(state, set.declarations, allLayered);
          expect(summaryAll).toEqual(expected(served, set.declarations, allLayered));
          if (summaryAll.links.some((l) => allLayered.has(l.extension) && total(l.counts) > 0)) {
            layeredLinksCounted += 1;
          }
          const declaredKinds = new Set(decls.flatMap((d) => d.equipmentKinds.map((k) => k.name)));
          if (summaryA.equipment.some((e) => !declaredKinds.has(e.kind))) undeclaredKinds += 1;
          if (
            Object.keys(served.health.equipment).length <
            Object.keys(response.health.equipment).length
          ) {
            missingHealth += 1;
          }
        }),
        { numRuns: NUM_RUNS },
      );

      expect(layeredLinksCounted).toBeGreaterThan(0);
      expect(undeclaredKinds).toBeGreaterThan(0);
      expect(missingHealth).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
