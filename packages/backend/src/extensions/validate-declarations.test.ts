// Example-based tests of the Extension_Declaration validator with the Compute_Extension and the
// test-only fixture Extension: the valid set passes, and each fault type aborts with a message that
// names the Extension and the kinds or values (Req 1.28, 9.3 to 9.8, 9.23, 9.26, 9.30; network-topology
// Req 10.11 and 11.16). Property 30 is tested in task 3.7.
import {
  COMPUTE_KINDS,
  type ExtensionDeclaration,
  type KindName,
  type RackPosition,
  type SimulationFaultDecl,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  FIXTURE_COUNT_RANGES,
  FIXTURE_EXTENSION_NAME,
  FIXTURE_KINDS,
  FIXTURE_SCALE_COUNTS,
  FIXTURE_SETTINGS,
  fixtureDeclaration,
} from "../../test/support/fixture-extension.js";
import { COMPUTE_EXTENSION_NAME, computeExtension } from "./compute.js";
import {
  checkSimulationCounts,
  type DeclarationFault,
  type DeclarationValidationInput,
  inEffectSlotCount,
  validateDeclarations,
} from "./validate-declarations.js";

const compute = computeExtension.declaration;

const kind = (name: string) => name as KindName;

/** The Compute_Extension and the fixture Extension with the default Backend_Configuration values. */
function input(overrides: Partial<DeclarationValidationInput> = {}): DeclarationValidationInput {
  return {
    declarations: [compute, fixtureDeclaration],
    hostSlotsPerRack: 20,
    vmSlotsPerRack: 40,
    rackKindSlots: {},
    settings: {},
    simulationCounts: [],
    ...overrides,
  };
}

/** A copy of the fixture's declaration with one change. */
function fixtureWith(change: (declaration: ExtensionDeclaration) => void): ExtensionDeclaration {
  const copy = structuredClone(fixtureDeclaration);
  change(copy);
  return copy;
}

/** An Extension_Declaration that declares nothing but the given parts. */
function declaration(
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

/** The faults of an input that the validator rejects. */
function faultsOf(validationInput: DeclarationValidationInput): readonly DeclarationFault[] {
  const result = validateDeclarations(validationInput);
  if (result.ok) {
    throw new Error("expected the validator to report faults");
  }
  return result.faults;
}

/** Checks that the message names each of the given texts. */
function expectMessageNames(fault: DeclarationFault | undefined, ...texts: string[]): void {
  for (const text of texts) {
    expect(fault?.message).toContain(text);
  }
}

describe("a valid set of declarations", () => {
  it("passes with the Compute_Extension and the fixture Extension and returns the declarations", () => {
    const result = validateDeclarations(input());
    expect(result).toEqual({ ok: true, declarations: [compute, fixtureDeclaration] });
  });

  it("passes with the Compute_Extension alone and with no Extension enabled", () => {
    expect(validateDeclarations(input({ declarations: [compute] })).ok).toBe(true);
    expect(validateDeclarations(input({ declarations: [] })).ok).toBe(true);
  });

  it("passes with configured values at the ends of their ranges", () => {
    const result = validateDeclarations(
      input({
        hostSlotsPerRack: 1,
        vmSlotsPerRack: 48,
        // Fixture_Appliance_Unit is 2 Rack_Slots high, which still fits.
        rackKindSlots: { [FIXTURE_KINDS.applianceRack]: 2, [FIXTURE_KINDS.resourceRack]: 48 },
        settings: { [FIXTURE_EXTENSION_NAME]: { [FIXTURE_SETTINGS.errorThresholdPercent]: 100 } },
        simulationCounts: [
          {
            connection: "lab",
            extensionCounts: { [FIXTURE_EXTENSION_NAME]: FIXTURE_SCALE_COUNTS },
          },
          {
            connection: "empty",
            extensionCounts: { [FIXTURE_EXTENSION_NAME]: { cablesPerRegion: 0 } },
          },
        ],
      }),
    );
    expect(result.ok).toBe(true);
  });

  it("does not check the configured values of Extensions that are not enabled", () => {
    const result = validateDeclarations(
      input({
        declarations: [compute],
        rackKindSlots: { [FIXTURE_KINDS.applianceRack]: 0 },
        settings: { [FIXTURE_EXTENSION_NAME]: { [FIXTURE_SETTINGS.errorThresholdPercent]: 500 } },
        simulationCounts: [
          {
            connection: "lab",
            extensionCounts: { [FIXTURE_EXTENSION_NAME]: { cablesPerRegion: -1 } },
          },
        ],
      }),
    );
    expect(result.ok).toBe(true);
  });
});

describe("the number of Rack_Slots in effect", () => {
  it("is Host_Slots_Per_Rack and VM_Slots_Per_Rack for the Rack_Kinds of the Compute_Extension", () => {
    const configured = { hostSlotsPerRack: 12, vmSlotsPerRack: 24, rackKindSlots: {} };
    const [hostRack, vmRack] = compute.rackKinds;
    expect(hostRack && inEffectSlotCount(hostRack, configured)).toBe(12);
    expect(vmRack && inEffectSlotCount(vmRack, configured)).toBe(24);
  });

  it("is the configured number, else the declared number, for other Rack_Kinds (Req 3.29)", () => {
    const [applianceRack, resourceRack] = fixtureDeclaration.rackKinds;
    const configured = {
      hostSlotsPerRack: 20,
      vmSlotsPerRack: 40,
      rackKindSlots: { [FIXTURE_KINDS.applianceRack]: 10 },
    };
    expect(applianceRack && inEffectSlotCount(applianceRack, configured)).toBe(10);
    expect(resourceRack && inEffectSlotCount(resourceRack, configured)).toBe(40);
  });
});

describe("startup faults", () => {
  it("reports a kind name that another enabled declaration already declares (Req 9.3)", () => {
    const fixture = fixtureWith((d) => {
      d.entityKinds.push({ name: COMPUTE_KINDS.host, fields: [], healthSignals: [] });
    });
    const faults = faultsOf(input({ declarations: [compute, fixture] }));
    expect(faults).toEqual([
      expect.objectContaining({
        type: "duplicate-kind",
        extensions: [FIXTURE_EXTENSION_NAME, COMPUTE_EXTENSION_NAME],
        kinds: [COMPUTE_KINDS.host],
      }),
    ]);
    expectMessageNames(faults[0], FIXTURE_EXTENSION_NAME, COMPUTE_EXTENSION_NAME, "Host");
  });

  it("reports a kind name repeated within one declaration, across kind categories (Req 9.3)", () => {
    const fixture = fixtureWith((d) => {
      const [cable] = d.linkKinds;
      if (cable !== undefined) {
        d.linkKinds.push({ ...cable, name: FIXTURE_KINDS.port });
      }
    });
    const faults = faultsOf(input({ declarations: [compute, fixture] }));
    expect(faults).toEqual([
      expect.objectContaining({
        type: "duplicate-kind",
        extensions: [FIXTURE_EXTENSION_NAME],
        kinds: [FIXTURE_KINDS.port],
      }),
    ]);
    expectMessageNames(faults[0], "Link_Kind Fixture_Port", "Component_Kind Fixture_Port");
  });

  it("reports the kinds of a disabled Compute_Extension that the fixture names (Req 9.4)", () => {
    const faults = faultsOf(input({ declarations: [fixtureDeclaration] }));
    expect(faults.every((fault) => fault.type === "undeclared-kind")).toBe(true);
    expect(faults.map((fault) => fault.kinds)).toEqual([
      [FIXTURE_KINDS.port, COMPUTE_KINDS.hostServer],
      [FIXTURE_KINDS.interface, COMPUTE_KINDS.vmServer],
      [FIXTURE_KINDS.dependency, COMPUTE_KINDS.vmServer],
      [FIXTURE_KINDS.dependency, COMPUTE_KINDS.hostServer],
      [FIXTURE_KINDS.dependency, COMPUTE_KINDS.vmServer],
    ]);
    const portFault = faults[0];
    expect(portFault?.extensions).toEqual([FIXTURE_EXTENSION_NAME]);
    expectMessageNames(portFault, FIXTURE_EXTENSION_NAME, "Fixture_Port", "Host_Server");
  });

  it("reports an undeclared kind among the Health_Signal inputs (Req 9.4)", () => {
    const fixture = fixtureWith((d) => {
      const [appliance] = d.entityKinds;
      if (appliance !== undefined) {
        appliance.healthInputs = { componentKinds: [kind("Fixture_Fan")] };
      }
    });
    const faults = faultsOf(input({ declarations: [compute, fixture] }));
    expect(faults).toEqual([
      expect.objectContaining({
        type: "undeclared-kind",
        extensions: [FIXTURE_EXTENSION_NAME],
        kinds: [FIXTURE_KINDS.appliance, kind("Fixture_Fan")],
      }),
    ]);
    expectMessageNames(faults[0], "Fixture_Appliance", "Fixture_Fan", "Health_Signal inputs");
  });

  it("reports a reference to a kind declared in another category (Req 9.4)", () => {
    const fixture = fixtureWith((d) => {
      const [cable] = d.linkKinds;
      cable?.componentKinds.push(FIXTURE_KINDS.applianceUnit);
    });
    const faults = faultsOf(input({ declarations: [compute, fixture] }));
    expect(faults).toEqual([
      expect.objectContaining({
        type: "undeclared-kind",
        kinds: [FIXTURE_KINDS.cable, FIXTURE_KINDS.applianceUnit],
      }),
    ]);
    expectMessageNames(faults[0], "Fixture_Cable", "a Component_Kind named Fixture_Appliance_Unit");
  });

  it("reports an Equipment_Kind in a Rack_Kind that does not list it (Req 9.5)", () => {
    const fixture = fixtureWith((d) => {
      d.equipmentKinds[0]?.rackKinds.push(COMPUTE_KINDS.hostRack);
    });
    const faults = faultsOf(input({ declarations: [compute, fixture] }));
    expect(faults).toEqual([
      expect.objectContaining({
        type: "rack-membership-mismatch",
        extensions: [FIXTURE_EXTENSION_NAME, COMPUTE_EXTENSION_NAME],
        kinds: [FIXTURE_KINDS.applianceUnit, COMPUTE_KINDS.hostRack],
      }),
    ]);
    expectMessageNames(faults[0], FIXTURE_EXTENSION_NAME, "Fixture_Appliance_Unit", "Host_Rack");
  });

  it("reports a Rack_Kind that lists an Equipment_Kind that does not list it (Req 9.5)", () => {
    const fixture = fixtureWith((d) => {
      d.rackKinds[1]?.equipmentKinds.push(COMPUTE_KINDS.vmServer);
    });
    const faults = faultsOf(input({ declarations: [compute, fixture] }));
    expect(faults).toEqual([
      expect.objectContaining({
        type: "rack-membership-mismatch",
        extensions: [FIXTURE_EXTENSION_NAME, COMPUTE_EXTENSION_NAME],
        kinds: [FIXTURE_KINDS.resourceRack, COMPUTE_KINDS.vmServer],
      }),
    ]);
    expectMessageNames(faults[0], "Fixture_Resource_Rack", "VM_Server");
  });

  it("reports a declared number of Rack_Slots outside 1 to 48 (Req 9.6)", () => {
    const fixture = fixtureWith((d) => {
      const [applianceRack, resourceRack] = d.rackKinds;
      if (applianceRack !== undefined && resourceRack !== undefined) {
        applianceRack.declaredSlotCount = 0;
        resourceRack.declaredSlotCount = 49;
      }
    });
    const faults = faultsOf(input({ declarations: [compute, fixture] }));
    expect(faults).toEqual([
      expect.objectContaining({
        type: "declared-slot-count",
        extensions: [FIXTURE_EXTENSION_NAME],
        kinds: [FIXTURE_KINDS.applianceRack],
        value: 0,
        range: { min: 1, max: 48 },
      }),
      expect.objectContaining({
        type: "declared-slot-count",
        kinds: [FIXTURE_KINDS.resourceRack],
        value: 49,
      }),
    ]);
    expectMessageNames(faults[1], FIXTURE_EXTENSION_NAME, "Fixture_Resource_Rack", "49", "1 to 48");
  });

  it("reports a configured number of Rack_Slots outside 1 to 48 (Req 9.7)", () => {
    const faults = faultsOf(
      input({ hostSlotsPerRack: 0, rackKindSlots: { [FIXTURE_KINDS.resourceRack]: 49 } }),
    );
    expect(faults).toEqual([
      expect.objectContaining({
        type: "configured-slot-count",
        extensions: [COMPUTE_EXTENSION_NAME],
        kinds: [COMPUTE_KINDS.hostRack],
        setting: "Host_Slots_Per_Rack",
        value: 0,
        range: { min: 1, max: 48 },
      }),
      expect.objectContaining({
        type: "configured-slot-count",
        extensions: [FIXTURE_EXTENSION_NAME],
        kinds: [FIXTURE_KINDS.resourceRack],
        value: 49,
      }),
    ]);
    expectMessageNames(faults[0], "Host_Slots_Per_Rack", "Host_Rack", "1 to 48");
    expectMessageNames(faults[1], FIXTURE_EXTENSION_NAME, "Fixture_Resource_Rack", "49", "1 to 48");
  });

  it("reports Equipment taller than the configured Rack_Slots of every Rack_Kind that holds it (Req 9.8)", () => {
    const faults = faultsOf(input({ rackKindSlots: { [FIXTURE_KINDS.applianceRack]: 1 } }));
    expect(faults).toEqual([
      expect.objectContaining({
        type: "equipment-too-tall",
        extensions: [FIXTURE_EXTENSION_NAME],
        kinds: [FIXTURE_KINDS.applianceUnit, FIXTURE_KINDS.applianceRack],
        value: 2,
      }),
    ]);
    expectMessageNames(faults[0], FIXTURE_EXTENSION_NAME, "Fixture_Appliance_Unit", "2 Rack_Slots");
  });

  it("reports a Host_Server taller than Host_Slots_Per_Rack (Req 9.8)", () => {
    const tallHost = structuredClone(compute);
    const [hostServer] = tallHost.equipmentKinds;
    if (hostServer !== undefined) {
      hostServer.height = 3;
    }
    const faults = faultsOf(input({ declarations: [tallHost], hostSlotsPerRack: 2 }));
    expect(faults).toEqual([
      expect.objectContaining({
        type: "equipment-too-tall",
        kinds: [COMPUTE_KINDS.hostServer, COMPUTE_KINDS.hostRack],
        value: 3,
      }),
    ]);
  });

  it("reports only the slot count where the Rack_Kind's own number of Rack_Slots is at fault", () => {
    const faults = faultsOf(input({ rackKindSlots: { [FIXTURE_KINDS.applianceRack]: 0 } }));
    expect(faults.map((fault) => fault.type)).toEqual(["configured-slot-count"]);
  });

  it("reports a Rack position other than first, middle, or last (Req 9.23)", () => {
    const fixture = fixtureWith((d) => {
      const [applianceRack] = d.rackKinds;
      if (applianceRack !== undefined) {
        applianceRack.position = "before" as RackPosition;
      }
    });
    const faults = faultsOf(input({ declarations: [compute, fixture] }));
    expect(faults).toEqual([
      expect.objectContaining({
        type: "rack-position",
        extensions: [FIXTURE_EXTENSION_NAME],
        kinds: [FIXTURE_KINDS.applianceRack],
        value: "before",
        allowedValues: ["first", "middle", "last"],
      }),
    ]);
    expectMessageNames(faults[0], "Fixture_Appliance_Rack", '"before"', "first, middle, and last");
  });

  it("reports an Extension setting outside its declared range (Req 9.26)", () => {
    const faults = faultsOf(
      input({
        settings: { [FIXTURE_EXTENSION_NAME]: { [FIXTURE_SETTINGS.errorThresholdPercent]: 101 } },
      }),
    );
    expect(faults).toEqual([
      expect.objectContaining({
        type: "setting-out-of-range",
        extensions: [FIXTURE_EXTENSION_NAME],
        setting: FIXTURE_SETTINGS.errorThresholdPercent,
        value: 101,
        range: { min: 0, max: 100 },
      }),
    ]);
    expectMessageNames(faults[0], FIXTURE_EXTENSION_NAME, "errorThresholdPercent", "0 to 100");
  });

  it("reports a simulation count outside its declared range, naming the Cloud_Connection (Req 1.28)", () => {
    const { max } = FIXTURE_COUNT_RANGES.appliancesPerRegion;
    const faults = faultsOf(
      input({
        simulationCounts: [
          {
            connection: "lab",
            extensionCounts: { [FIXTURE_EXTENSION_NAME]: { appliancesPerRegion: max + 1 } },
          },
        ],
      }),
    );
    expect(faults).toEqual([
      expect.objectContaining({
        type: "simulation-count-out-of-range",
        extensions: [FIXTURE_EXTENSION_NAME],
        setting: "appliancesPerRegion",
        connection: "lab",
        value: 501,
        range: { min: 0, max: 500 },
      }),
    ]);
    expectMessageNames(
      faults[0],
      FIXTURE_EXTENSION_NAME,
      "appliancesPerRegion",
      "0 to 500",
      '"lab"',
    );
  });

  it("reports a membership Association_Kind among the Health_Signal inputs of a kind (Req 9.37)", () => {
    const withInputs = (associationKind: KindName): ExtensionDeclaration =>
      fixtureWith((declaration) => {
        const appliance = declaration.entityKinds.find(
          ({ name }) => name === FIXTURE_KINDS.appliance,
        );
        const port = declaration.componentKinds.find(({ name }) => name === FIXTURE_KINDS.port);
        if (appliance === undefined || port === undefined) {
          throw new Error("the fixture declares Fixture_Appliance and Fixture_Port");
        }
        appliance.healthInputs = { ...appliance.healthInputs, associationKinds: [associationKind] };
        port.healthInputs = { ...port.healthInputs, associationKinds: [associationKind] };
      });

    const faults = faultsOf(
      input({ declarations: [compute, withInputs(FIXTURE_KINDS.segmentMembership)] }),
    );
    expect(faults).toEqual([
      expect.objectContaining({
        type: "membership-health-input",
        extensions: [FIXTURE_EXTENSION_NAME],
        kinds: [FIXTURE_KINDS.appliance, FIXTURE_KINDS.segmentMembership],
      }),
      expect.objectContaining({
        type: "membership-health-input",
        extensions: [FIXTURE_EXTENSION_NAME],
        kinds: [FIXTURE_KINDS.port, FIXTURE_KINDS.segmentMembership],
      }),
    ]);
    expectMessageNames(
      faults[1],
      FIXTURE_EXTENSION_NAME,
      String(FIXTURE_KINDS.port),
      String(FIXTURE_KINDS.segmentMembership),
    );

    // An Association_Kind that is no membership may be such an input.
    expect(
      validateDeclarations(input({ declarations: [compute, withInputs(FIXTURE_KINDS.dependency)] }))
        .ok,
    ).toBe(true);
  });

  it("reports more than one fallback kind among the enabled declarations (Req 9.30)", () => {
    const extra = declaration("Extra", {
      entityKinds: [{ name: kind("Extra_Resource"), fields: [], healthSignals: [] }],
      fallbackKind: kind("Extra_Resource"),
    });
    const faults = faultsOf(input({ declarations: [compute, fixtureDeclaration, extra] }));
    expect(faults).toEqual([
      expect.objectContaining({
        type: "multiple-fallback-kinds",
        extensions: [FIXTURE_EXTENSION_NAME, "Extra"],
        kinds: [FIXTURE_KINDS.resource, kind("Extra_Resource")],
      }),
    ]);
    expectMessageNames(
      faults[0],
      FIXTURE_EXTENSION_NAME,
      "Extra",
      "Fixture_Resource",
      "Extra_Resource",
    );
  });

  it("reports every fault it finds, not only the first", () => {
    const fixture = fixtureWith((d) => {
      const [applianceRack, resourceRack] = d.rackKinds;
      if (applianceRack !== undefined && resourceRack !== undefined) {
        applianceRack.position = "aside" as RackPosition;
        resourceRack.declaredSlotCount = 60;
      }
    });
    const faults = faultsOf(
      input({
        declarations: [compute, fixture],
        vmSlotsPerRack: 49,
        settings: { [FIXTURE_EXTENSION_NAME]: { [FIXTURE_SETTINGS.errorThresholdPercent]: -1 } },
      }),
    );
    expect(faults.map((fault) => fault.type)).toEqual([
      "declared-slot-count",
      "configured-slot-count",
      "rack-position",
      "setting-out-of-range",
    ]);
  });
});

/** A copy of the fixture's declaration with one change to the simulation fault of `faultKind`. */
function fixtureFaultWith(
  faultKind: KindName,
  change: (fault: SimulationFaultDecl) => void,
): ExtensionDeclaration {
  return fixtureWith((d) => {
    const fault = d.simulation?.faults?.find(({ kind: name }) => name === faultKind);
    if (fault === undefined) {
      throw new Error(`the fixture declares a simulation fault on ${faultKind}`);
    }
    change(fault);
  });
}

describe("criticalSpreadsAlong (network-topology Req 11.16; design choice 8)", () => {
  it("passes on a Component_Kind with critical values and a Link_Kind that connects it", () => {
    const fixture = fixtureFaultWith(FIXTURE_KINDS.port, (fault) => {
      fault.criticalSpreadsAlong = [FIXTURE_KINDS.cable];
    });
    expect(validateDeclarations(input({ declarations: [compute, fixture] })).ok).toBe(true);
  });

  it("reports a name that is no Link_Kind of the declaration", () => {
    const fixture = fixtureFaultWith(FIXTURE_KINDS.port, (fault) => {
      fault.criticalSpreadsAlong = [kind("Fixture_Wire")];
    });
    const faults = faultsOf(input({ declarations: [compute, fixture] }));
    expect(faults).toEqual([
      expect.objectContaining({
        type: "simulation-fault-spread",
        extensions: [FIXTURE_EXTENSION_NAME],
        kinds: [FIXTURE_KINDS.port, kind("Fixture_Wire")],
      }),
    ]);
    expectMessageNames(
      faults[0],
      FIXTURE_EXTENSION_NAME,
      "Fixture_Port",
      "no Link_Kind named Fixture_Wire",
    );
  });

  it("reports a Link_Kind that does not connect the fault's Component_Kind", () => {
    // Fixture_Cable connects Fixture_Ports only.
    const fixture = fixtureFaultWith(FIXTURE_KINDS.interface, (fault) => {
      fault.criticalSpreadsAlong = [FIXTURE_KINDS.cable];
    });
    const faults = faultsOf(input({ declarations: [compute, fixture] }));
    expect(faults).toEqual([
      expect.objectContaining({
        type: "simulation-fault-spread",
        extensions: [FIXTURE_EXTENSION_NAME],
        kinds: [FIXTURE_KINDS.interface, FIXTURE_KINDS.cable],
      }),
    ]);
    expectMessageNames(faults[0], "Fixture_Cable", "does not connect Fixture_Interface");
  });

  it("reports an entity kind, with no further fault about its Link_Kinds", () => {
    const fixture = fixtureFaultWith(FIXTURE_KINDS.appliance, (fault) => {
      fault.criticalSpreadsAlong = [kind("Fixture_Wire")];
    });
    const faults = faultsOf(input({ declarations: [compute, fixture] }));
    expect(faults).toEqual([
      expect.objectContaining({
        type: "simulation-fault-spread",
        extensions: [FIXTURE_EXTENSION_NAME],
        kinds: [FIXTURE_KINDS.appliance],
      }),
    ]);
    expectMessageNames(faults[0], "the entity kind Fixture_Appliance", "Component_Kind");
  });

  it("reports a fault without critical values", () => {
    const withoutCritical = fixtureFaultWith(FIXTURE_KINDS.port, (fault) => {
      delete fault.critical;
      fault.criticalSpreadsAlong = [FIXTURE_KINDS.cable];
    });
    const withEmptyCritical = fixtureFaultWith(FIXTURE_KINDS.port, (fault) => {
      fault.critical = {};
      fault.criticalSpreadsAlong = [FIXTURE_KINDS.cable];
    });
    for (const fixture of [withoutCritical, withEmptyCritical]) {
      const faults = faultsOf(input({ declarations: [compute, fixture] }));
      expect(faults).toEqual([
        expect.objectContaining({
          type: "simulation-fault-spread",
          extensions: [FIXTURE_EXTENSION_NAME],
          kinds: [FIXTURE_KINDS.port],
        }),
      ]);
      expectMessageNames(faults[0], "Fixture_Port", "without critical values");
    }
  });
});

describe("textForm (network-topology Req 10.11)", () => {
  it("passes on string and string-list fields", () => {
    const fixture = fixtureWith((d) => {
      const port = d.componentKinds.find(({ name }) => name === FIXTURE_KINDS.port);
      const appliance = d.entityKinds.find(({ name }) => name === FIXTURE_KINDS.appliance);
      if (port === undefined || appliance === undefined) {
        throw new Error("the fixture declares Fixture_Port and Fixture_Appliance");
      }
      for (const field of port.fields) {
        if (field.name === "mac") field.textForm = "mac-address";
      }
      appliance.fields.push({
        name: "addresses",
        label: "Addresses",
        valueType: "string-list",
        textForm: "ip-address",
      });
    });
    expect(validateDeclarations(input({ declarations: [compute, fixture] })).ok).toBe(true);
  });

  it("reports a text form on a number field, naming the field", () => {
    const fixture = fixtureWith((d) => {
      const cable = d.linkKinds.find(({ name }) => name === FIXTURE_KINDS.cable);
      const length = cable?.fields.find(({ name }) => name === "lengthMeters");
      if (length === undefined) {
        throw new Error("the fixture declares the field lengthMeters of Fixture_Cable");
      }
      length.textForm = "ip-address";
    });
    const faults = faultsOf(input({ declarations: [compute, fixture] }));
    expect(faults).toEqual([
      expect.objectContaining({
        type: "field-text-form",
        extensions: [FIXTURE_EXTENSION_NAME],
        kinds: [FIXTURE_KINDS.cable],
        field: "lengthMeters",
        value: "ip-address",
      }),
    ]);
    expectMessageNames(
      faults[0],
      FIXTURE_EXTENSION_NAME,
      "lengthMeters",
      "Link_Kind Fixture_Cable",
      "value type number",
    );
  });
});

describe("checkSimulationCounts (administration design choice 4, Req 1.12)", () => {
  const declarations = [compute, fixtureDeclaration];

  it("reports an out-of-range count with the Extension's name, the count's name, and the range", () => {
    const { min, max } = FIXTURE_COUNT_RANGES.appliancesPerRegion;
    const faults = checkSimulationCounts(declarations, [
      {
        connection: "Lab",
        extensionCounts: { [FIXTURE_EXTENSION_NAME]: { appliancesPerRegion: max + 1 } },
      },
    ]);
    expect(faults).toEqual([
      expect.objectContaining({
        type: "simulation-count-out-of-range",
        extensions: [FIXTURE_EXTENSION_NAME],
        setting: "appliancesPerRegion",
        connection: "Lab",
        value: max + 1,
        range: { min, max },
      }),
    ]);
    expectMessageNames(
      faults[0],
      FIXTURE_EXTENSION_NAME,
      "appliancesPerRegion",
      `${min} to ${max}`,
      '"Lab"',
    );
  });

  it("reports nothing where every count lies in its range", () => {
    const { max } = FIXTURE_COUNT_RANGES.appliancesPerRegion;
    expect(
      checkSimulationCounts(declarations, [
        {
          connection: "Lab",
          extensionCounts: { [FIXTURE_EXTENSION_NAME]: { appliancesPerRegion: max } },
        },
      ]),
    ).toEqual([]);
    expect(checkSimulationCounts(declarations, [])).toEqual([]);
  });
});
