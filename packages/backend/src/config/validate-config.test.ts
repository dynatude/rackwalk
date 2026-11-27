// Unit tests of the Backend_Configuration checks (task 13.1; Req 1.18, 1.19, 1.21, 1.22, 1.28,
// 1.29, 1.30, 9.2, 9.7, 9.25, 9.26). Property 6 is task 13.3, the broader unit tests task 13.4.
import type { ExtensionModule } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { FIXTURE_EXTENSION_NAME, fixtureExtension } from "../../test/support/fixture-extension.js";
import { computeExtension } from "../extensions/compute.js";
import {
  type ConfigResult,
  type StartupFault,
  startupFaultReport,
  validateConfig,
} from "./validate-config.js";

const MODULES: readonly ExtensionModule[] = [computeExtension, fixtureExtension];
const SECRET = "hunter2-credential-value";

function simulated(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "lab",
    name: "Lab",
    adapterType: "simulated",
    credentials: { apiKey: { secretRef: { env: "LAB_API_KEY" } } },
    simulated: {
      regionCount: 1,
      availabilityZonesPerRegion: 2,
      hostsPerAvailabilityZone: 3,
      vmsPerAvailabilityZone: 4,
    },
    ...overrides,
  };
}

function config(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } },
    cloudConnections: [simulated()],
    ...overrides,
  };
}

function faultsOf(result: ConfigResult): readonly StartupFault[] {
  if (result.ok) {
    throw new Error("expected startup faults");
  }
  return result.faults;
}

describe("validateConfig on a valid configuration", () => {
  it("loads the Cloud_Connections with milliseconds and Secret_References", () => {
    const result = validateConfig(
      config({
        refreshIntervalSeconds: 45,
        cloudConnections: [
          simulated({
            endpoint: "sim://lab",
            simulated: {
              seed: 7,
              regionCount: 1,
              availabilityZonesPerRegion: 2,
              hostsPerAvailabilityZone: 3,
              vmsPerAvailabilityZone: 4,
              faultRate: 1.5,
              faultDurationSeconds: 90,
              authenticationFailurePeriod: { startSeconds: 10, lengthSeconds: 20 },
            },
          }),
          { id: "prod", name: "Prod", adapterType: "aws" },
        ],
      }),
      MODULES,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.config.refreshInterval).toBe(45_000);
    expect(result.config.cloudConnections).toEqual([
      {
        id: "lab",
        name: "Lab",
        adapterType: "simulated",
        endpoint: "sim://lab",
        credentials: { apiKey: { env: "LAB_API_KEY" } },
        capabilityRemovals: [],
        excludedResourceTypes: [],
        simSettings: {
          seed: 7,
          hideHosts: false,
          regionCount: 1,
          availabilityZonesPerRegion: 2,
          hostsPerAvailabilityZone: 3,
          vmsPerAvailabilityZone: 4,
          faultRate: 1.5,
          faultDuration: 90_000,
          authenticationFailurePeriod: { start: 10_000, length: 20_000 },
          extensionCounts: {},
        },
      },
      {
        id: "prod",
        name: "Prod",
        adapterType: "aws",
        credentials: {},
        capabilityRemovals: [],
        excludedResourceTypes: [],
      },
    ]);
    expect(result.config.registry.declarations.map(({ name }) => name)).toContain(
      FIXTURE_EXTENSION_NAME,
    );
  });

  it("takes the glossary defaults for an empty configuration", () => {
    const result = validateConfig({}, MODULES);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.config.refreshInterval).toBe(30_000);
      expect(result.config.cloudConnections).toEqual([]);
    }
  });
});

describe("validateConfig startup faults", () => {
  it("reports a plain-text credential by Cloud_Connection and setting, never the value (Req 1.18)", () => {
    const faults = faultsOf(
      validateConfig(
        config({ cloudConnections: [simulated({ credentials: { apiKey: SECRET } })] }),
        MODULES,
      ),
    );
    expect(faults).toHaveLength(1);
    expect(faults[0]).toMatchObject({ type: "plain-text-credential", setting: "apiKey" });
    expect(faults[0]?.message).toContain('"Lab"');
    expect(faults[0]?.message).toContain('"apiKey"');
    expect(JSON.stringify(faults)).not.toContain(SECRET);
  });

  it("reports a Cloud_Connection without a name by its position (Req 1.21)", () => {
    const faults = faultsOf(
      validateConfig(
        config({ cloudConnections: [simulated(), simulated({ id: "two", name: " " })] }),
        MODULES,
      ),
    );
    expect(faults.map(({ type }) => type)).toEqual(["connection-without-name"]);
    expect(faults[0]?.message).toContain("position 2 of cloudConnections");
  });

  it("reports a missing and a repeated identifier with each Cloud_Connection's name (Req 1.30)", () => {
    const faults = faultsOf(
      validateConfig(
        config({
          cloudConnections: [
            simulated({ id: "dup", name: "A" }),
            simulated({ id: undefined, name: "B" }),
            simulated({ id: "dup", name: "C" }),
          ],
        }),
        MODULES,
      ),
    );
    expect(faults.map(({ type }) => type)).toEqual([
      "connection-without-identifier",
      "duplicate-connection-identifier",
    ]);
    expect(faults[0]?.message).toContain('"B"');
    expect(faults[1]?.message).toContain('"A" and the Cloud_Connection "C"');
    expect(faults[1]?.message).toContain('"dup"');
  });

  it("reports a core setting out of range with the setting and the range (Req 1.22)", () => {
    const faults = faultsOf(
      validateConfig(
        config({
          refreshIntervalSeconds: 1,
          cloudConnections: [
            simulated({
              simulated: {
                regionCount: 1,
                availabilityZonesPerRegion: 1,
                hostsPerAvailabilityZone: 1,
                vmsPerAvailabilityZone: 1,
                faultRate: 1_001,
              },
            }),
          ],
        }),
        MODULES,
      ),
    );
    expect(faults).toHaveLength(2);
    expect(faults[0]).toMatchObject({
      type: "config-setting-out-of-range",
      setting: "Refresh_Interval",
      range: { min: 5, max: 300 },
    });
    expect(faults[0]?.message).toContain(
      "Refresh_Interval must be a whole number from 5 to 300 seconds",
    );
    expect(faults[1]?.message).toBe(
      'The setting simulated.faultRate of the Cloud_Connection "Lab": Fault_Rate must be a number from 0 to 1,000 per minute',
    );
  });

  it("runs the Extension_Registry's checks of settings, Rack_Slots, and simulation counts (Req 1.28, 9.7, 9.26)", () => {
    const faults = faultsOf(
      validateConfig(
        config({
          extensions: {
            [FIXTURE_EXTENSION_NAME]: { enabled: true, settings: { errorThresholdPercent: 500 } },
          },
          rackKindSlots: { Fixture_Resource_Rack: 49 },
          cloudConnections: [
            simulated({
              simulated: {
                regionCount: 1,
                availabilityZonesPerRegion: 1,
                hostsPerAvailabilityZone: 1,
                vmsPerAvailabilityZone: 1,
                extensionCounts: { [FIXTURE_EXTENSION_NAME]: { appliancesPerRegion: 501 } },
              },
            }),
          ],
        }),
        MODULES,
      ),
    );
    const types = faults.map(({ type }) => type);
    expect(types).toContain("setting-out-of-range");
    expect(types).toContain("configured-slot-count");
    expect(types).toContain("simulation-count-out-of-range");
  });

  it("reports an Extension that the build lacks", () => {
    const faults = faultsOf(
      validateConfig(config({ extensions: { Missing: { enabled: true } } }), MODULES),
    );
    expect(faults.map(({ type }) => type)).toEqual(["unknown-extension"]);
  });

  it("puts no credential value in any message, whatever form the credential has", () => {
    const credentials = {
      plain: SECRET,
      wrongKey: { value: SECRET },
      refAsString: { secretRef: SECRET },
      extraKey: { secretRef: { env: "A" }, value: SECRET },
      nested: { secretRef: { env: { value: SECRET } } },
    };
    const faults = faultsOf(
      validateConfig(
        {
          refreshIntervalSeconds: 0,
          cloudConnections: [
            simulated({ credentials }),
            { adapterType: "aws", credentials, password: SECRET },
          ],
        },
        MODULES,
      ),
    );
    expect(faults.length).toBeGreaterThan(5);
    expect(faults.map(({ type }) => type)).toContain("plain-text-credential");
    expect(JSON.stringify(faults)).not.toContain(SECRET);
    expect(startupFaultReport(faults)).not.toContain(SECRET);
  });

  it("reports input that is no JSON object", () => {
    const faults = faultsOf(validateConfig([1, 2], MODULES));
    expect(faults.map(({ message }) => message)).toEqual([
      "The Backend_Configuration must be a JSON object",
    ]);
  });
});

describe("startupFaultReport", () => {
  it("writes every fault's message on a line of its own", () => {
    const report = startupFaultReport(
      faultsOf(validateConfig({ refreshIntervalSeconds: 1, racksPerRow: 51 }, MODULES)),
    );
    const lines = report.split("\n");
    expect(lines[0]).toContain("2 problems");
    expect(lines.slice(1)).toEqual([
      "- The setting refreshIntervalSeconds: Refresh_Interval must be a whole number from 5 to 300 seconds",
      "- The setting racksPerRow: Racks_Per_Row must be a whole number from 1 to 50",
    ]);
  });
});
