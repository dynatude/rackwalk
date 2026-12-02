// Feature: network-topology, Property 8: The Inventory_Service skips no generated network item.
// For all simulation counts within their ranges and all random seeds, the Inventory_Service skips
// none of the Network_Ports, Virtual_Interfaces, Network_Cables, Virtual_Links, and
// Network_Representation memberships that the Simulated_Adapter generates.
//
// **Validates: Requirements 11.22**
//
// The cases come from `arbSimSettings` with a registry of the Compute and Network modules, so the
// Regions, Availability_Zones, Hosts, VMs, the hide-Hosts setting, the Capability_Set removals, the
// seed, and the Network_Extension's simulation counts (each from its declared minimum to the lower
// of its declared maximum and 20, or left out for the declared default), among them the counts of
// virtual networks per Data_Hall and subnets per zone, are all generated. The world comes from the
// real `generateWorld`, is reported as the SimulatedAdapter's full read reports it, and goes through
// the real `normalize`, the Inventory_Service's structure validation (hall-model Req 9.13 to 9.16,
// 9.24). Every Network_Port, Virtual_Interface, Network_Cable, and Virtual_Link of the world must be
// in the Inventory under its key, every Virtual_Switch must keep the Network it represents among its
// group entities, and normalization must record no `component-skipped`, `link-skipped`,
// `duplicate-provider-id-skipped`, or `membership-skipped` problem for any of them.
import type { ConnectionId, ItemKey, KindName, RawEntity, RawInventory } from "@rackwalk/contract";
import { NETWORK_FEATURES, NETWORK_KINDS, networkExtension } from "@rackwalk/extension-network";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { simulatedCapabilitySet } from "../src/adapters/simulated/capabilities.js";
import { generateWorld, type SimWorld } from "../src/adapters/simulated/generate.js";
import { componentKey, entityKey, linkKey } from "../src/core/keys.js";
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

const LINK_KINDS: ReadonlySet<KindName> = new Set([
  NETWORK_KINDS.networkCable,
  NETWORK_KINDS.virtualLink,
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

/**
 * Whether the case's world generates every network kind that the property checks: Network_Ports,
 * Virtual_Interfaces, Network_Cables, Virtual_Links, and a Network_Representation membership.
 */
function generatesEveryKind(c: SimSettingsCase): boolean {
  const capabilitySet = simulatedCapabilitySet(c.registry, {
    simSettings: c.settings,
    capabilityRemovals: c.capabilityRemovals,
  });
  const world = generateWorld(c.settings, c.registry.declarations, c.seed, {
    capabilitySet,
    excludedResourceTypes: c.connectionConfig.excludedResourceTypes,
    startTime: c.loadedAt,
  });
  if (c.capabilityRemovals.includes(NETWORK_FEATURES.virtualSwitches)) {
    return false;
  }
  const kinds = new Set<KindName>([
    ...world.components.map(({ kind }) => kind),
    ...world.links.map(({ kind }) => kind),
  ]);
  return (
    kinds.has(NETWORK_KINDS.networkPort) &&
    kinds.has(NETWORK_KINDS.virtualInterface) &&
    kinds.has(NETWORK_KINDS.networkCable) &&
    kinds.has(NETWORK_KINDS.virtualLink) &&
    world.entities.some(
      (entity) => entity.kind === NETWORK_KINDS.switch && (entity.groupEntities ?? []).length > 0,
    )
  );
}

// Half the cases come from the whole space of settings, so that sparse worlds and removed
// Capability_Set features are covered; the other half are worlds that generate every network kind,
// so that the non-vacuity checks below hold reliably instead of by chance.
const ARB_CASE = fc.oneof(
  { arbitrary: arbSimSettings({ registry: REGISTRY }), weight: 1 },
  { arbitrary: arbSimSettings({ registry: REGISTRY }).filter(generatesEveryKind), weight: 1 },
);

describe("Feature: network-topology, Property 8: The Inventory_Service skips no generated network item", () => {
  it("keeps every generated Network_Port, Virtual_Interface, Network_Cable, Virtual_Link, and Network_Representation membership", () => {
    const seen = { ports: 0, interfaces: 0, cables: 0, virtualLinks: 0, representations: 0 };
    fc.assert(
      fc.property(ARB_CASE, (c) => {
        const { connectionId, world, result } = normalizeWorld(c);

        const generatedComponents = world.components.filter(({ kind }) =>
          COMPONENT_KINDS.has(kind),
        );
        const representing = !c.capabilityRemovals.includes(NETWORK_FEATURES.virtualSwitches);
        const generatedCables = world.links.filter(
          ({ kind }) =>
            LINK_KINDS.has(kind) && (representing || kind !== NETWORK_KINDS.virtualLink),
        );
        // The Network_Representation memberships: each Switch's group entities are its Network.
        // Without the virtual switches feature in the Capability_Set the Simulated_Adapter reports
        // no such membership and no Virtual_Link (hall-model Req 9.10), which is no skip.
        const representations = world.entities.flatMap((entity) =>
          representing && entity.kind === NETWORK_KINDS.switch
            ? (entity.groupEntities ?? []).map((network) => ({
                member: entityKey(connectionId, entity.providerId),
                group: entityKey(connectionId, network),
              }))
            : [],
        );
        if (generatedCables.some(({ kind }) => kind === NETWORK_KINDS.virtualLink)) {
          seen.virtualLinks += 1;
        }
        if (representations.length > 0) {
          seen.representations += 1;
        }
        if (generatedComponents.some(({ kind }) => kind === NETWORK_KINDS.networkPort)) {
          seen.ports += 1;
        }
        if (generatedComponents.some(({ kind }) => kind === NETWORK_KINDS.virtualInterface)) {
          seen.interfaces += 1;
        }
        if (generatedCables.some(({ kind }) => kind === NETWORK_KINDS.networkCable)) {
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
          expect(linkKeys.has(key), `${cable.kind} ${key} is in the Inventory`).toBe(true);
        }
        const entities = new Map(result.inventory.entities.map((entity) => [entity.key, entity]));
        for (const { member, group } of representations) {
          expect(
            entities.get(member)?.groupEntities ?? [],
            `Network_Representation of ${member} in ${group} is kept`,
          ).toContain(group);
        }
        const representationMembers = new Set<ItemKey>(representations.map(({ member }) => member));
        // Each generated item has its own key, so none is skipped as a duplicate of another.
        expect(generatedKeys.size).toBe(generatedComponents.length + generatedCables.length);

        const skipped = result.problems.filter(
          (problem) =>
            (problem.kind === "component-skipped" && generatedKeys.has(problem.componentKey)) ||
            (problem.kind === "link-skipped" && generatedKeys.has(problem.linkKey)) ||
            (problem.kind === "duplicate-provider-id-skipped" && generatedKeys.has(problem.key)) ||
            (problem.kind === "membership-skipped" && representationMembers.has(problem.memberKey)),
        );
        expect(skipped).toEqual([]);
      }),
      { numRuns: NUM_RUNS },
    );
    // The property is not vacuous: many cases generate each kind and the memberships.
    expect(seen.ports).toBeGreaterThan(NUM_RUNS / 10);
    expect(seen.interfaces).toBeGreaterThan(NUM_RUNS / 10);
    expect(seen.cables).toBeGreaterThan(NUM_RUNS / 10);
    expect(seen.virtualLinks).toBeGreaterThan(NUM_RUNS / 10);
    expect(seen.representations).toBeGreaterThan(NUM_RUNS / 10);
  });
});
