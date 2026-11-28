// Sanity checks of the definition-file arbitraries (administration task 2.4). They check that the
// generated files are valid, that they hold the value the case states, and that they cover the
// kinds and edge cases that Properties 1 and 3 rely on. The round-trip properties themselves
// (tasks 2.5 and 2.6) are not here.
import {
  type LayoutDefinition,
  parseLayoutDefinitionFile,
  parseTopologyDefinitionFile,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { slotCountIn } from "../src/layout/options.js";
import {
  arbLayoutDefinitionFile,
  arbTopologyDefinitionFile,
  type LayoutDefinitionFileCase,
} from "./support/arb/definition-files.js";
import { FIXTURE_KINDS } from "./support/fixture-extension.js";

function heightOf(c: LayoutDefinitionFileCase, kind: string): number {
  for (const declaration of c.registry.declarations) {
    const found = declaration.equipmentKinds.find(({ name }) => name === kind);
    if (found !== undefined) return found.decl.height;
  }
  throw new Error(`no Equipment_Kind ${kind}`);
}

function hasComment(text: string): boolean {
  // Comments sit outside strings; a string that holds a marker is also fine for this coarse check.
  return text.includes("//") || text.includes("/*");
}

describe("arbLayoutDefinitionFile", () => {
  const cases = fc.sample(arbLayoutDefinitionFile, { numRuns: 300, seed: 2_401 });

  it("gives files that the Layout_Parser reads as the case's definition", () => {
    for (const c of cases) {
      const parsed = parseLayoutDefinitionFile(c.text, c.declaredKinds);
      expect(parsed).toEqual({ ok: true, definition: c.definition });
    }
  });

  it("places every entry in a listed Rack of a holding Rack_Kind, in range, without overlap", () => {
    for (const c of cases) {
      const d: LayoutDefinition = c.definition;
      expect(new Set(d.rows.map(({ position }) => position)).size).toBe(d.rows.length);
      const rackKey = (row: number, rack: number) => `${row}/${rack}`;
      expect(new Set(d.racks.map((r) => rackKey(r.rowPosition, r.position))).size).toBe(
        d.racks.length,
      );
      expect(new Set(d.entries.map(({ providerId }) => providerId)).size).toBe(d.entries.length);
      const used = new Set<string>();
      for (const entry of d.entries) {
        const rack = d.racks.find(
          (r) => r.rowPosition === entry.rowPosition && r.position === entry.rackPosition,
        );
        expect(rack).toBeDefined();
        if (rack === undefined) continue;
        expect(rack.position).toBeLessThanOrEqual(c.effectiveOptions.racksPerRow);
        const rackKind = c.registry.kind(rack.rackKind);
        expect(rackKind?.category).toBe("rack");
        if (rackKind?.category !== "rack") continue;
        expect(rackKind.decl.equipmentKinds).toContain(entry.equipmentKind);
        const last = entry.firstSlot + heightOf(c, entry.equipmentKind) - 1;
        expect(last).toBeLessThanOrEqual(
          slotCountIn(c.effectiveOptions, rack.rackKind) ?? rackKind.slotCount,
        );
        for (let slot = entry.firstSlot; slot <= last; slot += 1) {
          const key = `${rackKey(rack.rowPosition, rack.position)}/${slot}`;
          expect(used.has(key)).toBe(false);
          used.add(key);
        }
      }
    }
  });

  it("covers every Equipment_Kind and Rack_Kind, empty Rows and Racks, options, and comments", () => {
    const entryKinds = new Set(
      cases.flatMap((c) => c.definition.entries.map((e) => e.equipmentKind)),
    );
    const rackKinds = new Set(cases.flatMap((c) => c.definition.racks.map((r) => r.rackKind)));
    for (const kind of [FIXTURE_KINDS.applianceUnit, FIXTURE_KINDS.resourceUnit]) {
      expect(entryKinds).toContain(kind);
    }
    for (const kind of [FIXTURE_KINDS.applianceRack, FIXTURE_KINDS.resourceRack]) {
      expect(rackKinds).toContain(kind);
    }
    expect([...entryKinds].some((kind) => kind.startsWith("Eq_"))).toBe(true);
    expect(
      cases.some((c) =>
        c.definition.rows.some(
          (row) => !c.definition.racks.some((r) => r.rowPosition === row.position),
        ),
      ),
    ).toBe(true);
    expect(
      cases.some((c) =>
        c.definition.racks.some(
          (r) =>
            !c.definition.entries.some(
              (e) => e.rowPosition === r.rowPosition && e.rackPosition === r.position,
            ),
        ),
      ),
    ).toBe(true);
    expect(cases.some((c) => c.definition.options === undefined)).toBe(true);
    expect(cases.some((c) => c.definition.options?.racksPerRow === undefined)).toBe(true);
    expect(cases.some((c) => c.definition.options?.rackKindSlots !== undefined)).toBe(true);
    expect(cases.some((c) => hasComment(c.text))).toBe(true);
    expect(cases.some((c) => c.text.startsWith("\ufeff"))).toBe(true);
  });
});

describe("arbTopologyDefinitionFile", () => {
  const cases = fc.sample(arbTopologyDefinitionFile, { numRuns: 300, seed: 2_402 });

  it("gives files that the Topology_Parser reads as the case's file", () => {
    for (const c of cases) {
      const parsed = parseTopologyDefinitionFile(c.text, c.declarations);
      expect(parsed).toEqual({ ok: true, definition: c.file });
    }
  });

  it("gives unique identifiers and references that the file resolves", () => {
    for (const { file } of cases) {
      const ids = [...file.entities, ...file.components, ...file.links].map(({ id }) => id);
      expect(new Set(ids).size).toBe(ids.length);
      const entityIds = new Set(file.entities.map(({ id }) => id));
      const componentIds = new Set(file.components.map(({ id }) => id));
      for (const component of file.components) expect(entityIds).toContain(component.entityId);
      for (const link of file.links) {
        expect(componentIds).toContain(link.componentIds[0]);
        expect(componentIds).toContain(link.componentIds[1]);
        expect(link.componentIds[0]).not.toBe(link.componentIds[1]);
      }
      const all = new Set(ids);
      for (const membership of file.memberships) {
        expect(all).toContain(membership.memberId);
        expect(entityIds).toContain(membership.groupEntityId);
      }
    }
  });

  it("covers every Topology_Definition entry kind of the fixture and files with no entries", () => {
    const kinds = new Set(
      cases.flatMap(({ file }) => [
        ...file.entities.map((e) => e.kind),
        ...file.components.map((e) => e.kind),
        ...file.links.map((e) => e.kind),
        ...file.memberships.map((e) => e.associationKind),
      ]),
    );
    for (const kind of [
      FIXTURE_KINDS.appliance,
      FIXTURE_KINDS.segment,
      FIXTURE_KINDS.port,
      FIXTURE_KINDS.cable,
      FIXTURE_KINDS.segmentMembership,
    ]) {
      expect(kinds).toContain(kind);
    }
    expect(cases.some(({ file }) => file.entities.length === 0)).toBe(true);
    expect(cases.some(({ file }) => file.links.some((link) => link.fields === undefined))).toBe(
      true,
    );
    expect(cases.some(({ text }) => hasComment(text))).toBe(true);
  });
});
