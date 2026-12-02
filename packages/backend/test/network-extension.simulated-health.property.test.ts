// Feature: network-topology, Property 9: A faultless simulated network is Healthy.
// For all simulation counts within their ranges with a Fault_Rate, Read_Failure_Percentage, and
// Rate_Limit_Rate of 0 and no Authentication_Failure_Period, all random seeds, and all sequences of
// simulated Connect_Interface and Disconnect_Interface Operations, with no configured Health_Rule
// for the Network_Extension's kinds, the Health_Aggregator assigns Healthy to every generated
// Switch, Network_Port, Virtual_Interface, Network_Cable, and Virtual_Link, to every generated
// Network that has at least one member, and to every generated subnet and virtual network.
//
// **Validates: Requirements 11.23**
//
// The cases come from `arbSimSettings` with a registry of the Compute and Network modules, so the
// Regions, Availability_Zones, Hosts, VMs, the hide-Hosts setting, the Capability_Set removals, the
// seed, and the Network_Extension's simulation counts are generated; the Fault_Rate,
// Read_Failure_Percentage, and Rate_Limit_Rate are set to 0 and the Authentication_Failure_Period
// is left out. Half the cases also get at least one Region, Availability_Zone, Host, and VM, the
// Hosts shown, and no Capability_Set removals (`withNetwork`). The world comes from the real
// `generateWorld`. A generated sequence of
// Connect_Interface and Disconnect_Interface Operations, each on a Virtual_Interface of the world
// chosen by index, is applied through the `operationChanges` of the registry's simulation
// definitions as the Simulated_Adapter applies a completed simulated Operation
// (`applyItemChange`: the change's fields merged into the target's, its Health_Signals in place of
// the target's), followed by each of its `applyRelated` changes to the item that the world reports
// under the change's provider identifier (the access port of the Virtual_Switch). The world is then reported as the SimulatedAdapter's full read reports it and goes
// through the real `normalize`, `mapLayout`, and `computeHealth` with no configured Health_Rule.
import type {
  Inventory,
  ItemKey,
  KindName,
  OperationName,
  RawEntity,
  RawInventory,
  SimulatedItemChange,
  SimulatedOperationChange,
  SimulatedSettingsConfig,
} from "@rackwalk/contract";
import { NETWORK_STATE } from "@rackwalk/contract";
import {
  NETWORK_FEATURES,
  NETWORK_FIELDS,
  NETWORK_KINDS,
  NETWORK_OPERATIONS,
  networkExtension,
} from "@rackwalk/extension-network";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { simulatedCapabilitySet } from "../src/adapters/simulated/capabilities.js";
import { generateWorld, type SimWorld } from "../src/adapters/simulated/generate.js";
import { computeExtension } from "../src/extensions/compute.js";
import { buildExtensionRegistry } from "../src/extensions/registry.js";
import { computeHealth } from "../src/health/compute-health.js";
import { normalize } from "../src/inventory/normalize.js";
import { mapLayout } from "../src/layout/map-layout.js";
import { arbLayoutOptions, emptyLayout } from "./support/arb/layout.js";
import { arbSimSettings, type SimSettingsCase, simSettingsOf } from "./support/arb/sim-settings.js";

const NUM_RUNS = 100;
const REFRESH_INTERVAL_MS = 30_000;
const MAX_OPERATIONS = 12;

const built = buildExtensionRegistry({}, [computeExtension, networkExtension]);
if (!built.ok) {
  throw new Error(built.faults.map((fault) => fault.message).join("\n"));
}
const REGISTRY = built.registry;

/** The simulated change of each Operation, collected as the Simulated_Adapter collects them. */
const CHANGES: ReadonlyMap<OperationName, SimulatedOperationChange> = new Map(
  REGISTRY.declarations
    .flatMap((resolved) => resolved.module.simulation?.operationChanges ?? [])
    .map((change) => [change.operation, change]),
);

/** The kinds whose every generated item must be Healthy. */
const ITEM_KINDS: ReadonlySet<KindName> = new Set([
  NETWORK_KINDS.switch,
  NETWORK_KINDS.networkPort,
  NETWORK_KINDS.virtualInterface,
  NETWORK_KINDS.networkCable,
  NETWORK_KINDS.virtualLink,
]);

/** The kinds of Network that must be Healthy with or without members. */
const ALWAYS_HEALTHY_NETWORK_KINDS: ReadonlySet<unknown> = new Set([
  NETWORK_STATE.networkKind.subnet,
  NETWORK_STATE.networkKind.virtualNetwork,
]);

/** The case without faults, read failures, rate limits, or an Authentication_Failure_Period. */
function faultless(c: SimSettingsCase): SimSettingsCase {
  const { authenticationFailurePeriod: _period, ...rest } = c.simulatedConfig;
  const simulated: SimulatedSettingsConfig = {
    ...rest,
    faultRate: 0,
    readFailurePercentage: 0,
    rateLimitRate: 0,
  };
  return {
    ...c,
    simulatedConfig: simulated,
    connectionConfig: { ...c.connectionConfig, simulated },
    settings: simSettingsOf(simulated),
  };
}

/**
 * The case with at least one Region, Availability_Zone, Host, and VM, the Hosts shown, and no
 * Capability_Set removals. `arbSimSettings` allows 0 of each count and removes features half the
 * time, so only about one case in six holds Virtual_Interfaces; half the cases go through this map
 * so that the non-vacuity counts below lie well above their threshold in every run.
 */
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

interface InterfaceOperation {
  readonly operation: OperationName;
  /** Chooses the Virtual_Interface: taken modulo the number of the world's Virtual_Interfaces. */
  readonly target: number;
}

const arbOperations: fc.Arbitrary<InterfaceOperation[]> = fc.array(
  fc.record({
    operation: fc.constantFrom(NETWORK_OPERATIONS.connect, NETWORK_OPERATIONS.disconnect),
    target: fc.nat(),
  }),
  { maxLength: MAX_OPERATIONS },
);

const arbCase = fc.record({
  sim: fc
    .tuple(arbSimSettings({ registry: REGISTRY }), fc.boolean())
    .map(([c, network]) => faultless(network ? withNetwork(c) : c)),
  options: arbLayoutOptions(REGISTRY),
  operations: arbOperations,
});

/**
 * The world after the Operations, each applied to its Virtual_Interface as the Simulated_Adapter
 * applies a completed simulated Operation: fields merged, Health_Signals replaced.
 */
function afterOperations(world: SimWorld, operations: readonly InterfaceOperation[]): SimWorld {
  const components = [...world.components];
  const interfaces = components.flatMap((component, index) =>
    component.kind === NETWORK_KINDS.virtualInterface ? [index] : [],
  );
  if (interfaces.length === 0) {
    return world;
  }
  for (const { operation, target } of operations) {
    const index = interfaces[target % interfaces.length];
    const change = CHANGES.get(operation);
    if (index === undefined || change === undefined) {
      throw new Error(`No Virtual_Interface or no simulated change for ${operation}`);
    }
    const item = components[index];
    if (item === undefined) {
      throw new Error(`No component at ${index}`);
    }
    const applied = change.apply({
      providerId: item.providerId,
      kind: item.kind,
      fields: { ...item.fields },
      healthSignals: [...item.healthSignals],
    });
    const changed = merged(item, applied);
    components[index] = changed;
    for (const { providerId, ...related } of change.applyRelated?.({
      providerId: changed.providerId,
      kind: changed.kind,
      fields: { ...changed.fields },
      healthSignals: [...changed.healthSignals],
    }) ?? []) {
      // An item that the world does not report is skipped, as the Simulated_Adapter skips it.
      const relatedIndex = components.findIndex((c) => c.providerId === providerId);
      const relatedItem = components[relatedIndex];
      if (relatedItem !== undefined) {
        components[relatedIndex] = merged(relatedItem, related);
        seenRelated.count += 1;
      }
    }
  }
  return { ...world, components };
}

/** Counts the related changes applied, so that the property is not vacuous for them. */
const seenRelated = { count: 0 };

/** The item with the change applied: fields merged, Health_Signals replaced. */
function merged<T extends SimWorld["components"][number]>(item: T, change: SimulatedItemChange): T {
  return {
    ...item,
    ...(change.fields === undefined ? {} : { fields: { ...item.fields, ...change.fields } }),
    ...(change.healthSignals === undefined ? {} : { healthSignals: [...change.healthSignals] }),
  };
}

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

function inventoryOf(c: SimSettingsCase, operations: readonly InterfaceOperation[]): Inventory {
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
  return normalize({
    raw: fullReadOf(afterOperations(world, operations)),
    topology: [],
    registry: c.registry,
    capabilitySet,
    connectionId,
    receivedAt: c.loadedAt,
  }).inventory;
}

/** The keys of the group entities that at least one Hall_Item of the Inventory is a member of. */
function groupsWithMembers(inventory: Inventory): Set<ItemKey> {
  const groups = new Set<ItemKey>();
  for (const item of [...inventory.entities, ...inventory.components, ...inventory.links]) {
    for (const group of item.groupEntities ?? []) {
      groups.add(group);
    }
  }
  return groups;
}

describe("Feature: network-topology, Property 9: A faultless simulated network is Healthy", () => {
  it("rates every generated Switch, Network_Port, Virtual_Interface, Network_Cable, Virtual_Link, Network with a member, subnet, and virtual network Healthy", () => {
    const seen = {
      switches: 0,
      ports: 0,
      cables: 0,
      virtualLinks: 0,
      networks: 0,
      memberlessSubnetsOrVnets: 0,
      disconnected: 0,
    };
    seenRelated.count = 0;
    fc.assert(
      fc.property(arbCase, ({ sim: c, options, operations }) => {
        expect(c.settings.faultRate ?? 0).toBe(0);
        expect(c.settings.authenticationFailurePeriod).toBeUndefined();
        const inventory = inventoryOf(c, operations);
        const { layout } = mapLayout({
          inventory,
          layoutDefinitions: [],
          previousLayout: emptyLayout(),
          options,
          declarations: c.registry.declarations,
          hostsAbsent: false,
        });
        const health = computeHealth({
          inventory,
          layout,
          configuredRules: [],
          declarations: c.registry.declarations,
          now: c.loadedAt,
          refreshIntervalMs: REFRESH_INTERVAL_MS,
        });

        const withMembers = groupsWithMembers(inventory);
        // A subnet or virtual network is Healthy without Virtual_Interfaces because its
        // Virtual_Switch is an input (hall-model Req 4.20, decisions item 54). A Cloud_Connection
        // whose Capability_Set removes the virtual switches feature has no Virtual_Switch, so such
        // a Network has no input and is Unknown (hall-model Req 4); only its members count then.
        const virtualSwitches = !c.capabilityRemovals.includes(NETWORK_FEATURES.virtualSwitches);
        const networks = inventory.entities.filter(
          ({ kind, key, fields }) =>
            kind === NETWORK_KINDS.network &&
            (withMembers.has(key) ||
              (virtualSwitches &&
                ALWAYS_HEALTHY_NETWORK_KINDS.has(fields[NETWORK_FIELDS.networkKind]))),
        );
        const items = [
          ...inventory.entities.filter(({ kind }) => ITEM_KINDS.has(kind)),
          ...inventory.components.filter(({ kind }) => ITEM_KINDS.has(kind)),
          ...inventory.links.filter(({ kind }) => ITEM_KINDS.has(kind)),
          ...networks,
        ];
        for (const item of items) {
          const entry = health.items.get(item.key);
          expect(entry?.state, `${item.kind} ${item.key}: ${JSON.stringify(entry)}`).toBe(
            "Healthy",
          );
        }

        if (items.some(({ kind }) => kind === NETWORK_KINDS.switch)) {
          seen.switches += 1;
        }
        if (items.some(({ kind }) => kind === NETWORK_KINDS.networkPort)) {
          seen.ports += 1;
        }
        if (items.some(({ kind }) => kind === NETWORK_KINDS.networkCable)) {
          seen.cables += 1;
        }
        if (networks.length > 0) {
          seen.networks += 1;
        }
        if (items.some(({ kind }) => kind === NETWORK_KINDS.virtualLink)) {
          seen.virtualLinks += 1;
        }
        // A subnet or virtual network without Network_Membership members (no Virtual_Interface or
        // Network_Port lists it); its Virtual_Switch, a member through Network_Representation, is
        // its only input (decisions item 54).
        const withComponentMembers = groupsWithMembers({ ...inventory, entities: [], links: [] });
        if (
          networks.some(
            ({ key, fields }) =>
              !withComponentMembers.has(key) &&
              ALWAYS_HEALTHY_NETWORK_KINDS.has(fields[NETWORK_FIELDS.networkKind]),
          )
        ) {
          seen.memberlessSubnetsOrVnets += 1;
        }
        if (
          inventory.components.some(
            (component) =>
              component.kind === NETWORK_KINDS.virtualInterface &&
              component.fields.connectionState === "Disconnected",
          )
        ) {
          seen.disconnected += 1;
        }
      }),
      { numRuns: NUM_RUNS },
    );
    // The property is not vacuous: many cases generate each kind, and Disconnected interfaces.
    expect(seen.switches).toBeGreaterThan(NUM_RUNS / 10);
    expect(seen.ports).toBeGreaterThan(NUM_RUNS / 10);
    expect(seen.cables).toBeGreaterThan(NUM_RUNS / 10);
    expect(seen.networks).toBeGreaterThan(NUM_RUNS / 10);
    expect(seen.disconnected).toBeGreaterThan(NUM_RUNS / 10);
    expect(seen.virtualLinks).toBeGreaterThan(NUM_RUNS / 10);
    expect(seen.memberlessSubnetsOrVnets).toBeGreaterThan(0);
    expect(seenRelated.count).toBeGreaterThan(NUM_RUNS / 10);
  });
});
