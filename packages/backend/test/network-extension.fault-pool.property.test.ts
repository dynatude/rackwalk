// Feature: network-topology, Property 16: Faults never touch a derived item.
// For all simulation counts within their ranges, all random seeds, and all Fault_Rates and
// Fault_Durations, every fault that the fault pool applies, and every Component to which a critical
// fault spreads, is an item whose provider identifier does not start with `DERIVED_ID_PREFIX`, and
// every port-down and cable fault falls on a Network_Port of a Host, a leaf Switch, or a spine
// Switch.
//
// **Validates: Requirements 11.16, 11.17**
//
// The cases come from `arbSimSettings` with a registry of the Compute and Network modules; half of
// them get at least one Region, Availability_Zone, Host, and VM, the Hosts shown, and no
// Capability_Set removals. The Fault_Rate (1 to 1,000 per minute) and the Fault_Duration (1 to
// 86,400 seconds) are generated. The world comes from the real `generateWorld` and the faults from
// the real `createSchedule` and `advance`, run over a generated number of fault slots in a
// generated number of steps, so faults start, spread, and end along the way.
import {
  DERIVED_ID_PREFIX,
  type ProviderId,
  type SimSettings,
  type SimulatedSettingsConfig,
} from "@rackwalk/contract";
import { NETWORK_KINDS, networkExtension } from "@rackwalk/extension-network";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { simulatedCapabilitySet } from "../src/adapters/simulated/capabilities.js";
import { generateWorld } from "../src/adapters/simulated/generate.js";
import { advance, createSchedule, slotTime } from "../src/adapters/simulated/schedule.js";
import { computeExtension } from "../src/extensions/compute.js";
import { buildExtensionRegistry } from "../src/extensions/registry.js";
import { arbSimSettings, type SimSettingsCase, simSettingsOf } from "./support/arb/sim-settings.js";

const NUM_RUNS = 100;
const MAX_SLOTS = 400;

const built = buildExtensionRegistry({}, [computeExtension, networkExtension]);
if (!built.ok) {
  throw new Error(built.faults.map((fault) => fault.message).join("\n"));
}
const REGISTRY = built.registry;

/** The case with at least one Region, Availability_Zone, Host, and VM, and nothing removed. */
function withNetwork(c: SimSettingsCase): SimSettingsCase {
  const atLeastOne = (value: number | undefined) => Math.max(1, value ?? 1);
  const simulated: SimulatedSettingsConfig = {
    ...c.simulatedConfig,
    hideHosts: false,
    regionCount: atLeastOne(c.simulatedConfig.regionCount),
    availabilityZonesPerRegion: atLeastOne(c.simulatedConfig.availabilityZonesPerRegion),
    hostsPerAvailabilityZone: atLeastOne(c.simulatedConfig.hostsPerAvailabilityZone),
    vmsPerAvailabilityZone: atLeastOne(c.simulatedConfig.vmsPerAvailabilityZone),
  };
  return {
    ...c,
    simulatedConfig: simulated,
    connectionConfig: { ...c.connectionConfig, capabilityRemovals: [], simulated },
    settings: simSettingsOf(simulated),
    capabilityRemovals: [],
  };
}

const arbCase = fc.record({
  sim: fc
    .tuple(arbSimSettings({ registry: REGISTRY }), fc.boolean())
    .map(([c, network]) => (network ? withNetwork(c) : c)),
  faultRate: fc.integer({ min: 1, max: 1_000 }),
  faultDurationMs: fc.integer({ min: 1, max: 86_400 }).map((seconds) => seconds * 1_000),
  slots: fc.integer({ min: 1, max: MAX_SLOTS }),
  steps: fc.integer({ min: 1, max: 4 }),
});

const isLeafOrSpine = (id: ProviderId) => /:(leaf|spine):\d+$/.test(id);

describe("Feature: network-topology, Property 16: Faults never touch a derived item", () => {
  it("applies and spreads faults only to items that are not derived, and port faults only to Host, leaf, and spine ports", () => {
    const seen = { derivedPorts: 0, portFaults: 0, spreads: 0 };
    fc.assert(
      fc.property(arbCase, ({ sim: c, faultRate, faultDurationMs, slots, steps }) => {
        const settings: SimSettings = { ...c.settings, faultRate, faultDuration: faultDurationMs };
        const capabilitySet = simulatedCapabilitySet(c.registry, {
          simSettings: settings,
          capabilityRemovals: c.capabilityRemovals,
        });
        const world = generateWorld(settings, c.registry.declarations, c.seed, {
          capabilitySet,
          excludedResourceTypes: c.connectionConfig.excludedResourceTypes,
          startTime: c.loadedAt,
        });
        const hosts = new Set(world.hosts.map(({ providerId }) => providerId));
        const ports = new Map(
          world.components
            .filter(({ kind }) => kind === NETWORK_KINDS.networkPort)
            .map((port) => [port.providerId, port] as const),
        );
        if ([...ports.keys()].some((id) => id.startsWith(DERIVED_ID_PREFIX))) {
          seen.derivedPorts += 1;
        }

        const checkPort = (id: ProviderId) => {
          const port = ports.get(id);
          expect(port, `Network_Port ${id}`).toBeDefined();
          const owner = port?.entityProviderId ?? ("" as ProviderId);
          expect(hosts.has(owner) || isLeafOrSpine(owner), `owner ${owner} of ${id}`).toBe(true);
        };

        const connectionId = c.connectionConfig.id;
        if (connectionId === undefined) {
          throw new Error("The generated Cloud_Connection has no identifier");
        }
        let state = createSchedule(world, settings, c.registry.declarations, connectionId);
        const end = slotTime(c.loadedAt, faultRate, slots);
        let portFault = false;
        let spread = false;
        for (let step = 1; step <= steps; step += 1) {
          const at = c.loadedAt + Math.ceil(((end - c.loadedAt) * step) / steps);
          const result = advance(state, at);
          state = result.state;
          for (const change of result.changes) {
            if (change.type === "fault") {
              const { providerId, kind } = change.fault;
              expect(providerId.startsWith(DERIVED_ID_PREFIX), `fault on ${providerId}`).toBe(
                false,
              );
              if (kind === NETWORK_KINDS.networkPort) {
                checkPort(providerId);
                portFault = true;
              }
            } else if (change.type === "spread") {
              expect(
                change.providerId.startsWith(DERIVED_ID_PREFIX),
                `spread to ${change.providerId}`,
              ).toBe(false);
              checkPort(change.providerId);
              spread = true;
            }
          }
        }
        if (portFault) {
          seen.portFaults += 1;
        }
        if (spread) {
          seen.spreads += 1;
        }
      }),
      { numRuns: NUM_RUNS },
    );
    // The property is not vacuous: worlds hold derived ports, and port faults and spreads occur.
    expect(seen.derivedPorts).toBeGreaterThan(NUM_RUNS / 10);
    expect(seen.portFaults).toBeGreaterThan(NUM_RUNS / 10);
    expect(seen.spreads).toBeGreaterThan(NUM_RUNS / 10);
  });
});
