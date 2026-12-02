// fast-check arbitraries for Extension_Declaration sets (tasks.md, task 3.6).
//
// `arbExtensionDeclarations` builds `DeclarationSetCase` values: the input that the declaration
// validator of task 3.4 takes, which is the enabled Extension_Declarations plus the configured
// Rack_Slot counts (Host_Slots_Per_Rack, VM_Slots_Per_Rack, and `rackKindSlots` for the other
// Rack_Kinds), the configured Extension settings, and the configured simulation counts. A valid
// case carries no `fault`; an invalid case carries exactly one injected, labeled fault together
// with the Extension name(s) and the kind, setting, or count name(s) that a correct fault message
// must name.
//
// The arbitraries do not import the validator (task 3.4) and the property test of task 3.7 maps a
// `DeclarationSetCase` onto whatever input shape that validator takes. The sanity test
// (`test/arb-declarations.test.ts`) checks structural facts that need no validator: valid sets have
// unique kind names, resolvable and mutually agreeing references, and in-range configured values,
// and each invalid case carries its label.
//
// A valid set is valid in every respect the validator checks (Req 9.3 to 9.8, 9.23, 9.26, 9.30,
// 1.28): kind names unique across all declarations, every reference resolves, each Equipment_Kind
// and Rack_Kind agree both ways, every Equipment_Kind height fits at least one holding Rack_Kind
// after configured values apply, declared and configured slot counts in 1..48, settings and
// simulation counts in their declared ranges, and at most one fallback kind. Each invalid case
// injects one fault into an otherwise-valid set.
import type {
  EntityKindDecl,
  EquipmentKindDecl,
  ExtensionDeclaration,
  KindName,
  RackKindDecl,
  RackPosition,
  SettingDecl,
  SimulationCountDecl,
} from "@rackwalk/contract";
import fc from "fast-check";
import { computeExtension } from "../../../src/extensions/compute.js";

// ---------------------------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------------------------

/** The labels of the faults that an invalid declaration set injects, one per invalid case. */
export const FAULT_LABELS = [
  "duplicate-kind-within",
  "duplicate-kind-across",
  "undeclared-reference",
  "equipment-rack-disagree",
  "declared-slot-count-out-of-range",
  "configured-slot-count-out-of-range",
  "too-tall-equipment",
  "bad-rack-position",
  "setting-out-of-range",
  "simulation-count-out-of-range",
  "second-fallback-kind",
] as const;

/** The label of one injected fault. */
export type FaultLabel = (typeof FAULT_LABELS)[number];

/** The one fault that an invalid set injects, with what a correct fault message must name. */
export interface InjectedFault {
  readonly label: FaultLabel;
  /** The Extension name(s) that the message must name; empty where the requirement names none. */
  readonly extensions: string[];
  /** The kind, setting, or count name(s) that the message must name. */
  readonly names: string[];
}

/**
 * One case for the declaration validator: the enabled declarations and the configured values.
 * `fault` is absent for a valid case and present for an invalid case.
 */
export interface DeclarationSetCase {
  /** The enabled Extension_Declarations, the Compute_Extension's optionally among the valid ones. */
  declarations: ExtensionDeclaration[];
  /** Host_Slots_Per_Rack from the Backend_Configuration (the in-effect slots of Host_Rack). */
  hostSlotsPerRack: number;
  /** VM_Slots_Per_Rack from the Backend_Configuration (the in-effect slots of VM_Rack). */
  vmSlotsPerRack: number;
  /** The configured Rack_Slot counts of the other Rack_Kinds, by Rack_Kind name (Req 9.2, 9.7). */
  rackKindSlots: Record<string, number>;
  /** The configured Extension settings, by Extension name then setting name (Req 9.25, 9.26). */
  extensionSettings: Record<string, Record<string, number>>;
  /** The configured simulation counts, by Extension name then count name (Req 1.26, 1.28). */
  simulationCounts: Record<string, Record<string, number>>;
  /** The injected fault, for an invalid case only. */
  fault?: InjectedFault;
}

// ---------------------------------------------------------------------------------------------
// Blueprints: the generated numbers, mapped to declarations with deterministic names
// ---------------------------------------------------------------------------------------------

interface UnitBlueprint {
  /** The declared Rack_Slot count of the unit's Rack_Kind, in 1..48. */
  declaredSlot: number;
  /** A configured Rack_Slot count in 1..48, or none. */
  configuredSlot: number | undefined;
  /** Drives the Equipment height, kept within 1..(in-effect slots). */
  heightRaw: number;
  /** The Rack_Kind position, or none (which the default `last` covers). */
  position: RackPosition | undefined;
}

interface RangeBlueprint {
  /** The low end of the declared range. */
  min: number;
  /** The width of the declared range, so the high end is `min + span`. */
  span: number;
  /** Drives the declared default, kept within the range. */
  defRaw: number;
  /** Drives the configured value, kept within the range. */
  cfgRaw: number;
  /** Whether the Backend_Configuration sets the value. */
  configure: boolean;
}

interface DeclBlueprint {
  units: UnitBlueprint[];
  settings: RangeBlueprint[];
  simCounts: RangeBlueprint[];
}

interface BaseBlueprint {
  decls: DeclBlueprint[];
  /** Picks the one declaration (modulo the count) that declares a fallback kind, or none. */
  fallbackPick: number | undefined;
  includeCompute: boolean;
  hostSlots: number;
  vmSlots: number;
}

type FaultSide = "low" | "high";

const unitBlueprintArb: fc.Arbitrary<UnitBlueprint> = fc.record({
  declaredSlot: fc.integer({ min: 1, max: 48 }),
  configuredSlot: fc.option(fc.integer({ min: 1, max: 48 }), { nil: undefined }),
  heightRaw: fc.nat({ max: 1000 }),
  position: fc.constantFrom("first", "middle", "last", undefined) as fc.Arbitrary<
    RackPosition | undefined
  >,
});

const rangeBlueprintArb: fc.Arbitrary<RangeBlueprint> = fc.record({
  min: fc.integer({ min: 0, max: 40 }),
  span: fc.integer({ min: 0, max: 20 }),
  defRaw: fc.nat({ max: 1000 }),
  cfgRaw: fc.nat({ max: 1000 }),
  configure: fc.boolean(),
});

const declBlueprintArb: fc.Arbitrary<DeclBlueprint> = fc.record({
  units: fc.array(unitBlueprintArb, { minLength: 1, maxLength: 2 }),
  settings: fc.array(rangeBlueprintArb, { minLength: 0, maxLength: 2 }),
  simCounts: fc.array(rangeBlueprintArb, { minLength: 0, maxLength: 2 }),
});

const baseBlueprintArb: fc.Arbitrary<BaseBlueprint> = fc.record({
  decls: fc.array(declBlueprintArb, { minLength: 1, maxLength: 3 }),
  fallbackPick: fc.option(fc.nat({ max: 1000 }), { nil: undefined }),
  includeCompute: fc.boolean(),
  hostSlots: fc.integer({ min: 1, max: 48 }),
  vmSlots: fc.integer({ min: 1, max: 48 }),
});

// ---------------------------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------------------------

const k = (name: string): KindName => name as KindName;

function req<T>(value: T | undefined, message: string): T {
  if (value === undefined) {
    throw new Error(message);
  }
  return value;
}

function cloneDeclaration(decl: ExtensionDeclaration): ExtensionDeclaration {
  return JSON.parse(JSON.stringify(decl)) as ExtensionDeclaration;
}

/** The value within a declared range, chosen from a raw number without bias toward either end. */
function withinRange(range: RangeBlueprint, raw: number): number {
  return range.min + (raw % (range.span + 1));
}

/** Builds a valid set from a blueprint, with the Compute_Extension prepended when asked. */
function buildValidCase(bp: BaseBlueprint, includeCompute: boolean): DeclarationSetCase {
  const declarations: ExtensionDeclaration[] = [];
  const rackKindSlots: Record<string, number> = {};
  const extensionSettings: Record<string, Record<string, number>> = {};
  const simulationCounts: Record<string, Record<string, number>> = {};

  for (const [d, db] of bp.decls.entries()) {
    const extName = `Ext${d}`;
    const entityKinds: EntityKindDecl[] = [];
    const equipmentKinds: EquipmentKindDecl[] = [];
    const rackKinds: RackKindDecl[] = [];

    for (const [u, unit] of db.units.entries()) {
      const entName = `Ent_${d}_${u}`;
      const eqName = `Eq_${d}_${u}`;
      const rkName = `Rk_${d}_${u}`;
      const inEffect = unit.configuredSlot ?? unit.declaredSlot;
      const height = 1 + (unit.heightRaw % inEffect);
      entityKinds.push({ name: k(entName), fields: [], healthSignals: [] });
      equipmentKinds.push({
        name: k(eqName),
        entityKind: k(entName),
        height,
        rackKinds: [k(rkName)],
        appearanceId: "eq",
      });
      rackKinds.push({
        name: k(rkName),
        declaredSlotCount: unit.declaredSlot,
        equipmentKinds: [k(eqName)],
        overviewAppearanceId: "ov",
        ...(unit.position !== undefined ? { position: unit.position } : {}),
      });
      if (unit.configuredSlot !== undefined) {
        rackKindSlots[rkName] = unit.configuredSlot;
      }
    }

    const settings: SettingDecl[] = db.settings.map((range, si) => ({
      name: `set_${d}_${si}`,
      min: range.min,
      max: range.min + range.span,
      default: withinRange(range, range.defRaw),
    }));
    for (const [si, range] of db.settings.entries()) {
      if (range.configure) {
        const bag = extensionSettings[extName] ?? {};
        bag[`set_${d}_${si}`] = withinRange(range, range.cfgRaw);
        extensionSettings[extName] = bag;
      }
    }

    const counts: SimulationCountDecl[] = db.simCounts.map((range, ci) => ({
      name: `count_${d}_${ci}`,
      min: range.min,
      max: range.min + range.span,
      default: withinRange(range, range.defRaw),
    }));
    for (const [ci, range] of db.simCounts.entries()) {
      if (range.configure) {
        const bag = simulationCounts[extName] ?? {};
        bag[`count_${d}_${ci}`] = withinRange(range, range.cfgRaw);
        simulationCounts[extName] = bag;
      }
    }

    declarations.push({
      name: extName,
      enabledByDefault: true,
      entityKinds,
      equipmentKinds,
      rackKinds,
      componentKinds: [],
      linkKinds: [],
      associationKinds: [],
      healthRules: [],
      settings,
      operations: [],
      capabilityFeatures: [],
      topologyEntries: [],
      ...(counts.length > 0 ? { simulation: { counts, faults: [] } } : {}),
    });
  }

  if (bp.fallbackPick !== undefined && declarations.length > 0) {
    const decl = req(declarations[bp.fallbackPick % declarations.length], "fallback declaration");
    const first = decl.entityKinds[0];
    if (first !== undefined) {
      decl.fallbackKind = first.name;
    }
  }

  if (includeCompute) {
    declarations.unshift(cloneDeclaration(computeExtension.declaration));
  }

  return {
    declarations,
    hostSlotsPerRack: bp.hostSlots,
    vmSlotsPerRack: bp.vmSlots,
    rackKindSlots,
    extensionSettings,
    simulationCounts,
  };
}

/** A minimal valid declaration with unique names, appended where a fault needs a second one. */
function buildMinimalDecl(): ExtensionDeclaration {
  return {
    name: "Zz_Extra_Ext",
    enabledByDefault: true,
    entityKinds: [{ name: k("Zz_Extra_Ent"), fields: [], healthSignals: [] }],
    equipmentKinds: [
      {
        name: k("Zz_Extra_Eq"),
        entityKind: k("Zz_Extra_Ent"),
        height: 1,
        rackKinds: [k("Zz_Extra_Rk")],
        appearanceId: "eq",
      },
    ],
    rackKinds: [
      {
        name: k("Zz_Extra_Rk"),
        declaredSlotCount: 10,
        equipmentKinds: [k("Zz_Extra_Eq")],
        overviewAppearanceId: "ov",
      },
    ],
    componentKinds: [],
    linkKinds: [],
    associationKinds: [],
    healthRules: [],
    settings: [],
    operations: [],
    capabilityFeatures: [],
    topologyEntries: [],
  };
}

function ensureTwoDecls(c: DeclarationSetCase): void {
  if (c.declarations.length < 2) {
    c.declarations.push(buildMinimalDecl());
  }
}

/** The in-effect Rack_Slot count of a Rack_Kind of `decl`: the configured count, else the declared. */
function inEffectOf(c: DeclarationSetCase, decl: ExtensionDeclaration, rackName: string): number {
  const configured = c.rackKindSlots[rackName];
  if (configured !== undefined) {
    return configured;
  }
  const rack = decl.rackKinds.find((candidate) => candidate.name === rackName);
  return rack !== undefined ? rack.declaredSlotCount : 1;
}

// ---------------------------------------------------------------------------------------------
// Fault injection: one labeled fault per invalid case
// ---------------------------------------------------------------------------------------------

function applyFault(c: DeclarationSetCase, label: FaultLabel, side: FaultSide): DeclarationSetCase {
  switch (label) {
    case "duplicate-kind-within": {
      // Two kinds of one declaration share a name (Req 9.3).
      const decl = req(c.declarations[0], "no declaration");
      const dup = req(decl.entityKinds[0], "no entity kind").name;
      decl.entityKinds.push({ name: dup, fields: [], healthSignals: [] });
      c.fault = { label, extensions: [decl.name], names: [dup] };
      return c;
    }
    case "duplicate-kind-across": {
      // Two declarations declare a kind under the same name (Req 9.3).
      ensureTwoDecls(c);
      const d0 = req(c.declarations[0], "no declaration");
      const d1 = req(c.declarations[1], "no second declaration");
      const shared = req(d0.entityKinds[0], "no entity kind").name;
      d1.entityKinds.push({ name: shared, fields: [], healthSignals: [] });
      c.fault = { label, extensions: [d0.name, d1.name], names: [shared] };
      return c;
    }
    case "undeclared-reference": {
      // A Component_Kind names an undeclared Equipment_Kind (Req 9.4).
      const decl = req(c.declarations[0], "no declaration");
      const undeclared = "Undeclared_Eq_inj";
      decl.componentKinds.push({
        name: k("Comp_inj"),
        equipmentKinds: [k(undeclared)],
        panelFace: "rear",
        countsTowardEquipment: false,
        fields: [],
        healthSignals: [],
        appearanceId: "cmp",
      });
      c.fault = { label, extensions: [decl.name], names: ["Comp_inj", undeclared] };
      return c;
    }
    case "equipment-rack-disagree": {
      // An Equipment_Kind lists a declared Rack_Kind that does not list it back (Req 9.5).
      const decl = req(c.declarations[0], "no declaration");
      const eq = req(decl.equipmentKinds[0], "no equipment kind");
      const disRack = "Rk_dis_inj";
      decl.rackKinds.push({
        name: k(disRack),
        declaredSlotCount: 48,
        equipmentKinds: [],
        overviewAppearanceId: "ov",
      });
      eq.rackKinds = [...eq.rackKinds, k(disRack)];
      c.fault = { label, extensions: [decl.name], names: [eq.name, disRack] };
      return c;
    }
    case "declared-slot-count-out-of-range": {
      // A declared Rack_Slot count lies outside 1..48; an in-range override keeps the height fit
      // so only Req 9.6 fires.
      const decl = req(c.declarations[0], "no declaration");
      const rack = req(decl.rackKinds[0], "no rack kind");
      c.rackKindSlots[rack.name] = 48;
      rack.declaredSlotCount = side === "low" ? 0 : 60;
      c.fault = { label, extensions: [decl.name], names: [rack.name] };
      return c;
    }
    case "configured-slot-count-out-of-range": {
      // A configured Rack_Slot count lies above 48; the height still fits so only Req 9.7 fires.
      // Req 9.7 names the Rack_Kind and the range, not the Extension.
      const decl = req(c.declarations[0], "no declaration");
      const rack = req(decl.rackKinds[0], "no rack kind");
      c.rackKindSlots[rack.name] = 60;
      c.fault = { label, extensions: [], names: [rack.name] };
      return c;
    }
    case "too-tall-equipment": {
      // An Equipment_Kind height exceeds every holding Rack_Kind's in-effect slot count (Req 9.8).
      const decl = req(c.declarations[0], "no declaration");
      const eq = req(decl.equipmentKinds[0], "no equipment kind");
      const maxInEffect = Math.max(...eq.rackKinds.map((name) => inEffectOf(c, decl, name)));
      eq.height = maxInEffect + 1;
      c.fault = { label, extensions: [decl.name], names: [eq.name] };
      return c;
    }
    case "bad-rack-position": {
      // A Rack_Kind declares a position other than first, middle, or last (Req 9.23).
      const decl = req(c.declarations[0], "no declaration");
      const rack = req(decl.rackKinds[0], "no rack kind");
      rack.position = "sideways" as RackPosition;
      c.fault = { label, extensions: [decl.name], names: [rack.name] };
      return c;
    }
    case "setting-out-of-range": {
      // A configured Extension setting lies outside its declared range (Req 9.26).
      const decl = req(c.declarations[0], "no declaration");
      let setting = decl.settings[0];
      if (setting === undefined) {
        setting = { name: "set_inj", min: 0, max: 10, default: 5 };
        decl.settings.push(setting);
      }
      const value = side === "low" ? setting.min - 1 : setting.max + 1;
      const bag = c.extensionSettings[decl.name] ?? {};
      bag[setting.name] = value;
      c.extensionSettings[decl.name] = bag;
      c.fault = { label, extensions: [decl.name], names: [setting.name] };
      return c;
    }
    case "simulation-count-out-of-range": {
      // A configured simulation count lies outside its declared range (Req 1.28).
      const decl = req(c.declarations[0], "no declaration");
      if (decl.simulation === undefined) {
        decl.simulation = { counts: [], faults: [] };
      }
      let count = decl.simulation.counts[0];
      if (count === undefined) {
        count = { name: "count_inj", min: 0, max: 10, default: 5 };
        decl.simulation.counts.push(count);
      }
      const value = side === "low" ? count.min - 1 : count.max + 1;
      const bag = c.simulationCounts[decl.name] ?? {};
      bag[count.name] = value;
      c.simulationCounts[decl.name] = bag;
      c.fault = { label, extensions: [decl.name], names: [count.name] };
      return c;
    }
    case "second-fallback-kind": {
      // Two declarations each declare a fallback kind (Req 9.30). The invalid base has none.
      ensureTwoDecls(c);
      const d0 = req(c.declarations[0], "no declaration");
      const d1 = req(c.declarations[1], "no second declaration");
      const f0 = req(d0.entityKinds[0], "no entity kind").name;
      const f1 = req(d1.entityKinds[0], "no second entity kind").name;
      d0.fallbackKind = f0;
      d1.fallbackKind = f1;
      c.fault = { label, extensions: [d0.name, d1.name], names: [f0, f1] };
      return c;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------------------------

/** Valid declaration sets, some with the Compute_Extension, that the validator must accept. */
export const arbValidDeclarationSet: fc.Arbitrary<DeclarationSetCase> = baseBlueprintArb.map((bp) =>
  buildValidCase(bp, bp.includeCompute),
);

/** Invalid declaration sets, each an otherwise-valid set with one injected, labeled fault. */
export const arbInvalidDeclarationSet: fc.Arbitrary<DeclarationSetCase> = fc
  .record({
    bp: baseBlueprintArb,
    label: fc.constantFrom(...[...FAULT_LABELS]) as fc.Arbitrary<FaultLabel>,
    side: fc.constantFrom("low", "high") as fc.Arbitrary<FaultSide>,
  })
  .map(({ bp, label, side }) =>
    // The invalid base carries no fallback kind, so the second-fallback fault injects exactly two.
    applyFault(buildValidCase({ ...bp, fallbackPick: undefined }, false), label, side),
  );

/** The longest summary that `arbSummary` generates, well past the 80-character limit. */
export const ARB_SUMMARY_MAX_LENGTH = 200;

/**
 * Health_Rule summaries of 0 to 200 characters (hall-polish Property 32, task 26.3), for the
 * declaration validator and the Backend_Configuration schema. Half the lengths come from the
 * boundaries of the 1-to-80 rule (0, 1, 2, 79, 80, 81, and 200), half uniformly from 0 to 200.
 * The characters are printable ASCII, space included, each one UTF-16 code unit, so a summary's
 * `length` is its length in characters.
 */
export const arbSummary: fc.Arbitrary<string> = fc
  .oneof(
    fc.constantFrom(0, 1, 2, 79, 80, 81, ARB_SUMMARY_MAX_LENGTH),
    fc.integer({ min: 0, max: ARB_SUMMARY_MAX_LENGTH }),
  )
  .chain((length) => fc.string({ unit: "grapheme-ascii", minLength: length, maxLength: length }));

/** Valid and invalid declaration sets, for Property 30 (task 3.7). */
export const arbExtensionDeclarations: fc.Arbitrary<DeclarationSetCase> = fc.oneof(
  arbValidDeclarationSet,
  arbInvalidDeclarationSet,
);
