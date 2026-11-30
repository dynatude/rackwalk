// Feature: network-topology, Property 8: The Inventory_Service skips no generated network item.
// For all simulation counts within their ranges and all random seeds, the Inventory_Service skips
// none of the Network_Ports, Virtual_Interfaces, and Network_Cables that the Simulated_Adapter
// generates.
//
// **Validates: Requirements 11.22**
//
// The cases come from `arbSimSettings` with a registry of the Compute and Network modules, so the
// Regions, Availability_Zones, Hosts, VMs, the hide-Hosts setting, the Capability_Set removals, the
// seed, and the Network_Extension's simulation counts (each from its declared minimum to the lower
// of its declared maximum and 20, or left out for the declared default) are all generated. The world
// comes from the real `generateWorld`, is reported as the SimulatedAdapter's full read reports it,
// and goes through the real `normalize`, the Inventory_Service's structure validation (hall-model
// Req 9.13 to 9.16). Every Network_Port, Virtual_Interface, and Network_Cable of the world must be
// in the Inventory under its key, and normalization must record no `component-skipped`,
// `link-skipped`, or `duplicate-provider-id-skipped` problem for any of them.
import type { ConnectionId, ItemKey, KindName, RawEntity, RawInventory } from "@rackwalk/contract";
import { NETWORK_KINDS, networkExtension } from "@rackwalk/extension-network";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { simulatedCapabilitySet } from "../src/adapters/simulated/capabilities.js";
import { generateWorld, type SimWorld } from "../src/adapters/simulated/generate.js";
import { componentKey, linkKey } from "../src/core/keys.js";
import { computeExtension } from "../src/extensions/compute.js";
import { buildExtensionRegistry } from "../src/extensions/registry.js";
import { type NormalizeResult, normalize } from "../src/inventory/normalize.js";
import { arbSimSettings, type SimSettingsCase } from "./support/arb/sim-settings.js";

const NUM_RUNS = 100;

const built = buildExtensionRegistry({}, [computeExtension, networkExtension]);
if (!built.ok) {
  throw new Error(built.faults.map((fault) => fault.message).join("\n"));
}
const REGISTRY = built.registry;

const COMPONENT_KINDS: ReadonlySet<KindName> = new Set([
  NETWORK_KINDS.networkPort,
  NETWORK_KINDS.virtualInterface,
]);

/** The full read of the world, as `SimulatedAdapter.retrieveInventory` reports it. */
function fullReadOf(world: SimWorld): RawInventory {
  const entities: RawEntity[] = [...world.hosts, ...world.vms, ...world.entities];
  return {
    order: { basis: "sequence", value: 0 },
    regions: world.regions.map((region) => ({ ...region })),
    availabilityZones: world.availabilityZones.map((zone) => ({ ...zone })),
    entities,
    components: [...world.components],
    links: [...world.links],
    fallbackResources: [...world.fallbackResources],
    incompleteReads: [],
  };
}

interface Outcome {
  readonly connectionId: ConnectionId;
  readonly world: SimWorld;
  readonly result: NormalizeResult;
}

function normalizeWorld(c: SimSettingsCase): Outcome {
  const capabilitySet = simulatedCapabilitySet(c.registry, {
    simSettings: c.settings,
    capabilityRemovals: c.capabilityRemovals,
  });
  const world = generateWorld(c.settings, c.registry.declarations, c.seed, {
    capabilitySet,
    excludedResourceTypes: c.connectionConfig.excludedResourceTypes,
    startTime: c.loadedAt,
  });
  // `arbSimSettings` always gives the Cloud_Connection an identifier; the schema leaves it optional.
  const connectionId = c.connectionConfig.id;
  if (connectionId === undefined) {
    throw new Error("The generated Cloud_Connection has no identifier");
  }
  const result = normalize({
    raw: fullReadOf(world),
    topology: [],
    registry: c.registry,
    capabilitySet,
    connectionId,
    receivedAt: c.loadedAt,
  });
  return { connectionId, world, result };
}

describe("Feature: network-topology, Property 8: The Inventory_Service skips no generated network item", () => {
  it("keeps every generated Network_Port, Virtual_Interface, and Network_Cable", () => {
    const seen = { ports: 0, interfaces: 0, cables: 0 };
    fc.assert(
      fc.property(arbSimSettings({ registry: REGISTRY }), (c) => {
        const { connectionId, world, result } = normalizeWorld(c);

        const generatedComponents = world.components.filter(({ kind }) =>
          COMPONENT_KINDS.has(kind),
        );
        const generatedCables = world.links.filter(
          ({ kind }) => kind === NETWORK_KINDS.networkCable,
        );
        if (generatedComponents.some(({ kind }) => kind === NETWORK_KINDS.networkPort)) {
          seen.ports += 1;
        }
        if (generatedComponents.some(({ kind }) => kind === NETWORK_KINDS.virtualInterface)) {
          seen.interfaces += 1;
        }
        if (generatedCables.length > 0) {
          seen.cables += 1;
        }

        const componentKeys = new Set<ItemKey>(result.inventory.components.map(({ key }) => key));
        const linkKeys = new Set<ItemKey>(result.inventory.links.map(({ key }) => key));
        const generatedKeys = new Set<ItemKey>();
        for (const component of generatedComponents) {
          const key = componentKey(connectionId, component.providerId);
          generatedKeys.add(key);
          expect(componentKeys.has(key), `${component.kind} ${key} is in the Inventory`).toBe(true);
        }
        for (const cable of generatedCables) {
          const key = linkKey(connectionId, cable.providerId);
          generatedKeys.add(key);
          expect(linkKeys.has(key), `Network_Cable ${key} is in the Inventory`).toBe(true);
        }
        // Each generated item has its own key, so none is skipped as a duplicate of another.
        expect(generatedKeys.size).toBe(generatedComponents.length + generatedCables.length);

        const skipped = result.problems.filter(
          (problem) =>
            (problem.kind === "component-skipped" && generatedKeys.has(problem.componentKey)) ||
            (problem.kind === "link-skipped" && generatedKeys.has(problem.linkKey)) ||
            (problem.kind === "duplicate-provider-id-skipped" && generatedKeys.has(problem.key)),
        );
        expect(skipped).toEqual([]);
      }),
      { numRuns: NUM_RUNS },
    );
    // The property is not vacuous: many cases generate each of the three kinds.
    expect(seen.ports).toBeGreaterThan(NUM_RUNS / 10);
    expect(seen.interfaces).toBeGreaterThan(NUM_RUNS / 10);
    expect(seen.cables).toBeGreaterThan(NUM_RUNS / 10);
  });
});
