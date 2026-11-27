// Unit tests of the layout options in effect (tasks.md, task 6.1; Req 3.22, 3.29) with the
// Compute_Extension and the test-only fixture Extension.
import {
  COMPUTE_KINDS,
  type ExtensionModule,
  type KindName,
  type LayoutDefinition,
  type LayoutOptions,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_KINDS,
  fixtureExtension,
} from "../../test/support/fixture-extension.js";
import { COMPUTE_EXTENSION_NAME, computeExtension } from "../extensions/compute.js";
import {
  buildExtensionRegistry,
  type ExtensionRegistry,
  type RegistryConfig,
} from "../extensions/registry.js";
import {
  isAllowedRacksPerRow,
  type LayoutOptionsConfig,
  resolveLayoutOptions,
  slotCountIn,
} from "./options.js";

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const MODULES: readonly ExtensionModule[] = [computeExtension, fixtureExtension];

const APPLIANCE_RACK = FIXTURE_KINDS.applianceRack;
const RESOURCE_RACK = FIXTURE_KINDS.resourceRack;

type Config = RegistryConfig & LayoutOptionsConfig;

function registryOf(config: Config): ExtensionRegistry {
  const result = buildExtensionRegistry(config, MODULES);
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  }
  return result.registry;
}

/** A Backend_Configuration that enables the fixture Extension beside the Compute_Extension. */
function withFixture(config: Omit<Config, "extensions"> = {}): Config {
  return { ...config, extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } } };
}

/** The Backend_Configuration values that the tests with configured values use. */
const CONFIGURED = withFixture({
  hostSlotsPerRack: 10,
  vmSlotsPerRack: 30,
  racksPerRow: 12,
  rackKindSlots: { [APPLIANCE_RACK]: 24 },
});

function slots(entries: readonly (readonly [string, number])[]): Record<KindName, number> {
  return Object.fromEntries(entries);
}

/** The options in effect for a Backend_Configuration, built as startup builds the registry. */
function optionsFor(
  config: Config,
  options?: LayoutDefinition["options"],
): { options: LayoutOptions; registry: ExtensionRegistry } {
  const registry = registryOf(config);
  return {
    registry,
    options: resolveLayoutOptions({
      registry,
      config,
      layoutDefinition: options === undefined ? null : { options },
    }),
  };
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("resolveLayoutOptions without a Layout_Definition", () => {
  it("uses the glossary defaults where the Backend_Configuration sets nothing", () => {
    expect(optionsFor({}).options).toEqual({
      hostSlotsPerRack: 20,
      vmSlotsPerRack: 40,
      racksPerRow: 20,
      rackKindSlots: {},
    });
  });

  it("uses the Backend_Configuration's values, else the declared numbers (Req 3.29)", () => {
    const { options, registry } = optionsFor(CONFIGURED);

    expect(options).toEqual({
      hostSlotsPerRack: 10,
      vmSlotsPerRack: 30,
      racksPerRow: 12,
      // Fixture_Resource_Rack keeps its declared 40.
      rackKindSlots: slots([
        [APPLIANCE_RACK, 24],
        [RESOURCE_RACK, 40],
      ]),
    });
    for (const rackKind of [
      COMPUTE_KINDS.hostRack,
      COMPUTE_KINDS.vmRack,
      APPLIANCE_RACK,
      RESOURCE_RACK,
    ]) {
      expect(slotCountIn(options, rackKind), rackKind).toBe(registry.rackKindSlots(rackKind));
    }
  });

  it("takes Host_Slots_Per_Rack and VM_Slots_Per_Rack from the Backend_Configuration while no Extension declares Host_Rack and VM_Rack", () => {
    const config: Config = {
      hostSlotsPerRack: 12,
      extensions: { [COMPUTE_EXTENSION_NAME]: { enabled: false } },
    };

    expect(optionsFor(config).options).toEqual({
      hostSlotsPerRack: 12,
      vmSlotsPerRack: 40,
      racksPerRow: 20,
      rackKindSlots: {},
    });
  });
});

describe("resolveLayoutOptions with a Layout_Definition", () => {
  it("uses each value that the Layout_Definition sets in place of the configured or declared value (Req 3.22)", () => {
    const { options } = optionsFor(CONFIGURED, {
      hostSlotsPerRack: 8,
      vmSlotsPerRack: 16,
      racksPerRow: 5,
      rackKindSlots: slots([
        [APPLIANCE_RACK, 12],
        [RESOURCE_RACK, 6],
      ]),
    });

    expect(options).toEqual({
      hostSlotsPerRack: 8,
      vmSlotsPerRack: 16,
      racksPerRow: 5,
      rackKindSlots: slots([
        [APPLIANCE_RACK, 12],
        [RESOURCE_RACK, 6],
      ]),
    });
  });

  it("keeps the value in effect without a Layout_Definition for each value that it does not set (Req 3.22, 3.29)", () => {
    const { options } = optionsFor(CONFIGURED, {
      vmSlotsPerRack: 16,
      rackKindSlots: slots([[RESOURCE_RACK, 6]]),
    });

    expect(options).toEqual({
      hostSlotsPerRack: 10,
      vmSlotsPerRack: 16,
      racksPerRow: 12,
      rackKindSlots: slots([
        [APPLIANCE_RACK, 24],
        [RESOURCE_RACK, 6],
      ]),
    });
  });

  it("gives a Layout_Definition value outside its allowed range no effect", () => {
    const base = optionsFor(CONFIGURED).options;
    const outOfRange: LayoutDefinition["options"][] = [
      { hostSlotsPerRack: 0, vmSlotsPerRack: 49, racksPerRow: 51 },
      { hostSlotsPerRack: 2.5, vmSlotsPerRack: Number.NaN, racksPerRow: 0 },
      { hostSlotsPerRack: -1, racksPerRow: Number.POSITIVE_INFINITY },
      {
        rackKindSlots: slots([
          [APPLIANCE_RACK, 0],
          [RESOURCE_RACK, 1.5],
        ]),
      },
      { rackKindSlots: slots([[APPLIANCE_RACK, 49]]) },
    ];

    for (const options of outOfRange) {
      expect(optionsFor(CONFIGURED, options).options, JSON.stringify(options)).toEqual(base);
    }
  });

  it("uses the values at both ends of each allowed range", () => {
    const low = optionsFor(CONFIGURED, {
      hostSlotsPerRack: 1,
      vmSlotsPerRack: 1,
      racksPerRow: 1,
      rackKindSlots: slots([[RESOURCE_RACK, 1]]),
    }).options;
    const high = optionsFor(CONFIGURED, {
      hostSlotsPerRack: 48,
      vmSlotsPerRack: 48,
      racksPerRow: 50,
      rackKindSlots: slots([[RESOURCE_RACK, 48]]),
    }).options;

    expect(low).toMatchObject({ hostSlotsPerRack: 1, vmSlotsPerRack: 1, racksPerRow: 1 });
    expect(slotCountIn(low, RESOURCE_RACK)).toBe(1);
    expect(high).toMatchObject({ hostSlotsPerRack: 48, vmSlotsPerRack: 48, racksPerRow: 50 });
    expect(slotCountIn(high, RESOURCE_RACK)).toBe(48);
  });

  it("gives a number of Rack_Slots no effect where it leaves an Equipment_Kind without a Rack_Kind that can hold it", () => {
    // Fixture_Appliance_Unit is two Rack_Slots high, and only Fixture_Appliance_Rack holds it.
    const { options } = optionsFor(CONFIGURED, {
      rackKindSlots: slots([
        [APPLIANCE_RACK, 1],
        [RESOURCE_RACK, 1],
      ]),
    });

    expect(options.rackKindSlots).toEqual(
      slots([
        [APPLIANCE_RACK, 24],
        [RESOURCE_RACK, 1],
      ]),
    );
    expect(
      optionsFor(CONFIGURED, { rackKindSlots: slots([[APPLIANCE_RACK, 2]]) }).options.rackKindSlots,
    ).toEqual(
      slots([
        [APPLIANCE_RACK, 2],
        [RESOURCE_RACK, 40],
      ]),
    );
  });

  it("gives a rackKindSlots entry for Host_Rack, VM_Rack, or an undeclared Rack_Kind no effect", () => {
    const { options } = optionsFor(CONFIGURED, {
      rackKindSlots: slots([
        [COMPUTE_KINDS.hostRack, 5],
        [COMPUTE_KINDS.vmRack, 6],
        ["Undeclared_Rack", 7],
      ]),
    });

    expect(options).toEqual(optionsFor(CONFIGURED).options);
    expect(Object.keys(options.rackKindSlots).sort()).toEqual([APPLIANCE_RACK, RESOURCE_RACK]);
  });
});

describe("slotCountIn", () => {
  it("gives Host_Slots_Per_Rack, VM_Slots_Per_Rack, and the rackKindSlots value of each other Rack_Kind", () => {
    const options: LayoutOptions = {
      hostSlotsPerRack: 3,
      vmSlotsPerRack: 4,
      racksPerRow: 5,
      rackKindSlots: slots([[APPLIANCE_RACK, 6]]),
    };

    expect(slotCountIn(options, COMPUTE_KINDS.hostRack)).toBe(3);
    expect(slotCountIn(options, COMPUTE_KINDS.vmRack)).toBe(4);
    expect(slotCountIn(options, APPLIANCE_RACK)).toBe(6);
    expect(slotCountIn(options, RESOURCE_RACK)).toBeUndefined();
    expect(slotCountIn(options, "constructor" as KindName)).toBeUndefined();
  });
});

describe("isAllowedRacksPerRow", () => {
  it("allows the whole numbers from 1 to 50", () => {
    expect([1, 20, 50].map(isAllowedRacksPerRow)).toEqual([true, true, true]);
    expect([0, 51, 1.5, -1, Number.NaN].map(isAllowedRacksPerRow)).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
  });
});
