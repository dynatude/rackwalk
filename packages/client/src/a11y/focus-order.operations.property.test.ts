// Feature: vm-operations, Property 22: Focus order of Component Operation controls.
// For any panel with Components, Links, and Operation controls, the focus order places each
// Component's Operation controls after the Component and after the Links that hall-view places
// directly after it, and before the next Component.
//
// **Validates: Requirements 8.2**
//
// Each case is one panel (either face) with distinct Components and plain controls in random
// display order, Links among the panel's Components and to Components of another Equipment item,
// a random subset of those Links drawn, and a random list of Operation controls for a random
// subset of the panel's Components and of the other Components. The oracle builds the order
// independently: each entry in display order, each Component followed by its drawn Links in key
// order and then by its Operation controls in the order given, each with the id
// `componentOperationControlId`. Operation controls of Components the panel does not hold never
// appear. Tab from the panel then walks exactly that order and leaves.
import type { ComponentKey, EntityKey, LinkKey, OperationName } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  componentOperationControlId,
  type HallFocusTarget,
  nextPanelFocus,
  type PanelEntry,
  type PanelEntryFocus,
  type PanelTabSource,
  panelTabOrder,
} from "./focus-order.js";

const ENTITY = "sim:host-1" as EntityKey;
const OPERATIONS = [
  "Connect_Interface",
  "Disconnect_Interface",
  "Reset_Port",
  "Enable_Port",
] as unknown as readonly OperationName[];
const CONTROLS = ["details", "close", "power-on", "reboot"] as const;

interface Case {
  source: PanelTabSource;
  links: { key: LinkKey; endpoints: [ComponentKey, ComponentKey] }[];
  drawn: boolean[];
}

const arbCase: fc.Arbitrary<Case> = fc
  .record({
    componentCount: fc.integer({ min: 0, max: 6 }),
    // At least two Components overall, so a Link always has two different ends.
    otherCount: fc.integer({ min: 2, max: 3 }),
    controls: fc.subarray([...CONTROLS]),
    face: fc.constantFrom("front" as const, "rear" as const),
  })
  .chain(({ componentCount, otherCount, controls, face }) => {
    const own = Array.from({ length: componentCount }, (_, i) => `${ENTITY}/p${i}` as ComponentKey);
    const other = Array.from({ length: otherCount }, (_, i) => `sim:sw-1/p${i}` as ComponentKey);
    const all = [...own, ...other];
    const entries: PanelEntry[] = [
      ...own.map((key) => ({ kind: "component" as const, key })),
      ...controls.map((id) => ({ kind: "control" as const, id })),
    ];
    const arbLink = fc
      .tuple(fc.constantFrom(...all), fc.constantFrom(...all))
      .filter(([a, b]) => a !== b);
    return fc.record({
      order: fc.shuffledSubarray(entries, { minLength: entries.length }),
      ends: fc.array(arbLink, { maxLength: 8 }),
      ops: fc.array(
        fc.tuple(fc.constantFrom(...all), fc.uniqueArray(fc.constantFrom(...OPERATIONS))),
        { maxLength: all.length + 2 },
      ),
      drawnSeed: fc.array(fc.boolean(), { minLength: 8, maxLength: 8 }),
      face: fc.constant(face),
    });
  })
  .map(({ order, ends, ops, drawnSeed, face }) => {
    const componentOperations = new Map<ComponentKey, readonly OperationName[]>(ops);
    return {
      source: { entityKey: ENTITY, face, entries: order, componentOperations },
      links: ends.map((endpoints, i) => ({ key: `sim:cable-${i}` as LinkKey, endpoints })),
      drawn: drawnSeed,
    };
  });

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The oracle order of hall-view Req 9.14 with vm-operations Req 8.2. */
function expectedOrder(c: Case, drawnLinks: Case["links"]): PanelEntryFocus[] {
  const ref = { entityKey: c.source.entityKey, face: c.source.face };
  const out: PanelEntryFocus[] = [];
  for (const entry of c.source.entries) {
    if (entry.kind === "control") {
      out.push({ ...ref, kind: "control", id: entry.id });
      continue;
    }
    out.push({ ...ref, kind: "component", key: entry.key });
    const links = drawnLinks
      .filter((l) => l.endpoints.includes(entry.key))
      .map((l) => l.key)
      .sort(compareText);
    for (const key of links) out.push({ ...ref, kind: "link", key, after: entry.key });
    for (const op of c.source.componentOperations?.get(entry.key) ?? []) {
      out.push({ ...ref, kind: "control", id: componentOperationControlId(entry.key, op) });
    }
  }
  return out;
}

describe("Property 22: Focus order of Component Operation controls", () => {
  it("places each Component's Operation controls after it and its Links, before the next entry", () => {
    fc.assert(
      fc.property(arbCase, (c) => {
        const drawnLinks = c.links.filter((_, i) => c.drawn[i] === true);
        const order = panelTabOrder(c.source, drawnLinks);
        expect(order).toEqual(expectedOrder(c, drawnLinks));

        // Structural check: each Operation control sits in the run that follows its own
        // Component, after every Link of that run.
        const onPanel = new Set(
          c.source.entries.flatMap((e) => (e.kind === "component" ? [e.key] : [])),
        );
        for (const [component, ops] of c.source.componentOperations ?? []) {
          const ids = ops.map((op) => componentOperationControlId(component, op));
          const at = ids.map((id) => order.findIndex((t) => t.kind === "control" && t.id === id));
          if (!onPanel.has(component)) {
            expect(at.every((i) => i < 0)).toBe(true);
            continue;
          }
          const start = order.findIndex((t) => t.kind === "component" && t.key === component);
          let end = start + 1;
          while (end < order.length && order[end]?.kind === "link") end += 1;
          expect(at).toEqual(ids.map((_, i) => end + i));
        }

        // Tab from the panel walks the order and then leaves.
        let current: HallFocusTarget = {
          kind: "panel",
          entityKey: c.source.entityKey,
          face: c.source.face,
        };
        const walked: PanelEntryFocus[] = [];
        for (;;) {
          const step = nextPanelFocus(order, current);
          if (step === undefined) break;
          walked.push(step);
          current = step;
        }
        expect(walked).toEqual(order);
      }),
      { numRuns: 100 },
    );
  });
});
