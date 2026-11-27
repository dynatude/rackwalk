// Sanity checks of the test-only fixture Extension (task 3.5): its declaration holds the parts that
// later tests rely on, and its generator gives the same items for the same seed.
import {
  type AssociationKindDecl,
  COMPUTE_KINDS,
  type ComputeEntity,
  type ComputeItems,
  type KindName,
  type PairAssociationKindDecl,
  type ProviderId,
  type RandomSource,
  type RawExtensionItems,
  type SimulationGenerator,
} from "@rackwalk/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FIXTURE_APPLIANCE_RESOURCE_TYPE,
  FIXTURE_AWS_COVERED_FEATURES,
  FIXTURE_AWS_UNCOVERED_FEATURES,
  FIXTURE_COUNT_RANGES,
  FIXTURE_EXTENSION_NAME,
  FIXTURE_FEATURES,
  FIXTURE_HEALTH_RULES,
  FIXTURE_KINDS,
  FIXTURE_OPERATIONS,
  FIXTURE_RESOURCE_TYPES,
  FIXTURE_SCALE_COUNTS,
  FIXTURE_SETTINGS,
  type FixtureCountName,
  fixtureDeclaration,
  fixtureExtension,
  SCALE_TARGET,
} from "./support/fixture-extension.js";

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/**
 * A small seeded random source for this test only (mulberry32, with FNV-1a for fork labels). The
 * Simulated_Adapter's source over `pure-rand` arrives with task 10.1; the fixture only needs the
 * contract's interface. A fork depends only on the seed and the label.
 */
function seededRandom(seed: number): RandomSource {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    fraction: next,
    integer: (min, max) => min + Math.floor(next() * (max - min + 1)),
    fork: (label) => {
      let hash = (0x811c9dc5 ^ seed) >>> 0;
      for (const char of label) {
        hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0;
      }
      return seededRandom(hash);
    },
  };
}

function find<T extends { name: KindName }>(items: readonly T[], name: KindName): T {
  const item = items.find((candidate) => candidate.name === name);
  if (item === undefined) {
    throw new Error(`the fixture declares no ${name}`);
  }
  return item;
}

function isPair(kind: AssociationKindDecl): kind is PairAssociationKindDecl {
  return kind.holderKinds !== undefined;
}

function generatorOf(): SimulationGenerator {
  const generator = fixtureExtension.simulation;
  if (generator === undefined) {
    throw new Error("the fixture has no simulation generator");
  }
  return generator;
}

function host(providerId: string, region: string, zone: string): ComputeEntity {
  return { providerId, kind: COMPUTE_KINDS.host, name: providerId, region, availabilityZone: zone };
}

function vm(providerId: string, region: string, zone: string, hostId: ProviderId): ComputeEntity {
  const pairAssociations: Record<KindName, ProviderId[]> = {};
  pairAssociations[COMPUTE_KINDS.hostingAssociation] = [hostId];
  return {
    providerId,
    kind: COMPUTE_KINDS.vm,
    name: providerId,
    region,
    availabilityZone: zone,
    pairAssociations,
  };
}

// Two Regions: region-a with 2 Hosts and 2 VMs in 2 zones, region-b with 1 Host and 2 VMs.
const compute: ComputeItems = {
  regions: [{ name: "region-a" }, { name: "region-b" }],
  availabilityZones: [
    { name: "region-a-1", region: "region-a" },
    { name: "region-a-2", region: "region-a" },
    { name: "region-b-1", region: "region-b" },
  ],
  entities: [
    host("host-a1", "region-a", "region-a-1"),
    host("host-a2", "region-a", "region-a-2"),
    host("host-b1", "region-b", "region-b-1"),
    vm("vm-a1", "region-a", "region-a-1", "host-a1"),
    vm("vm-a2", "region-a", "region-a-2", "host-a2"),
    vm("vm-b1", "region-b", "region-b-1", "host-b1"),
    vm("vm-b2", "region-b", "region-b-1", "host-b1"),
  ],
};

const SMALL_COUNTS: Record<FixtureCountName, number> = {
  appliancesPerRegion: 3,
  resourcesPerRegion: 5,
  segmentsPerRegion: 2,
  portsPerHost: 2,
  portsPerAppliance: 2,
  interfacesPerVm: 2,
  cablesPerRegion: 3,
  membershipsPerRegion: 7,
  dependenciesPerAppliance: 2,
  dependenciesPerVm: 1,
};

function generate(seed: number): RawExtensionItems {
  return generatorOf().generate({ compute, counts: SMALL_COUNTS, random: seededRandom(seed) });
}

// ---------------------------------------------------------------------------------------------
// The declaration
// ---------------------------------------------------------------------------------------------

describe("fixture Extension declaration", () => {
  const decl = fixtureDeclaration;

  it("is named, disabled by default, and data only", () => {
    expect(decl.name).toBe(FIXTURE_EXTENSION_NAME);
    expect(decl.enabledByDefault).toBe(false);
    expect(JSON.parse(JSON.stringify(decl))).toEqual(decl);
  });

  it("places height-2 Equipment in a Rack_Kind that stands first", () => {
    const unit = find(decl.equipmentKinds, FIXTURE_KINDS.applianceUnit);
    expect(unit.entityKind).toBe(FIXTURE_KINDS.appliance);
    expect(unit.height).toBe(2);
    expect(unit.rackKinds).toEqual([FIXTURE_KINDS.applianceRack]);
    expect(find(decl.rackKinds, FIXTURE_KINDS.applianceRack).position).toBe("first");
  });

  it("declares a fallback kind whose opted-out Equipment goes in the Rows of Availability_Zones", () => {
    expect(decl.fallbackKind).toBe(FIXTURE_KINDS.resource);
    const unit = find(decl.equipmentKinds, FIXTURE_KINDS.resourceUnit);
    expect(unit.entityKind).toBe(FIXTURE_KINDS.resource);
    expect(unit.noDataOptOut).toBe(true);
    expect(unit.rowPlacement).toBe("rows-of-availability-zones");
    const rack = find(decl.rackKinds, FIXTURE_KINDS.resourceRack);
    expect(rack.equipmentKinds).toEqual([FIXTURE_KINDS.resourceUnit]);
    expect(rack.position).toBeUndefined();
  });

  it("declares a counted rear Component_Kind and an uncounted front one on Compute Equipment", () => {
    const port = find(decl.componentKinds, FIXTURE_KINDS.port);
    expect(port.panelFace).toBe("rear");
    expect(port.equipmentKinds).toEqual([COMPUTE_KINDS.hostServer, FIXTURE_KINDS.applianceUnit]);
    expect(port.countsTowardEquipment).toBe(true);
    expect(port.noDataOptOut).toBe(true);

    const nic = find(decl.componentKinds, FIXTURE_KINDS.interface);
    expect(nic.panelFace).toBe("front");
    expect(nic.equipmentKinds).toEqual([COMPUTE_KINDS.vmServer]);
    expect(nic.countsTowardEquipment).toBe(false);
  });

  it("declares a Link_Kind between rear Components and both forms of Association_Kind", () => {
    expect(find(decl.linkKinds, FIXTURE_KINDS.cable).componentKinds).toEqual([FIXTURE_KINDS.port]);

    const membership = find(decl.associationKinds, FIXTURE_KINDS.segmentMembership);
    expect(membership.membershipGroupEntityKind).toBe(FIXTURE_KINDS.segment);
    expect(membership.memberKinds).toContain(FIXTURE_KINDS.port);
    expect(decl.equipmentKinds.some((unit) => unit.entityKind === FIXTURE_KINDS.segment)).toBe(
      false,
    );

    const pair = find(decl.associationKinds, FIXTURE_KINDS.dependency);
    if (!isPair(pair)) {
      throw new Error("Fixture_Dependency is not a pair Association_Kind");
    }
    expect(pair.holderKinds).toEqual(
      expect.arrayContaining([FIXTURE_KINDS.applianceUnit, COMPUTE_KINDS.vmServer]),
    );
    expect(pair.otherEndKinds).toEqual(
      expect.arrayContaining([
        FIXTURE_KINDS.applianceUnit,
        FIXTURE_KINDS.resourceUnit,
        COMPUTE_KINDS.hostServer,
        COMPUTE_KINDS.vmServer,
      ]),
    );
    expect(pair.feature).toBe(FIXTURE_FEATURES.dependencies);
    const feature = decl.capabilityFeatures.find((candidate) => candidate.id === pair.feature);
    expect(feature?.kinds).toContain(FIXTURE_KINDS.dependency);
  });

  it("declares derived health inputs for the Link_Kind, the rear Component_Kind, and two entity kinds", () => {
    expect(find(decl.linkKinds, FIXTURE_KINDS.cable).healthInputs).toEqual({
      connectedComponents: true,
    });
    // No membership Association_Kind is among them (Req 9.37): the Fixture_Segment takes its
    // members' Health_Signals instead, and the pair Association_Kind Fixture_Dependency relates a
    // Fixture_Port to the Fixture_Interfaces that name it.
    expect(find(decl.componentKinds, FIXTURE_KINDS.port).healthInputs).toEqual({
      linkKinds: [FIXTURE_KINDS.cable],
      associationKinds: [FIXTURE_KINDS.dependency],
    });
    expect(find(decl.entityKinds, FIXTURE_KINDS.appliance).healthInputs).toEqual({
      componentKinds: [FIXTURE_KINDS.port],
      linkKinds: [FIXTURE_KINDS.cable],
      associationKinds: [FIXTURE_KINDS.dependency],
    });
    expect(find(decl.entityKinds, FIXTURE_KINDS.segment).healthInputs).toEqual({ members: true });
  });

  it("marks fields for display and as search fields", () => {
    const fields = [
      ...decl.entityKinds.flatMap((kind) => kind.fields),
      ...decl.componentKinds.flatMap((kind) => kind.fields),
      ...decl.linkKinds.flatMap((kind) => kind.fields),
    ];
    expect(fields.some((field) => field.forDisplay === true)).toBe(true);
    expect(fields.some((field) => field.searchField === true)).toBe(true);
  });

  it("names a declared setting in a default Health_Rule, and only conditions that the module holds", () => {
    const setting = decl.settings.find(
      (candidate) => candidate.name === FIXTURE_SETTINGS.errorThresholdPercent,
    );
    expect(setting).toEqual({ name: "errorThresholdPercent", min: 0, max: 100, default: 1 });
    const rule = decl.healthRules.find(
      (candidate) => candidate.id === FIXTURE_HEALTH_RULES.portErrors,
    );
    expect(rule?.settings).toEqual([FIXTURE_SETTINGS.errorThresholdPercent]);
    for (const healthRule of decl.healthRules) {
      expect(fixtureExtension.conditions).toHaveProperty(healthRule.condition);
    }
  });

  it("gives the port-error rule the bound setting value", () => {
    const portErrors = fixtureExtension.conditions.portErrorsAboveThreshold;
    const input = (errorRate: number, threshold: number) => ({
      own: { linkState: "up", errorRate },
      fields: {},
      related: [],
      settings: { [FIXTURE_SETTINGS.errorThresholdPercent]: threshold },
    });
    expect(portErrors?.(input(5, 1))).toBe(true);
    expect(portErrors?.(input(5, 10))).toBe(false);
  });

  it("declares a disruptive Operation with a validity table, a pending value, a feature, and a data change", () => {
    const [operation] = decl.operations;
    expect(decl.operations).toHaveLength(1);
    expect(operation).toMatchObject({
      name: FIXTURE_OPERATIONS.isolate,
      targetKind: FIXTURE_KINDS.interface,
      validity: { stateField: "connection", validFrom: ["connected"], expectedResult: "isolated" },
      pendingValue: "pending",
      feature: FIXTURE_FEATURES.isolate,
      disruptive: true,
    });
    const feature = decl.capabilityFeatures.find(
      (candidate) => candidate.id === operation?.feature,
    );
    expect(feature?.operations).toEqual([FIXTURE_OPERATIONS.isolate]);

    const [change] = generatorOf().operationChanges;
    expect(change?.operation).toBe(FIXTURE_OPERATIONS.isolate);
    expect(
      change?.apply({
        providerId: "nic",
        kind: FIXTURE_KINDS.interface,
        fields: { connection: "connected" },
        healthSignals: [],
      }),
    ).toEqual({ fields: { connection: "isolated" } });
  });

  it("declares Degraded and Critical fault values for every kind with Health_Signals", () => {
    const faults = decl.simulation?.faults ?? [];
    const signalKinds = [...decl.entityKinds, ...decl.componentKinds, ...decl.linkKinds].filter(
      (kind) => kind.healthSignals.length > 0,
    );
    for (const kind of signalKinds) {
      const fault = faults.find((candidate) => candidate.kind === kind.name);
      expect(fault?.degraded, kind.name).toBeDefined();
      expect(fault?.critical, kind.name).toBeDefined();
    }
  });

  it("declares count ranges that reach the scale target in one Data_Hall", () => {
    const counts = decl.simulation?.counts ?? [];
    expect(counts.map((count) => count.name).sort()).toEqual(
      Object.keys(FIXTURE_COUNT_RANGES).sort(),
    );
    for (const count of counts) {
      const scale = FIXTURE_SCALE_COUNTS[count.name as FixtureCountName];
      expect(scale, count.name).toBeGreaterThanOrEqual(count.min);
      expect(scale, count.name).toBeLessThanOrEqual(count.max);
      expect(count.default, count.name).toBeGreaterThanOrEqual(count.min);
      expect(count.default, count.name).toBeLessThanOrEqual(count.max);
    }

    const scale = FIXTURE_SCALE_COUNTS;
    const ports =
      SCALE_TARGET.hosts * scale.portsPerHost + scale.appliancesPerRegion * scale.portsPerAppliance;
    const components = ports + SCALE_TARGET.vms * scale.interfacesPerVm;
    expect(scale.appliancesPerRegion + scale.resourcesPerRegion).toBe(
      SCALE_TARGET.extensionEquipment,
    );
    expect(scale.segmentsPerRegion).toBe(SCALE_TARGET.entitiesWithoutEquipment);
    expect(components).toBe(SCALE_TARGET.components);
    expect(scale.cablesPerRegion).toBe(SCALE_TARGET.links);
    expect(scale.cablesPerRegion).toBeLessThanOrEqual(Math.floor(ports / 2));
    expect(scale.membershipsPerRegion).toBe(SCALE_TARGET.memberships);
    expect(scale.membershipsPerRegion).toBeLessThanOrEqual(components * scale.segmentsPerRegion);
  });

  it("has a fake aws Provider_Support that covers only some features", () => {
    const support = fixtureExtension.providerSupports.aws;
    const readKinds = new Set(support?.readers.flatMap((reader) => reader.kinds));
    const operations = new Set(support?.operations.map((operation) => operation.operation));
    const covered = decl.capabilityFeatures
      .filter(
        (feature) =>
          feature.kinds.every((kind) => readKinds.has(kind)) &&
          feature.operations.every((operation) => operations.has(operation)),
      )
      .map((feature) => feature.id);
    expect(covered.sort()).toEqual([...FIXTURE_AWS_COVERED_FEATURES].sort());
    expect([...covered, ...FIXTURE_AWS_UNCOVERED_FEATURES].sort()).toEqual(
      decl.capabilityFeatures.map((feature) => feature.id).sort(),
    );
    expect(FIXTURE_AWS_UNCOVERED_FEATURES.length).toBeGreaterThan(0);
    expect(fixtureExtension.providerSupports.azure).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------
// The generator
// ---------------------------------------------------------------------------------------------

describe("fixture Extension simulation generator", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("gives identical items for the same seed and other items for another seed", () => {
    expect(generate(42)).toEqual(generate(42));
    expect(generate(42)).not.toEqual(generate(43));
  });

  it("draws nothing from Math.random", () => {
    const mathRandom = vi.spyOn(Math, "random");
    generate(7);
    expect(mathRandom).not.toHaveBeenCalled();
  });

  it("generates the configured counts with valid references", () => {
    const items = generate(42);
    const entities = items.entities ?? [];
    const components = items.components ?? [];
    const links = items.links ?? [];
    const fallbackResources = items.fallbackResources ?? [];
    const ofKind = <T extends { kind: KindName }>(list: readonly T[], kind: KindName) =>
      list.filter((item) => item.kind === kind);

    const appliances = ofKind(entities, FIXTURE_KINDS.appliance);
    const segments = ofKind(entities, FIXTURE_KINDS.segment);
    const ports = ofKind(components, FIXTURE_KINDS.port);
    const interfaces = ofKind(components, FIXTURE_KINDS.interface);
    expect(appliances).toHaveLength(2 * 3);
    expect(segments).toHaveLength(2 * 2);
    expect(ports).toHaveLength(3 * 2 + 6 * 2);
    expect(interfaces).toHaveLength(4 * 2);
    expect(links).toHaveLength(2 * 3);

    // Provider identifiers are unique within the Cloud_Connection; the fallback-kind resources
    // also list each appliance, under the appliance type, for the classifier to leave out.
    const resources = fallbackResources.filter(
      (resource) => resource.providerType !== FIXTURE_APPLIANCE_RESOURCE_TYPE,
    );
    const listedAppliances = fallbackResources.filter(
      (resource) => resource.providerType === FIXTURE_APPLIANCE_RESOURCE_TYPE,
    );
    expect(resources).toHaveLength(2 * 5);
    for (const resource of resources) {
      expect(FIXTURE_RESOURCE_TYPES).toContain(resource.providerType);
    }
    expect(listedAppliances.map((resource) => resource.providerId)).toEqual(
      appliances.map((appliance) => appliance.providerId),
    );
    const ids = [...compute.entities, ...entities, ...components, ...links, ...resources].map(
      (item) => item.providerId,
    );
    expect(new Set(ids).size).toBe(ids.length);

    // Each Component belongs to a Host, an appliance, or a VM; each Link joins two Fixture_Ports
    // of one Region; each membership names a Fixture_Segment of the member's Region.
    const regionOf = new Map(
      [...compute.entities, ...entities].map((entity): [ProviderId, string] => [
        entity.providerId,
        entity.region,
      ]),
    );
    const componentRegion = new Map(
      components.map((component): [ProviderId, string | undefined] => [
        component.providerId,
        regionOf.get(component.entityProviderId),
      ]),
    );
    expect([...componentRegion.values()]).not.toContain(undefined);
    const portIds = new Set(ports.map((port) => port.providerId));
    for (const link of links) {
      const [a, b] = link.endpoints;
      expect(a).not.toBe(b);
      expect(portIds.has(a) && portIds.has(b)).toBe(true);
      expect(componentRegion.get(a)).toBe(componentRegion.get(b));
    }
    const segmentRegion = new Map(
      segments.map((segment): [ProviderId, string] => [segment.providerId, segment.region]),
    );
    const memberships = components.flatMap((component) =>
      (component.groupEntities ?? []).map((group) => ({ component, group })),
    );
    expect(memberships).toHaveLength(2 * 7);
    for (const { component, group } of memberships) {
      expect(segmentRegion.get(group)).toBe(componentRegion.get(component.providerId));
    }

    // Fixture_Dependency relationships sit on the appliances and, for VMs, in computeRelationships.
    const knownIds = new Set(ids);
    for (const appliance of appliances) {
      const otherEnds = appliance.pairAssociations?.[FIXTURE_KINDS.dependency] ?? [];
      expect(otherEnds).toHaveLength(2);
      expect(otherEnds).not.toContain(appliance.providerId);
      expect(otherEnds.every((id) => knownIds.has(id))).toBe(true);
    }
    const vmIds = compute.entities
      .filter((entity) => entity.kind === COMPUTE_KINDS.vm)
      .map((entity) => entity.providerId);
    const relationships = items.computeRelationships ?? [];
    expect(relationships.map((relationship) => relationship.providerId)).toEqual(vmIds);
    for (const relationship of relationships) {
      const otherEnds = relationship.pairAssociations?.[FIXTURE_KINDS.dependency] ?? [];
      expect(otherEnds).toHaveLength(1);
      expect(otherEnds).not.toContain(relationship.providerId);
      expect(otherEnds.every((id) => knownIds.has(id))).toBe(true);
    }
  });
});
