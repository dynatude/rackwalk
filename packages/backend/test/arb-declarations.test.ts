// Sanity checks of the Extension_Declaration arbitraries (task 3.6). These check structural facts
// that need no validator: valid sets have unique kind names, resolvable and mutually agreeing
// references, and in-range configured values; each invalid case carries its label. Property 30
// itself is task 3.7, not here.
import { COMPUTE_KINDS, type ExtensionDeclaration } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbExtensionDeclarations,
  arbInvalidDeclarationSet,
  arbValidDeclarationSet,
  type DeclarationSetCase,
  FAULT_LABELS,
} from "./support/arb/declarations.js";

const SAMPLE_COUNT = 400;

/** Every kind name of a set, across all declarations and all kind categories. */
function allKindNames(c: DeclarationSetCase): string[] {
  const names: string[] = [];
  for (const decl of c.declarations) {
    for (const entity of decl.entityKinds) names.push(entity.name);
    for (const equipment of decl.equipmentKinds) names.push(equipment.name);
    for (const rack of decl.rackKinds) names.push(rack.name);
    for (const component of decl.componentKinds) names.push(component.name);
    for (const link of decl.linkKinds) names.push(link.name);
    for (const association of decl.associationKinds) names.push(association.name);
  }
  return names;
}

/** The in-effect slot count of a Rack_Kind, with the Compute_Extension's two from the core settings. */
function inEffect(c: DeclarationSetCase, rack: ExtensionDeclaration["rackKinds"][number]): number {
  const configured = c.rackKindSlots[rack.name];
  if (configured !== undefined) return configured;
  if (rack.name === COMPUTE_KINDS.hostRack) return c.hostSlotsPerRack;
  if (rack.name === COMPUTE_KINDS.vmRack) return c.vmSlotsPerRack;
  return rack.declaredSlotCount;
}

describe("arbValidDeclarationSet", () => {
  const cases = fc.sample(arbValidDeclarationSet, SAMPLE_COUNT);

  it("carries no injected fault", () => {
    for (const c of cases) {
      expect(c.fault).toBeUndefined();
    }
  });

  it("gives every kind a name unique across all declarations", () => {
    for (const c of cases) {
      const names = allKindNames(c);
      expect(new Set(names).size).toBe(names.length);
    }
  });

  it("declares at most one fallback kind across the enabled set", () => {
    for (const c of cases) {
      const fallbacks = c.declarations.filter((decl) => decl.fallbackKind !== undefined);
      expect(fallbacks.length).toBeLessThanOrEqual(1);
    }
  });

  it("resolves every Equipment_Kind and Rack_Kind reference, both ways", () => {
    for (const c of cases) {
      const entityNames = new Set(c.declarations.flatMap((d) => d.entityKinds.map((e) => e.name)));
      const equipment = c.declarations.flatMap((d) => d.equipmentKinds);
      const racks = c.declarations.flatMap((d) => d.rackKinds);
      const equipmentNames = new Set(equipment.map((e) => e.name));
      const rackByName = new Map(racks.map((r) => [r.name, r] as const));

      for (const eq of equipment) {
        expect(entityNames.has(eq.entityKind)).toBe(true);
        for (const rackName of eq.rackKinds) {
          const rack = rackByName.get(rackName);
          expect(rack, `rack ${rackName}`).toBeDefined();
          // Agreement one way: the Rack_Kind lists the Equipment_Kind back (Req 9.5).
          expect(rack?.equipmentKinds).toContain(eq.name);
        }
      }
      for (const rack of racks) {
        for (const eqName of rack.equipmentKinds) {
          expect(equipmentNames.has(eqName)).toBe(true);
          const eq = equipment.find((candidate) => candidate.name === eqName);
          expect(eq?.rackKinds).toContain(rack.name);
        }
      }
    }
  });

  it("keeps every Equipment_Kind height within at least one holding Rack_Kind", () => {
    for (const c of cases) {
      const rackByName = new Map(
        c.declarations.flatMap((d) => d.rackKinds).map((r) => [r.name, r] as const),
      );
      for (const eq of c.declarations.flatMap((d) => d.equipmentKinds)) {
        const fits = eq.rackKinds.some((name) => {
          const rack = rackByName.get(name);
          return rack !== undefined && eq.height <= inEffect(c, rack);
        });
        expect(fits, `${eq.name} height ${eq.height}`).toBe(true);
      }
    }
  });

  it("keeps every slot count, setting, and simulation count in range", () => {
    for (const c of cases) {
      expect(c.hostSlotsPerRack).toBeGreaterThanOrEqual(1);
      expect(c.hostSlotsPerRack).toBeLessThanOrEqual(48);
      expect(c.vmSlotsPerRack).toBeGreaterThanOrEqual(1);
      expect(c.vmSlotsPerRack).toBeLessThanOrEqual(48);

      for (const slots of Object.values(c.rackKindSlots)) {
        expect(slots).toBeGreaterThanOrEqual(1);
        expect(slots).toBeLessThanOrEqual(48);
      }
      for (const rack of c.declarations.flatMap((d) => d.rackKinds)) {
        expect(rack.declaredSlotCount).toBeGreaterThanOrEqual(1);
        expect(rack.declaredSlotCount).toBeLessThanOrEqual(48);
      }

      for (const decl of c.declarations) {
        const configuredSettings = c.extensionSettings[decl.name] ?? {};
        for (const setting of decl.settings) {
          const value = configuredSettings[setting.name];
          if (value !== undefined) {
            expect(value).toBeGreaterThanOrEqual(setting.min);
            expect(value).toBeLessThanOrEqual(setting.max);
          }
        }
        const configuredCounts = c.simulationCounts[decl.name] ?? {};
        for (const count of decl.simulation?.counts ?? []) {
          const value = configuredCounts[count.name];
          if (value !== undefined) {
            expect(value).toBeGreaterThanOrEqual(count.min);
            expect(value).toBeLessThanOrEqual(count.max);
          }
        }
      }
    }
  });
});

describe("arbInvalidDeclarationSet", () => {
  const cases = fc.sample(arbInvalidDeclarationSet, SAMPLE_COUNT);

  it("carries a known label and the names a correct message must mention", () => {
    for (const c of cases) {
      expect(c.fault).toBeDefined();
      const fault = c.fault;
      if (fault === undefined) continue;
      expect(FAULT_LABELS).toContain(fault.label);
      expect(fault.names.length).toBeGreaterThan(0);
      for (const name of fault.names) {
        expect(typeof name).toBe("string");
        expect(name.length).toBeGreaterThan(0);
      }
      for (const name of fault.extensions) {
        expect(c.declarations.some((decl) => decl.name === name)).toBe(true);
      }
    }
  });

  it("covers every fault label", () => {
    const seen = new Set(cases.map((c) => c.fault?.label));
    for (const label of FAULT_LABELS) {
      expect(seen, label).toContain(label);
    }
  });
});

describe("arbExtensionDeclarations", () => {
  it("produces both valid and invalid sets", () => {
    const cases = fc.sample(arbExtensionDeclarations, SAMPLE_COUNT);
    expect(cases.some((c) => c.fault === undefined)).toBe(true);
    expect(cases.some((c) => c.fault !== undefined)).toBe(true);
  });
});
