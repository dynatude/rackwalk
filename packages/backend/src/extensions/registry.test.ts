// Unit tests of the Extension_Registry builder with the Compute_Extension and the test-only fixture
// Extension (tasks.md, tasks 3.8 and 3.9): which Extensions are enabled (Req 9.1, 9.33), the
// default Health_Rules of the enabled Extensions (Req 4.13; design choice 9), the numbers of
// Rack_Slots and the Extension settings in effect (Req 3.29, 9.2, 9.25), the setting values bound
// into the default Health_Rules (Req 9.27), the public parts (Req 8.23), and the startup faults that
// the registry finds beside those of the declaration validator.
import {
  COMPUTE_FEATURE_IDS,
  COMPUTE_FEATURES,
  COMPUTE_KIND_NAMES,
  COMPUTE_KINDS,
  type ExtensionDeclaration,
  type ExtensionDeclarationPublic,
  type ExtensionModule,
  type FieldValue,
  type HealthCondition,
  type HealthConditionInput,
  type HealthRuleId,
  type KindName,
  type RackKindDecl,
} from "@rackwalk/contract";
import { GENERIC_EXTENSION_NAME, GENERIC_KINDS } from "@rackwalk/extension-generic";
import { NETWORK_EXTENSION_NAME } from "@rackwalk/extension-network";
import { describe, expect, it } from "vitest";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_FEATURES,
  FIXTURE_HEALTH_RULES,
  FIXTURE_KINDS,
  FIXTURE_OPERATIONS,
  FIXTURE_SETTINGS,
  fixtureDeclaration,
  fixtureExtension,
} from "../../test/support/fixture-extension.js";
import { COMPUTE_EXTENSION_NAME, computeExtension } from "./compute.js";
import {
  type BoundHealthRule,
  buildExtensionRegistry,
  type ExtensionRegistry,
  type ExtensionRegistryFault,
  type ExtensionRegistryResult,
  type HealthRuleItemInput,
  REGISTRY_FAULT_TYPES,
  type RegistryConfig,
  type RegistryFault,
  type RegistryFaultType,
} from "./registry.js";

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const kind = (name: string) => name as KindName;

/** The compiled Compute_Extension and the fixture Extension, which is disabled by default. */
const MODULES: readonly ExtensionModule[] = [computeExtension, fixtureExtension];

const THRESHOLD = FIXTURE_SETTINGS.errorThresholdPercent;

function registryOf(result: ExtensionRegistryResult): ExtensionRegistry {
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  }
  return result.registry;
}

function faultsOf(result: ExtensionRegistryResult): readonly ExtensionRegistryFault[] {
  if (result.ok) {
    throw new Error("expected the registry to report startup faults");
  }
  return result.faults;
}

/** The names of the enabled Extensions, in registry order. */
function enabledNames(result: ExtensionRegistryResult): string[] {
  return registryOf(result).declarations.map(({ name }) => name);
}

/** A Backend_Configuration that enables the fixture Extension, with the given settings. */
function enableFixture(settings?: Readonly<Record<string, number>>): RegistryConfig {
  return {
    extensions: {
      [FIXTURE_EXTENSION_NAME]: { enabled: true, ...(settings !== undefined ? { settings } : {}) },
    },
  };
}

/** The fixture module with a changed copy of its declaration and, where given, other conditions. */
function fixtureWith(
  change: (declaration: ExtensionDeclaration) => void,
  conditions: Readonly<Record<string, HealthCondition>> = fixtureExtension.conditions,
): ExtensionModule {
  const declaration = structuredClone(fixtureDeclaration);
  change(declaration);
  return { ...fixtureExtension, declaration, conditions };
}

/** The fixture's condition functions without the one of that name. */
function conditionsWithout(name: string): Readonly<Record<string, HealthCondition>> {
  return Object.fromEntries(
    Object.entries(fixtureExtension.conditions).filter(([key]) => key !== name),
  );
}

/** The Rack_Kind of that name in a declaration. */
function rackKindIn(declaration: ExtensionDeclaration, name: KindName): RackKindDecl {
  const rack = declaration.rackKinds.find((decl) => decl.name === name);
  if (rack === undefined) {
    throw new Error(`the declaration ${declaration.name} declares no Rack_Kind ${name}`);
  }
  return rack;
}

/** The default Health_Rule of that identifier among the rules of the kind. */
function ruleOf(
  registry: ExtensionRegistry,
  kindName: KindName,
  id: HealthRuleId,
): BoundHealthRule {
  const rule = registry.healthRulesFor(kindName).find((candidate) => candidate.id === id);
  if (rule === undefined) {
    throw new Error(`the registry holds no default Health_Rule ${id} for ${kindName}`);
  }
  return rule;
}

/** An item with the given own Health_Signals and no fields or related inputs. */
function itemWith(own: Readonly<Record<string, FieldValue>>): HealthRuleItemInput {
  return { own, fields: {}, related: [] };
}

/** An Extension_Declaration that declares nothing but the given parts. */
function declarationOf(
  name: string,
  parts: Partial<ExtensionDeclaration> = {},
): ExtensionDeclaration {
  return {
    name,
    enabledByDefault: false,
    entityKinds: [],
    equipmentKinds: [],
    rackKinds: [],
    componentKinds: [],
    linkKinds: [],
    associationKinds: [],
    healthRules: [],
    settings: [],
    operations: [],
    capabilityFeatures: [],
    topologyEntries: [],
    ...parts,
  };
}

/** A module of code-free declaration data. */
function moduleOf(declaration: ExtensionDeclaration): ExtensionModule {
  return { declaration, conditions: {}, providerSupports: {} };
}

const STANDALONE_EXTENSION_NAME = "Standalone";
const STANDALONE_KINDS = {
  box: kind("Standalone_Box"),
  boxUnit: kind("Standalone_Box_Unit"),
  rack: kind("Standalone_Rack"),
};

/**
 * An Extension that names no kind of another Extension and is enabled by default, so it runs with
 * the Compute_Extension disabled.
 */
const standaloneExtension = moduleOf(
  declarationOf(STANDALONE_EXTENSION_NAME, {
    enabledByDefault: true,
    entityKinds: [
      {
        name: STANDALONE_KINDS.box,
        fields: [],
        healthSignals: [{ name: "status", valueType: "string" }],
      },
    ],
    equipmentKinds: [
      {
        name: STANDALONE_KINDS.boxUnit,
        entityKind: STANDALONE_KINDS.box,
        height: 1,
        rackKinds: [STANDALONE_KINDS.rack],
        appearanceId: "standalone-box",
      },
    ],
    rackKinds: [
      {
        name: STANDALONE_KINDS.rack,
        declaredSlotCount: 10,
        equipmentKinds: [STANDALONE_KINDS.boxUnit],
        overviewAppearanceId: "standalone-rack",
      },
    ],
  }),
);

const TWIN_EXTENSION_NAME = "Twin";
const TWIN_UNIT = kind("Twin_Appliance_Unit");
const TWIN_RACK = kind("Twin_Rack");

/** An Extension whose Equipment_Kind represents the fixture's Fixture_Appliance a second time. */
const twinExtension = moduleOf(
  declarationOf(TWIN_EXTENSION_NAME, {
    enabledByDefault: true,
    equipmentKinds: [
      {
        name: TWIN_UNIT,
        entityKind: FIXTURE_KINDS.appliance,
        height: 1,
        rackKinds: [TWIN_RACK],
        appearanceId: "twin-appliance",
      },
    ],
    rackKinds: [
      {
        name: TWIN_RACK,
        declaredSlotCount: 10,
        equipmentKinds: [TWIN_UNIT],
        overviewAppearanceId: "twin-rack",
      },
    ],
  }),
);

/** What a walk through a value finds. */
interface WalkFindings {
  /** The paths that hold a function. */
  readonly functions: string[];
  /** The paths of objects and arrays that are not frozen. */
  readonly unfrozen: string[];
  /** Every own property key, at any depth. */
  readonly keys: Set<string>;
}

/** Walks every own property of `value` at any depth, symbols and non-enumerable ones included. */
function walk(value: unknown, path = "$", found?: WalkFindings): WalkFindings {
  const findings = found ?? { functions: [], unfrozen: [], keys: new Set<string>() };
  if (typeof value === "function") {
    findings.functions.push(path);
    return findings;
  }
  if (typeof value !== "object" || value === null) {
    return findings;
  }
  if (!Object.isFrozen(value)) {
    findings.unfrozen.push(path);
  }
  for (const key of Reflect.ownKeys(value)) {
    const name = String(key);
    findings.keys.add(name);
    walk((value as Record<PropertyKey, unknown>)[key], `${path}.${name}`, findings);
  }
  return findings;
}

/**
 * The keys of the Extension_Declaration and the module that Requirement 8, criterion 23 does not
 * list. `rackKinds`, `equipmentKinds`, and `componentKinds` are left out of this list, because
 * they are also top-level keys of the public parts.
 */
const NON_PUBLIC_KEYS = [
  "enabledByDefault",
  "healthRules",
  "settings",
  "capabilityFeatures",
  "topologyEntries",
  "fallbackKind",
  "simulation",
  "valueType",
  "healthSignals",
  "healthInputs",
  "noDataOptOut",
  "entityKind",
  "rowPlacement",
  "declaredSlotCount",
  "position",
  "holderKinds",
  "otherEndKinds",
  "atMostOneOtherEnd",
  "memberKinds",
  "conflictsWith",
  "conditions",
  "providerSupports",
  "declaration",
  "module",
];

/**
 * The public parts of the fixture Extension, written out from Requirement 8, criterion 23 and the
 * fixture's declaration: kind names, fields with labels and marks, Panel_Faces and whether each
 * Component_Kind counts toward its Equipment, heights, appearance identifiers, routes, the group
 * entity kind of the membership Association_Kind, the View_Layer, the Operations with their
 * targets, validity tables, confirmation parts, pending values, and features, and the features of
 * each entity kind, Component_Kind, Link_Kind, and Association_Kind.
 */
const FIXTURE_PUBLIC_PARTS: ExtensionDeclarationPublic = {
  name: FIXTURE_EXTENSION_NAME,
  entityKinds: [
    {
      name: FIXTURE_KINDS.appliance,
      fields: [
        { name: "model", label: "Model", forDisplay: true },
        { name: "serial", label: "Serial number", searchField: true },
        {
          name: "managementAddress",
          label: "Management address",
          forDisplay: true,
          searchField: true,
        },
      ],
      features: [FIXTURE_FEATURES.appliances],
    },
    {
      name: FIXTURE_KINDS.resource,
      fields: [
        { name: "resourceType", label: "Resource type", forDisplay: true, searchField: true },
      ],
      features: [FIXTURE_FEATURES.resources],
    },
    {
      name: FIXTURE_KINDS.segment,
      fields: [{ name: "segmentNumber", label: "Segment number", searchField: true }],
      features: [FIXTURE_FEATURES.segments],
    },
  ],
  equipmentKinds: [
    { name: FIXTURE_KINDS.applianceUnit, height: 2, appearanceId: "fixture-appliance" },
    { name: FIXTURE_KINDS.resourceUnit, height: 1, appearanceId: "fixture-resource" },
  ],
  rackKinds: [
    { name: FIXTURE_KINDS.applianceRack, overviewAppearanceId: "fixture-appliance-rack" },
    { name: FIXTURE_KINDS.resourceRack, overviewAppearanceId: "fixture-resource-rack" },
  ],
  componentKinds: [
    {
      name: FIXTURE_KINDS.port,
      panelFace: "rear",
      countsTowardEquipment: true,
      appearanceId: "fixture-port",
      fields: [
        { name: "mac", label: "MAC address", searchField: true },
        { name: "portState", label: "Port state", forDisplay: true },
      ],
      features: [FIXTURE_FEATURES.appliances],
    },
    {
      name: FIXTURE_KINDS.interface,
      panelFace: "front",
      countsTowardEquipment: false,
      appearanceId: "fixture-interface",
      fields: [
        { name: "address", label: "Address", forDisplay: true, searchField: true },
        { name: "connection", label: "Connection", forDisplay: true },
      ],
      features: [FIXTURE_FEATURES.interfaces],
    },
  ],
  linkKinds: [
    {
      name: FIXTURE_KINDS.cable,
      route: "overhead-trays",
      appearanceId: "fixture-cable",
      fields: [{ name: "lengthMeters", label: "Length (m)", forDisplay: true }],
      features: [FIXTURE_FEATURES.appliances],
    },
  ],
  associationKinds: [
    {
      name: FIXTURE_KINDS.segmentMembership,
      membershipGroupEntityKind: FIXTURE_KINDS.segment,
      // network-topology design choice 20: the listed Component_Kinds and Link_Kinds as they are.
      memberRecordKinds: [FIXTURE_KINDS.port, FIXTURE_KINDS.interface, FIXTURE_KINDS.cable],
      features: [FIXTURE_FEATURES.segments],
    },
    { name: FIXTURE_KINDS.dependency, features: [FIXTURE_FEATURES.dependencies] },
  ],
  viewLayer: "Fixture",
  operations: [
    {
      name: FIXTURE_OPERATIONS.isolate,
      targetKind: FIXTURE_KINDS.interface,
      validity: {
        stateField: "connection",
        validFrom: ["connected"],
        expectedResult: "isolated",
        entityState: { field: "powerState", validFrom: ["Running", "Stopped", "Suspended"] },
      },
      pendingValue: "pending",
      feature: FIXTURE_FEATURES.isolate,
      disruptive: true,
      requiresTypedName: false,
      impactStatement: "Interface {target.address} passes no new traffic on {groupEntities}.",
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// Smoke tests (task 3.8)
// ---------------------------------------------------------------------------------------------

describe("buildExtensionRegistry", () => {
  it("enables the Compute_Extension of the compiled modules when the configuration is empty", () => {
    const registry = registryOf(buildExtensionRegistry({}));

    expect(registry.declarations.map(({ name }) => name)).toEqual([
      COMPUTE_EXTENSION_NAME,
      GENERIC_EXTENSION_NAME,
      NETWORK_EXTENSION_NAME,
    ]);
    expect(registry.kind(COMPUTE_KINDS.host)).toMatchObject({
      category: "entity",
      extension: COMPUTE_EXTENSION_NAME,
      equipmentKind: COMPUTE_KINDS.hostServer,
      features: [COMPUTE_FEATURES.hosts],
    });
    expect(registry.rackKindSlots(COMPUTE_KINDS.hostRack)).toBe(20);
    expect(registry.rackKindSlots(COMPUTE_KINDS.vmRack)).toBe(30);
    expect(registry.feature(COMPUTE_FEATURES.hosts)?.kinds).toEqual([
      COMPUTE_KINDS.host,
      COMPUTE_KINDS.hostingAssociation,
    ]);
    expect(registry.fallbackKind()).toBe(GENERIC_KINDS.resource);
    expect(registry.healthRulesFor(COMPUTE_KINDS.vm).map(({ id }) => id)).toEqual(
      computeExtension.declaration.healthRules.map(({ id }) => id),
    );
    const parts = registry.publicParts();
    expect(parts.map(({ name }) => name)).toEqual([
      COMPUTE_EXTENSION_NAME,
      GENERIC_EXTENSION_NAME,
      NETWORK_EXTENSION_NAME,
    ]);
    expect(JSON.parse(JSON.stringify(parts))).toEqual(parts);
  });

  it("enables the fixture Extension only where the configuration enables it, with its settings bound", () => {
    const withoutFixture = registryOf(buildExtensionRegistry({}, MODULES));
    expect(withoutFixture.kind(FIXTURE_KINDS.port)).toBeUndefined();

    const registry = registryOf(buildExtensionRegistry(enableFixture({ [THRESHOLD]: 5 }), MODULES));
    expect(registry.declarations.map(({ name }) => name)).toEqual([
      COMPUTE_EXTENSION_NAME,
      FIXTURE_EXTENSION_NAME,
    ]);
    expect(registry.fallbackKind()).toBe(FIXTURE_KINDS.resource);
    const portErrors = registry
      .healthRulesFor(FIXTURE_KINDS.port)
      .find(({ id }) => id === FIXTURE_HEALTH_RULES.portErrors);
    expect(portErrors?.settings).toEqual({ [THRESHOLD]: 5 });
    expect(portErrors?.matches({ own: { errorRate: 6 }, fields: {}, related: [] })).toBe(true);
    expect(portErrors?.matches({ own: { errorRate: 4 }, fields: {}, related: [] })).toBe(false);
  });

  it("reports an enabled Extension that no compiled module provides and ignores a disabled one", () => {
    const result = buildExtensionRegistry({
      extensions: { Missing: { enabled: true, settings: {} }, Absent: { enabled: false } },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.faults).toEqual([
        expect.objectContaining({ type: "unknown-extension", extensions: ["Missing"] }),
      ]);
      expect(result.faults[0]?.message).toContain('"Missing"');
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Enabling and disabling Extensions (Req 9.1, 9.33)
// ---------------------------------------------------------------------------------------------

describe("Extension_Registry: enabled Extensions", () => {
  it("loads the declaration and module of every Extension that the configuration enables (Req 9.1)", () => {
    const registry = registryOf(buildExtensionRegistry(enableFixture(), MODULES));

    expect(registry.declarations).toHaveLength(2);
    const [compute, fixture] = registry.declarations;
    expect(compute?.declaration).toBe(computeExtension.declaration);
    expect(compute?.module).toBe(computeExtension);
    expect(fixture?.declaration).toBe(fixtureDeclaration);
    expect(fixture?.module).toBe(fixtureExtension);
    for (const name of Object.values(FIXTURE_KINDS)) {
      expect(registry.kind(name)?.extension).toBe(FIXTURE_EXTENSION_NAME);
    }
    for (const name of COMPUTE_KIND_NAMES) {
      expect(registry.kind(name)?.extension).toBe(COMPUTE_EXTENSION_NAME);
    }
  });

  it("enables an Extension that the configuration does not mention exactly when its declaration states enabledByDefault (Req 9.33)", () => {
    const modules = [computeExtension, fixtureExtension, standaloneExtension];

    // Compute and Standalone state enabledByDefault, the fixture does not.
    expect(enabledNames(buildExtensionRegistry({}, modules))).toEqual([
      COMPUTE_EXTENSION_NAME,
      STANDALONE_EXTENSION_NAME,
    ]);
    // A section that leaves `enabled` unset leaves the declaration's default in effect.
    expect(
      enabledNames(
        buildExtensionRegistry(
          {
            extensions: {
              [COMPUTE_EXTENSION_NAME]: { settings: {} },
              [FIXTURE_EXTENSION_NAME]: { settings: { [THRESHOLD]: 5 } },
              [STANDALONE_EXTENSION_NAME]: {},
            },
          },
          modules,
        ),
      ),
    ).toEqual([COMPUTE_EXTENSION_NAME, STANDALONE_EXTENSION_NAME]);
  });

  it("lets the configuration's `enabled` override enabledByDefault either way (Req 9.1, 9.33)", () => {
    const modules = [computeExtension, fixtureExtension, standaloneExtension];

    expect(
      enabledNames(
        buildExtensionRegistry(
          {
            extensions: {
              [FIXTURE_EXTENSION_NAME]: { enabled: true },
              [STANDALONE_EXTENSION_NAME]: { enabled: false },
            },
          },
          modules,
        ),
      ),
    ).toEqual([COMPUTE_EXTENSION_NAME, FIXTURE_EXTENSION_NAME]);
    expect(
      enabledNames(
        buildExtensionRegistry(
          { extensions: { [COMPUTE_EXTENSION_NAME]: { enabled: false } } },
          modules,
        ),
      ),
    ).toEqual([STANDALONE_EXTENSION_NAME]);
  });

  it("takes no kind, feature, default Health_Rule, Rack_Slot count, public part, or fallback kind from a disabled Extension", () => {
    const configs: RegistryConfig[] = [
      {},
      { extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: false } } },
    ];
    for (const config of configs) {
      const registry = registryOf(buildExtensionRegistry(config, MODULES));

      expect(registry.declarations.map(({ name }) => name)).toEqual([COMPUTE_EXTENSION_NAME]);
      for (const name of Object.values(FIXTURE_KINDS)) {
        expect(registry.kind(name)).toBeUndefined();
        expect(registry.healthRulesFor(name)).toEqual([]);
        expect(registry.rackKindSlots(name)).toBeUndefined();
      }
      for (const id of Object.values(FIXTURE_FEATURES)) {
        expect(registry.feature(id)).toBeUndefined();
      }
      for (const feature of registry.features) {
        expect(feature.extensions).toEqual([COMPUTE_EXTENSION_NAME]);
      }
      expect(registry.fallbackKind()).toBeUndefined();
      expect(registry.publicParts().map(({ name }) => name)).toEqual([COMPUTE_EXTENSION_NAME]);
    }
  });

  it("ignores the settings and the code of a disabled Extension", () => {
    // An out-of-range setting and a default Health_Rule without its condition function stop
    // startup only while the Extension is enabled.
    const broken = fixtureWith(() => {}, conditionsWithout("portUp"));
    const result = buildExtensionRegistry(
      {
        extensions: {
          [FIXTURE_EXTENSION_NAME]: { enabled: false, settings: { [THRESHOLD]: 500 } },
        },
      },
      [computeExtension, broken],
    );

    expect(enabledNames(result)).toEqual([COMPUTE_EXTENSION_NAME]);
  });

  it("holds no kind of the Compute_Extension while the Compute_Extension is disabled", () => {
    const config: RegistryConfig = { extensions: { [COMPUTE_EXTENSION_NAME]: { enabled: false } } };
    const registry = registryOf(
      buildExtensionRegistry(config, [computeExtension, fixtureExtension, standaloneExtension]),
    );

    expect(registry.declarations.map(({ name }) => name)).toEqual([STANDALONE_EXTENSION_NAME]);
    for (const name of COMPUTE_KIND_NAMES) {
      expect(registry.kind(name)).toBeUndefined();
      expect(registry.healthRulesFor(name)).toEqual([]);
      expect(registry.rackKindSlots(name)).toBeUndefined();
    }
    for (const id of COMPUTE_FEATURE_IDS) {
      expect(registry.feature(id)).toBeUndefined();
    }
    expect(registry.features).toEqual([]);
    expect(registry.publicParts().map(({ name }) => name)).toEqual([STANDALONE_EXTENSION_NAME]);
    // The other enabled Extension keeps its kinds.
    expect(registry.kind(STANDALONE_KINDS.box)).toMatchObject({
      category: "entity",
      equipmentKind: STANDALONE_KINDS.boxUnit,
    });
    expect(registry.rackKindSlots(STANDALONE_KINDS.rack)).toBe(10);

    // With no Extension enabled, the registry holds nothing.
    const empty = registryOf(
      buildExtensionRegistry({
        extensions: {
          [COMPUTE_EXTENSION_NAME]: { enabled: false },
          [GENERIC_EXTENSION_NAME]: { enabled: false },
          [NETWORK_EXTENSION_NAME]: { enabled: false },
        },
      }),
    );
    expect(empty.declarations).toEqual([]);
    expect(empty.features).toEqual([]);
    expect(empty.publicParts()).toEqual([]);
    expect(empty.fallbackKind()).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------
// Default Health_Rules (Req 4.13; design choice 9)
// ---------------------------------------------------------------------------------------------

describe("Extension_Registry: default Health_Rules", () => {
  const ids = (registry: ExtensionRegistry, kindName: KindName) =>
    registry.healthRulesFor(kindName).map(({ id }) => id);

  it("adds the default Health_Rules of an enabled Extension to the defaults, in declaration order (Req 4.13)", () => {
    const registry = registryOf(buildExtensionRegistry(enableFixture(), MODULES));
    const rules = FIXTURE_HEALTH_RULES;

    expect(ids(registry, FIXTURE_KINDS.port)).toEqual([
      rules.portDown,
      rules.portErrors,
      rules.relatedPortDown,
      rules.portUp,
    ]);
    expect(ids(registry, FIXTURE_KINDS.cable)).toEqual([
      rules.cableEndDown,
      rules.cableLossCritical,
      rules.cableLossDegraded,
      rules.cableOk,
    ]);
    for (const name of [FIXTURE_KINDS.appliance, FIXTURE_KINDS.segment]) {
      expect(ids(registry, name)).toEqual([
        rules.statusFault,
        rules.relatedPortDown,
        rules.statusWarning,
        rules.statusOk,
      ]);
    }
    for (const name of [FIXTURE_KINDS.resource, FIXTURE_KINDS.interface]) {
      expect(ids(registry, name)).toEqual([rules.statusFault, rules.statusWarning, rules.statusOk]);
    }
    // Equipment_Kinds, Rack_Kinds, and Association_Kinds have no Health_Rules of their own.
    for (const name of [
      FIXTURE_KINDS.applianceUnit,
      FIXTURE_KINDS.applianceRack,
      FIXTURE_KINDS.segmentMembership,
    ]) {
      expect(ids(registry, name)).toEqual([]);
    }

    // The Compute_Extension's defaults stay as they are beside them.
    const computeRules = computeExtension.declaration.healthRules;
    expect(ids(registry, COMPUTE_KINDS.vm)).toEqual(computeRules.map(({ id }) => id));
    expect(ids(registry, COMPUTE_KINDS.host)).toEqual(
      computeRules.filter(({ kinds }) => kinds.includes(COMPUTE_KINDS.host)).map(({ id }) => id),
    );

    // Each bound rule keeps its Extension and result, and matches through its condition.
    expect(
      registry.declarations[1]?.healthRules.map(({ id, extension, result }) => ({
        id,
        extension,
        result,
      })),
    ).toEqual(
      fixtureDeclaration.healthRules.map(({ id, result }) => ({
        id,
        extension: FIXTURE_EXTENSION_NAME,
        result,
      })),
    );
    const portDown = ruleOf(registry, FIXTURE_KINDS.port, rules.portDown);
    expect(portDown.matches(itemWith({ linkState: "down" }))).toBe(true);
    expect(portDown.matches(itemWith({ linkState: "up" }))).toBe(false);
  });

  it("applies a default Health_Rule to the kinds of its own declaration only (design choice 9)", () => {
    const widened = fixtureWith((declaration) => {
      for (const rule of declaration.healthRules) {
        if (rule.id === FIXTURE_HEALTH_RULES.statusFault) {
          rule.kinds.push(COMPUTE_KINDS.vm);
        }
      }
    });
    const registry = registryOf(
      buildExtensionRegistry(enableFixture(), [computeExtension, widened]),
    );

    expect(ids(registry, COMPUTE_KINDS.vm)).toEqual(
      computeExtension.declaration.healthRules.map(({ id }) => id),
    );
    expect(
      ruleOf(registry, FIXTURE_KINDS.appliance, FIXTURE_HEALTH_RULES.statusFault).kinds,
    ).not.toContain(COMPUTE_KINDS.vm);
  });
});

// ---------------------------------------------------------------------------------------------
// Numbers of Rack_Slots and Extension settings in effect (Req 3.29, 9.2, 9.25)
// ---------------------------------------------------------------------------------------------

describe("Extension_Registry: configured values", () => {
  it("takes the configured number of Rack_Slots of an Extension Rack_Kind, else the declared one (Req 9.2, 3.29)", () => {
    // A declared number that no default shares, so the declared number is what applies.
    const declared17 = fixtureWith((declaration) => {
      rackKindIn(declaration, FIXTURE_KINDS.resourceRack).declaredSlotCount = 17;
    });
    const modules = [computeExtension, declared17];

    const configured = registryOf(
      buildExtensionRegistry(
        { ...enableFixture(), rackKindSlots: { [FIXTURE_KINDS.applianceRack]: 12 } },
        modules,
      ),
    );
    expect(configured.rackKindSlots(FIXTURE_KINDS.applianceRack)).toBe(12);
    expect(configured.rackKindSlots(FIXTURE_KINDS.resourceRack)).toBe(17);
    expect(configured.kind(FIXTURE_KINDS.applianceRack)).toMatchObject({
      category: "rack",
      slotCount: 12,
    });
    expect(configured.kind(FIXTURE_KINDS.resourceRack)).toMatchObject({
      category: "rack",
      slotCount: 17,
    });

    // The ends of the allowed range win too; 2 is the height of Fixture_Appliance_Unit.
    const ends = registryOf(
      buildExtensionRegistry(
        {
          ...enableFixture(),
          rackKindSlots: { [FIXTURE_KINDS.applianceRack]: 2, [FIXTURE_KINDS.resourceRack]: 48 },
        },
        modules,
      ),
    );
    expect(ends.rackKindSlots(FIXTURE_KINDS.applianceRack)).toBe(2);
    expect(ends.rackKindSlots(FIXTURE_KINDS.resourceRack)).toBe(48);

    // A name that is no Rack_Kind of an enabled declaration has no number of Rack_Slots.
    expect(ends.rackKindSlots(FIXTURE_KINDS.applianceUnit)).toBeUndefined();
    expect(ends.rackKindSlots(kind("Nowhere_Rack"))).toBeUndefined();
  });

  it("gives Host_Rack and VM_Rack the configured Host_Slots_Per_Rack and VM_Slots_Per_Rack", () => {
    const registry = registryOf(
      buildExtensionRegistry({ hostSlotsPerRack: 8, vmSlotsPerRack: 48 }),
    );

    expect(registry.rackKindSlots(COMPUTE_KINDS.hostRack)).toBe(8);
    expect(registry.rackKindSlots(COMPUTE_KINDS.vmRack)).toBe(48);
    expect(registry.kind(COMPUTE_KINDS.hostRack)).toMatchObject({ category: "rack", slotCount: 8 });
    expect(registry.kind(COMPUTE_KINDS.vmRack)).toMatchObject({ category: "rack", slotCount: 48 });
  });

  it("takes the configured value of each Extension setting, else the declared default (Req 9.25)", () => {
    const settingsWith = (settings?: Readonly<Record<string, number>>) =>
      registryOf(buildExtensionRegistry(enableFixture(settings), MODULES)).declarations.find(
        ({ name }) => name === FIXTURE_EXTENSION_NAME,
      )?.settings;

    expect(settingsWith()).toEqual({ [THRESHOLD]: 1 });
    expect(settingsWith({})).toEqual({ [THRESHOLD]: 1 });
    expect(settingsWith({ [THRESHOLD]: 5 })).toEqual({ [THRESHOLD]: 5 });
    // 0 is a value, not a missing one.
    expect(settingsWith({ [THRESHOLD]: 0 })).toEqual({ [THRESHOLD]: 0 });
    expect(settingsWith({ [THRESHOLD]: 100 })).toEqual({ [THRESHOLD]: 100 });
  });

  it("passes the configured settings and numbers of Rack_Slots to the declaration validator (Req 9.7, 9.26)", () => {
    const faults = faultsOf(
      buildExtensionRegistry(
        {
          ...enableFixture({ [THRESHOLD]: 101 }),
          rackKindSlots: { [FIXTURE_KINDS.resourceRack]: 49 },
        },
        MODULES,
      ),
    );

    expect(faults).toEqual([
      expect.objectContaining({
        type: "configured-slot-count",
        extensions: [FIXTURE_EXTENSION_NAME],
        kinds: [FIXTURE_KINDS.resourceRack],
      }),
      expect.objectContaining({
        type: "setting-out-of-range",
        extensions: [FIXTURE_EXTENSION_NAME],
        setting: THRESHOLD,
      }),
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// Setting values bound into the default Health_Rules (Req 9.27)
// ---------------------------------------------------------------------------------------------

describe("Extension_Registry: bound setting values", () => {
  it.each([
    { title: "the configured value", settings: { [THRESHOLD]: 5 }, threshold: 5 },
    { title: "the declared default where none is set", settings: undefined, threshold: 1 },
    { title: "a configured 0", settings: { [THRESHOLD]: 0 }, threshold: 0 },
  ])(
    "evaluates the Health_Rule that names the setting with $title (Req 9.27)",
    ({ settings, threshold }) => {
      const registry = registryOf(buildExtensionRegistry(enableFixture(settings), MODULES));
      const rule = ruleOf(registry, FIXTURE_KINDS.port, FIXTURE_HEALTH_RULES.portErrors);

      expect(rule.settings).toEqual({ [THRESHOLD]: threshold });
      expect(rule.matches(itemWith({ errorRate: threshold + 0.5 }))).toBe(true);
      expect(rule.matches(itemWith({ errorRate: threshold }))).toBe(false);
    },
  );

  it("passes the condition the item and the bound setting values, and no values to a rule that names no setting", () => {
    const received: HealthConditionInput[] = [];
    const recording = fixtureWith(() => {}, {
      ...fixtureExtension.conditions,
      portErrorsAboveThreshold: (input) => {
        received.push(input);
        return true;
      },
    });
    const registry = registryOf(
      buildExtensionRegistry(enableFixture({ [THRESHOLD]: 7 }), [computeExtension, recording]),
    );
    const item: HealthRuleItemInput = {
      own: { errorRate: 3, linkState: "up" },
      fields: { mac: "02:00:00:00:00:01" },
      related: [],
    };

    expect(
      ruleOf(registry, FIXTURE_KINDS.port, FIXTURE_HEALTH_RULES.portErrors).matches(item),
    ).toBe(true);
    expect(received).toEqual([{ ...item, settings: { [THRESHOLD]: 7 } }]);
    expect(ruleOf(registry, FIXTURE_KINDS.port, FIXTURE_HEALTH_RULES.portDown).settings).toEqual(
      {},
    );
  });
});

// ---------------------------------------------------------------------------------------------
// The public parts (Req 8.23)
// ---------------------------------------------------------------------------------------------

describe("Extension_Registry: public parts", () => {
  const registry = registryOf(buildExtensionRegistry(enableFixture(), MODULES));
  const parts = registry.publicParts();

  it("holds exactly the parts of Requirement 8, criterion 23 for each enabled Extension (Req 8.23)", () => {
    expect(parts.map(({ name }) => name)).toEqual([COMPUTE_EXTENSION_NAME, FIXTURE_EXTENSION_NAME]);
    expect(parts[1]).toStrictEqual(FIXTURE_PUBLIC_PARTS);

    const compute = parts[0];
    expect(compute).toMatchObject({
      name: COMPUTE_EXTENSION_NAME,
      entityKinds: [
        { name: COMPUTE_KINDS.host, features: [COMPUTE_FEATURES.hosts] },
        { name: COMPUTE_KINDS.vm, features: [COMPUTE_FEATURES.virtualMachines] },
      ],
      equipmentKinds: [
        { name: COMPUTE_KINDS.hostServer, height: 1 },
        { name: COMPUTE_KINDS.vmServer, height: 1 },
      ],
      rackKinds: [{ name: COMPUTE_KINDS.hostRack }, { name: COMPUTE_KINDS.vmRack }],
      componentKinds: [],
      linkKinds: [],
      associationKinds: [
        { name: COMPUTE_KINDS.hostingAssociation, features: [COMPUTE_FEATURES.hosts] },
      ],
      operations: [
        { name: "Power_On", targetKind: COMPUTE_KINDS.vm, disruptive: false },
        { name: "Power_Off", targetKind: COMPUTE_KINDS.vm, disruptive: true },
        { name: "Force_Power_Off", targetKind: COMPUTE_KINDS.vm, disruptive: true },
        { name: "Reboot", targetKind: COMPUTE_KINDS.vm, disruptive: true },
        { name: "Suspend", targetKind: COMPUTE_KINDS.vm, disruptive: true },
        { name: "Resume", targetKind: COMPUTE_KINDS.vm, disruptive: false },
        { name: "Enter_Maintenance", targetKind: COMPUTE_KINDS.host, disruptive: true },
        { name: "Exit_Maintenance", targetKind: COMPUTE_KINDS.host, disruptive: false },
      ],
    });
    expect(compute).not.toHaveProperty("viewLayer");
    expect(compute?.associationKinds[0]).not.toHaveProperty("membershipGroupEntityKind");
  });

  it("holds no function, no part that criterion 23 leaves out, and nothing unfrozen at any depth", () => {
    const findings = walk(parts);

    expect(findings.functions).toEqual([]);
    expect(findings.unfrozen).toEqual([]);
    expect(NON_PUBLIC_KEYS.filter((key) => findings.keys.has(key))).toEqual([]);
  });

  it("survives a JSON round trip unchanged", () => {
    expect(JSON.parse(JSON.stringify(parts))).toStrictEqual(parts);
  });

  it("leaves out the pending value of an Operation that declares none (vm-operations Req 5.15)", () => {
    // Only the Compute_Extension's Host Operations declare none (vm-operations design choice 2);
    // the validator rejects an Operation of any other Extension without one.
    const compute = registryOf(
      buildExtensionRegistry(enableFixture(), [computeExtension, fixtureExtension]),
    ).publicParts()[0];
    const hostOperations = (compute?.operations ?? []).filter(
      ({ targetKind }) => targetKind === COMPUTE_KINDS.host,
    );

    expect(hostOperations.length).toBeGreaterThan(0);
    for (const operation of hostOperations) {
      expect(operation).not.toHaveProperty("pendingValue");
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Startup faults of the registry
// ---------------------------------------------------------------------------------------------

interface FaultCase {
  readonly title: string;
  readonly type: RegistryFaultType;
  readonly config: RegistryConfig;
  readonly modules: readonly ExtensionModule[];
  /** The `extensions` of the one fault expected; the message names each of them. */
  readonly extensions: readonly string[];
  /** Further fields of the fault. */
  readonly fields?: Partial<RegistryFault>;
  /** Further text that the message holds. */
  readonly mentions: readonly string[];
}

const UNKNOWN_EXTENSION = "Netwrk";

const FAULT_CASES: readonly FaultCase[] = [
  {
    title: "a repeated module",
    type: "duplicate-module",
    config: enableFixture(),
    modules: [computeExtension, fixtureExtension, fixtureExtension, fixtureExtension],
    extensions: [FIXTURE_EXTENSION_NAME],
    mentions: [],
  },
  {
    title: "an enabled unknown Extension",
    type: "unknown-extension",
    config: { extensions: { [UNKNOWN_EXTENSION]: { enabled: true } } },
    modules: MODULES,
    extensions: [UNKNOWN_EXTENSION],
    mentions: [`"${UNKNOWN_EXTENSION}"`, `${COMPUTE_EXTENSION_NAME} and ${FIXTURE_EXTENSION_NAME}`],
  },
  {
    title: "an unknown Extension left enabled",
    type: "unknown-extension",
    config: { extensions: { [UNKNOWN_EXTENSION]: { settings: { portErrorThreshold: 1 } } } },
    modules: MODULES,
    extensions: [UNKNOWN_EXTENSION],
    mentions: [`"${UNKNOWN_EXTENSION}"`, "does not disable it"],
  },
  {
    title: "two Equipment_Kinds of one entity kind",
    type: "ambiguous-equipment-kind",
    config: enableFixture(),
    modules: [computeExtension, fixtureExtension, twinExtension],
    extensions: [FIXTURE_EXTENSION_NAME, TWIN_EXTENSION_NAME],
    fields: { kinds: [FIXTURE_KINDS.appliance, FIXTURE_KINDS.applianceUnit, TWIN_UNIT] },
    mentions: [FIXTURE_KINDS.appliance, FIXTURE_KINDS.applianceUnit, TWIN_UNIT],
  },
  {
    title: "a missing condition function",
    type: "unresolved-health-condition",
    config: enableFixture(),
    modules: [computeExtension, fixtureWith(() => {}, conditionsWithout("portUp"))],
    extensions: [FIXTURE_EXTENSION_NAME],
    fields: { healthRule: FIXTURE_HEALTH_RULES.portUp, setting: "portUp" },
    mentions: [FIXTURE_HEALTH_RULES.portUp, "portUp"],
  },
  {
    title: "an inherited condition name",
    type: "unresolved-health-condition",
    config: enableFixture(),
    modules: [
      computeExtension,
      fixtureWith((declaration) => {
        for (const rule of declaration.healthRules) {
          if (rule.id === FIXTURE_HEALTH_RULES.portUp) {
            rule.condition = "toString";
          }
        }
      }),
    ],
    extensions: [FIXTURE_EXTENSION_NAME],
    fields: { healthRule: FIXTURE_HEALTH_RULES.portUp, setting: "toString" },
    mentions: [FIXTURE_HEALTH_RULES.portUp, "toString"],
  },
  {
    title: "an undeclared rule setting",
    type: "undeclared-rule-setting",
    config: enableFixture(),
    modules: [
      computeExtension,
      fixtureWith((declaration) => {
        for (const rule of declaration.healthRules) {
          if (rule.id === FIXTURE_HEALTH_RULES.portErrors) {
            rule.settings = [...(rule.settings ?? []), "errorBudget"];
          }
        }
      }),
    ],
    extensions: [FIXTURE_EXTENSION_NAME],
    fields: { healthRule: FIXTURE_HEALTH_RULES.portErrors, setting: "errorBudget" },
    mentions: [FIXTURE_HEALTH_RULES.portErrors, "errorBudget"],
  },
];

describe("Extension_Registry: startup faults", () => {
  it("has a case for every registry fault type", () => {
    expect(new Set(FAULT_CASES.map(({ type }) => type))).toEqual(new Set(REGISTRY_FAULT_TYPES));
  });

  it.each(FAULT_CASES)(
    "reports $title with a message naming the Extension",
    ({ type, config, modules, extensions, fields, mentions }) => {
      const faults = faultsOf(buildExtensionRegistry(config, modules));

      expect(faults).toHaveLength(1);
      expect(faults[0]).toMatchObject({ type, extensions, ...fields });
      const message = faults[0]?.message ?? "";
      for (const text of [...extensions, ...mentions]) {
        expect(message).toContain(text);
      }
    },
  );

  it("reports a duplicated module once, however often it is listed", () => {
    const faults = faultsOf(
      buildExtensionRegistry({}, [computeExtension, computeExtension, computeExtension]),
    );

    expect(faults).toEqual([
      expect.objectContaining({ type: "duplicate-module", extensions: [COMPUTE_EXTENSION_NAME] }),
    ]);
  });
});
