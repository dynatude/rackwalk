// Sanity checks of the raw-report and Inventory arbitraries (task 4.4). They check structural facts
// of the generated cases: unique provider identifiers on the valid path, labeled faults with the
// provider identifiers concerned, the cases of design choices 15 and 17 and of the Topology_Definition
// items, and normalized Inventories without recorded structure problems. Property 29 (task 4.5) and
// Property 32 (task 4.7) are not here.
import { COMPUTE_KINDS, type Inventory, type ItemKey, type ProviderId } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  applicableFaultLabels,
  arbInventory,
  arbInventoryRegistry,
  arbRawInventory,
  COMPUTE_REGISTRY,
  EMPTY_REGISTRY,
  FIXTURE_REGISTRY,
  INVENTORY_FAULT_LABELS,
  normalizeConnection,
  type RawConnectionCase,
  type RawInventoryCase,
} from "./support/arb/inventory.js";

/** Fixed seeds, so that the checks of what occurs across samples do not depend on the run. */
const SAMPLES = { numRuns: 200, seed: 4_404 };

const fixtureCases = fc.sample(arbRawInventory(), SAMPLES);
const anyRegistryCases = fc.sample(
  arbInventoryRegistry.chain((registry) => arbRawInventory({ registry })),
  { ...SAMPLES, seed: 4_405 },
);
const injectedCases = fc.sample(arbRawInventory({ inject: true }), { ...SAMPLES, seed: 4_406 });

function connectionsOf(cases: readonly RawInventoryCase[]): RawConnectionCase[] {
  return cases.flatMap(({ connections }) => connections);
}

/** The provider identifiers of the reported items and of the Topology_Definition items. */
function reportedIds(connection: RawConnectionCase): ProviderId[] {
  const { raw } = connection;
  return [
    ...raw.entities.map(({ providerId }) => providerId),
    ...raw.fallbackResources.map(({ providerId }) => providerId),
    ...raw.components.map(({ providerId }) => providerId),
    ...raw.links.map(({ providerId }) => providerId),
  ];
}

function topologyIds(connection: RawConnectionCase): ProviderId[] {
  return connection.topology.flatMap((item) =>
    item.category === "membership" || connection.superseded.includes(item) ? [] : [item.providerId],
  );
}

function computeCounts(connection: RawConnectionCase): { hosts: number; vms: number } {
  const kinds = connection.raw.entities.map(({ kind }) => kind);
  return {
    hosts: kinds.filter((kind) => kind === COMPUTE_KINDS.host).length,
    vms: kinds.filter((kind) => kind === COMPUTE_KINDS.vm).length,
  };
}

/** The Region of each entity, Component, and Link of a normalized Inventory, by key. */
function regionsByKey(inventory: Inventory): Map<ItemKey, string> {
  const regions = new Map<ItemKey, string>();
  for (const entity of inventory.entities) {
    regions.set(entity.key, entity.region);
  }
  for (const component of inventory.components) {
    const region = regions.get(component.entityKey);
    if (region !== undefined) {
      regions.set(component.key, region);
    }
  }
  for (const link of inventory.links) {
    const region = regions.get(link.endpoints[0]);
    if (region !== undefined) {
      regions.set(link.key, region);
    }
  }
  return regions;
}

describe("arbRawInventory without injected faults", () => {
  it("gives every item a provider identifier unique within its Cloud_Connection", () => {
    for (const connection of connectionsOf([...fixtureCases, ...anyRegistryCases])) {
      const ids = [...reportedIds(connection), ...topologyIds(connection)];
      expect(new Set(ids).size, connection.connectionId).toBe(ids.length);
      expect(connection.faults).toEqual([]);
    }
  });

  it("gives each superseded Topology_Definition item the identifier of a reported item", () => {
    const connections = connectionsOf(fixtureCases);
    for (const connection of connections) {
      const reported = new Set(reportedIds(connection));
      for (const item of connection.superseded) {
        expect(connection.topology).toContain(item);
        if (item.category !== "membership") {
          expect(reported.has(item.providerId)).toBe(true);
        }
      }
    }
    expect(connections.some(({ topology }) => topology.length > 0)).toBe(true);
    expect(connections.some(({ superseded }) => superseded.length > 0)).toBe(true);
  });

  it("holds Cloud_Connections with Hosts and VMs, without Hosts, without VMs, and without either", () => {
    const counts = connectionsOf(fixtureCases).map(computeCounts);
    expect(counts.some(({ hosts, vms }) => hosts > 0 && vms > 0)).toBe(true);
    expect(counts.some(({ hosts, vms }) => hosts === 0 && vms > 0)).toBe(true);
    expect(counts.some(({ hosts, vms }) => hosts > 0 && vms === 0)).toBe(true);
    expect(counts.some(({ hosts, vms }) => hosts === 0 && vms === 0)).toBe(true);
  });

  it("holds entities whose Region or Availability_Zone the report's lists leave out", () => {
    const connections = connectionsOf(fixtureCases);
    const unlisted = connections.map(({ raw }) => {
      const regions = new Set(raw.regions.map(({ name }) => name));
      const zones = new Set(raw.availabilityZones.map(({ name, region }) => `${region}/${name}`));
      const entities = [...raw.entities, ...raw.fallbackResources];
      return {
        region: entities.some(({ region }) => !regions.has(region)),
        zone: entities.some(
          ({ region, availabilityZone }) =>
            availabilityZone !== undefined &&
            availabilityZone !== "none" &&
            !zones.has(`${region}/${availabilityZone}`),
        ),
      };
    });
    expect(unlisted.some(({ region }) => region)).toBe(true);
    expect(unlisted.some(({ zone }) => zone)).toBe(true);
  });

  it("carries incomplete-data records with and without a kind and a Region", () => {
    const reads = connectionsOf(fixtureCases).flatMap(({ raw }) => raw.incompleteReads);
    for (const [kind, region] of [
      [true, true],
      [true, false],
      [false, true],
      [false, false],
    ]) {
      expect(
        reads.some(
          (read) => (read.kind !== undefined) === kind && (read.region !== undefined) === region,
        ),
        `kind ${kind}, Region ${region}`,
      ).toBe(true);
    }
  });
});

describe("arbRawInventory with injected faults", () => {
  const connections = connectionsOf(injectedCases);
  const faults = connections.flatMap(({ faults }) => faults);

  it("labels every fault, names the provider identifiers concerned, and states the records", () => {
    for (const connection of connections) {
      const present = new Set([...reportedIds(connection), ...topologyIds(connection)]);
      for (const fault of connection.faults) {
        expect(INVENTORY_FAULT_LABELS).toContain(fault.label);
        const [first] = fault.providerIds;
        expect(first, fault.label).toBeDefined();
        // The invalid item, the member, or the holder is in the report, though an injected one.
        expect(present.has(first ?? ""), `${fault.label} ${first}`).toBe(true);
        if (fault.label === "undeclared-kind") {
          expect(fault.expectedProblems).toEqual([]);
          expect(fault.undeclaredKind).toBeDefined();
        } else {
          expect(fault.expectedProblems.length, fault.label).toBeGreaterThan(0);
        }
      }
    }
  });

  it("covers every fault label, all of which the fixture registry allows", () => {
    expect(applicableFaultLabels(FIXTURE_REGISTRY)).toEqual(INVENTORY_FAULT_LABELS);
    const seen = new Set(faults.map(({ label }) => label));
    for (const label of INVENTORY_FAULT_LABELS) {
      expect(seen, label).toContain(label);
    }
    expect(connections.some((connection) => connection.faults.length === 0)).toBe(true);
  });

  it("injects only the faults that the registry's kinds allow", () => {
    expect(applicableFaultLabels(COMPUTE_REGISTRY)).toEqual([
      "undeclared-kind",
      "pair-other-end-absent",
      "pair-holder-kind-not-allowed",
      "pair-other-end-kind-not-allowed",
      "pair-more-than-one-other-end",
      "duplicate-provider-id",
    ]);
    expect(applicableFaultLabels(EMPTY_REGISTRY)).toEqual(["undeclared-kind"]);
    for (const { connections: compute } of fc.sample(
      arbRawInventory({ registry: COMPUTE_REGISTRY, inject: true }),
      { numRuns: 50, seed: 4_407 },
    )) {
      for (const { faults: computeFaults } of compute) {
        for (const { label } of computeFaults) {
          expect(applicableFaultLabels(COMPUTE_REGISTRY)).toContain(label);
        }
      }
    }
  });
});

describe("arbInventory", () => {
  const fixtureInventories = fc.sample(arbInventory(), { ...SAMPLES, seed: 4_408 });
  const anyRegistryInventories = fc.sample(
    arbInventoryRegistry.chain((registry) => arbInventory({ registry })),
    { ...SAMPLES, seed: 4_409 },
  );

  it("gives normalized Inventories that normalization records no structure problem for", () => {
    for (const inventoryCase of [...fixtureInventories, ...anyRegistryInventories]) {
      expect(inventoryCase.inventories.length).toBeGreaterThan(0);
      expect(inventoryCase.inventories).toHaveLength(inventoryCase.connections.length);
      for (const { raw, inventory } of inventoryCase.connections) {
        const result = normalizeConnection(inventoryCase.registry, raw);
        expect(result.problems, raw.connectionId).toEqual([]);
        expect(result.inventory).toEqual(inventory);
      }
    }
  });

  it("holds pair relationships across Data_Halls and Cloud_Connections without Hosts or VMs", () => {
    const inventories = fixtureInventories.flatMap(({ inventories: each }) => each);
    const acrossHalls = inventories.some((inventory) => {
      const regions = regionsByKey(inventory);
      return [...inventory.entities, ...inventory.components].some((holder) =>
        Object.values(holder.pairAssociations ?? {}).some((others) =>
          others.some((other) => regions.get(other) !== regions.get(holder.key)),
        ),
      );
    });
    expect(acrossHalls).toBe(true);
    const kinds = (inventory: Inventory) => new Set(inventory.entities.map(({ kind }) => kind));
    expect(
      inventories.some((inventory) => {
        const present = kinds(inventory);
        return !present.has(COMPUTE_KINDS.host) && !present.has(COMPUTE_KINDS.vm);
      }),
    ).toBe(true);
    expect(fixtureInventories.some(({ inventories: each }) => each.length > 1)).toBe(true);
  });
});
