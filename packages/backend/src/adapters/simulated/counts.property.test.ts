// Feature: hall-model, Property 2: Simulated counts and Capability_Set.
// For all Simulated_Adapter settings within their ranges and enabled Extension_Declarations, the
// generated Inventory holds exactly the configured counts of Regions and Availability_Zones,
// exactly the configured counts of Hosts and VMs while the Compute_Extension is enabled and no Host
// and no VM while it is disabled, and, for each Extension with a simulation definition, exactly the
// configured-or-default counts of its kinds; and the Simulated_Adapter's Capability_Set equals the
// features and Operations of the enabled Extensions that have a simulation definition, minus the
// items the Backend_Configuration removes.
//
// **Validates: Requirements 1.5, 1.12, 1.26, 9.34, 9.35**
//
// Cases come from `arbSimSettings` over the registries of `arbSimRegistry` (the Compute_Extension
// with the fixture Extension, the Compute_Extension alone, and no Extension, which is the
// Compute_Extension disabled) and one more registry: the Compute_Extension with the fixture
// Extension stripped of its simulation definition, for the exception of Req 1.12. Each case is
// checked twice: on the `SimWorld` that `generateWorld` returns, and on the full report of a
// `SimulatedAdapter` after `normalize`, which must record no problem. A third test counts, over a
// fixed-seed sample of the same cases, that every situation the property is about occurs, so the
// check is not vacuous and its result does not depend on the run.
//
// The oracle is derived from the settings and the declarations only, never from the generator:
// - Capability_Set (Req 1.12, 1.14, 9.35): Change_Events and, for each enabled declaration with a
//   simulation definition, the identifiers of its `capabilityFeatures` and the features that its
//   Operations and Association_Kinds name, without `hosts` while hide-Hosts is on, minus the
//   removals. It is compared as a set, and every item is Change_Events or a feature of an enabled
//   declaration (9.35). The Operations in it are those that such a declaration assigns to one of
//   its features, through the Operation's `feature` or the feature's `operations`.
// - Regions and Availability_Zones (Req 1.5): the configured counts, whatever else is enabled.
// - Hosts and VMs (Req 1.5, 9.34): Regions × Availability_Zones × the configured count per
//   Availability_Zone while the Compute_Extension is enabled, else none, and no Hosting_Association.
// - Extension counts (Req 1.26): each count is the configured value, else the default of the count
//   declaration in the simulation definition. The fixture's count declarations state what each count
//   counts (fixture-extension.ts, `FIXTURE_COUNT_RANGES`): per Region, per Host, per
//   Fixture_Appliance, or per VM, with the caps stated there (a Fixture_Cable per two Fixture_Ports
//   of the Region, one membership per Component and Fixture_Segment, distinct dependency ends other
//   than the holder). The oracle multiplies them out.
//
// How "exactly the configured counts" meets the Capability_Set removals and hide-Hosts:
// - A Cloud_Adapter reports a kind only where its Capability_Set includes a feature that the kind is
//   assigned to (Req 9.9), so a removed feature removes its items from the report (Req 1.12): the
//   configured count holds for each kind whose feature is in the Capability_Set, and a kind whose
//   features are all absent has no items. Removing `hosts` leaves no Host, removing
//   `virtual-machines` no VM.
// - Hide-Hosts exposes no Host whatever the configured count (Req 1.14); Hosts then count 0, and so
//   do the Fixture_Ports of Hosts, which `portsPerHost` counts per reported Host.
// - Items that depend on removed items are not reported either: a Component of an entity that is
//   not reported, a Link with an end that is not reported, a membership in a group entity whose
//   kind is not reported, and a pair relationship with an end that is not reported. Where every
//   kind that a relationship count spans is reported, the count is exact. Where a removal takes away
//   only some of them, how many relationships remain depends on how the generator spread them over
//   the removed kinds, which no requirement states; the test then checks the declared count as an
//   upper bound, and 0 where the relationship's own feature is removed.
// - Fallback kind (Req 9.29): the fixture lists every Fixture_Appliance among the provider's
//   resources. While Fixture_Appliances are reported they are reported as nothing else, so the
//   fallback kind holds `resourcesPerRegion` per Region; while `fixture-appliances` is removed and
//   `fixture-resources` is not, those listings are reported as nothing else and become entities of
//   the fallback kind too. `excludedResourceTypes` is always empty in these cases.
// - Req 9.34's last clause (virtual machines as entities of the fallback kind while the
//   Compute_Extension is disabled) does not arise: no registry here has a fallback kind without
//   the Compute_Extension, because the fixture declares Components on Host_Server and VM_Server.
//
// Adapter report. The `SimulatedAdapter` is built with the case's settings without the
// Read_Failure_Percentage, the Rate_Limit_Rate, and the Authentication_Failure_Period, and read at
// the load time, so that its first full read succeeds; those settings decide the answers to reads,
// not what the Inventory holds.
import {
  CHANGE_EVENTS_FEATURE,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ConnectionId,
  type FeatureId,
  type Inventory,
  type KindName,
  type OperationName,
  type RawFallbackResource,
  type SimSettings,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbSimRegistry,
  arbSimSettings,
  type SimSettingsCase,
} from "../../../test/support/arb/sim-settings.js";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_FEATURES,
  FIXTURE_KINDS,
  fixtureDeclaration,
  fixtureExtension,
} from "../../../test/support/fixture-extension.js";
import { COMPUTE_EXTENSION_NAME, computeExtension } from "../../extensions/compute.js";
import {
  buildExtensionRegistry,
  type ExtensionRegistry,
  type ResolvedDeclaration,
} from "../../extensions/registry.js";
import { normalize } from "../../inventory/normalize.js";
import { capabilitySetOperations, simulatedCapabilitySet } from "./capabilities.js";
import { generateWorld, type SimWorld } from "./generate.js";
import { SimulatedAdapter } from "./simulated-adapter.js";

const NUM_RUNS = 200;
/**
 * The fixed-seed sample over which the coverage of `arbCase` is counted, apart from the random
 * property runs, so that whether every situation occurs does not depend on the run. Sampling
 * generates no world, so the sample can be larger than the property runs.
 */
const COVERAGE_SAMPLES = { numRuns: 1_000, seed: 10_702 };
/** Generous, because other test files may run at the same time; a run takes well under that. */
const TEST_TIMEOUT_MS = 120_000;

// ---------------------------------------------------------------------------------------------
// Registries
// ---------------------------------------------------------------------------------------------

/** The fixture Extension without its simulation definition, which the Simulated_Adapter skips. */
const { simulation: _declaredSimulation, ...declarationWithoutSimulation } = fixtureDeclaration;
const { simulation: _moduleSimulation, ...moduleWithoutSimulation } = fixtureExtension;

function registryWithoutSimulation(): ExtensionRegistry {
  const result = buildExtensionRegistry(
    { extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } } },
    [computeExtension, { ...moduleWithoutSimulation, declaration: declarationWithoutSimulation }],
  );
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  }
  return result.registry;
}

const NO_SIMULATION_REGISTRY = registryWithoutSimulation();

const arbRegistry: fc.Arbitrary<ExtensionRegistry> = fc.oneof(
  { arbitrary: arbSimRegistry, weight: 4 },
  { arbitrary: fc.constant(NO_SIMULATION_REGISTRY), weight: 1 },
);

const arbCase = arbSimSettings({ registry: arbRegistry });

// ---------------------------------------------------------------------------------------------
// The oracle
// ---------------------------------------------------------------------------------------------

/** A relationship count: exact, or at most `value` where a removal leaves it open. */
interface Bound {
  readonly exact: boolean;
  readonly value: number;
}

interface Expected {
  readonly capabilitySet: ReadonlySet<FeatureId>;
  readonly operations: ReadonlySet<OperationName>;
  /** Every feature that an enabled declaration declares, with or without a simulation definition. */
  readonly declaredFeatures: ReadonlySet<FeatureId>;
  readonly regions: number;
  readonly zones: number;
  /** The number of items of each kind with at least one item. */
  readonly kinds: Readonly<Record<string, number>>;
  /** The Hosting_Association ends of each VM: 1 where Hosts are reported in its zone, else 0. */
  readonly hostingPerVm: number;
  /** The memberships of all Components together. */
  readonly memberships: Bound;
  /** The Fixture_Dependency ends of each Fixture_Appliance and of each VM. */
  readonly dependenciesPerAppliance: Bound;
  readonly dependenciesPerVm: Bound;
}

/** The features that a declaration declares, those that its Operations and Association_Kinds name included. */
function featuresOf(resolved: ResolvedDeclaration): FeatureId[] {
  const { declaration } = resolved;
  const features: FeatureId[] = declaration.capabilityFeatures.map(({ id }) => id);
  for (const operation of declaration.operations) {
    features.push(operation.feature);
  }
  for (const association of declaration.associationKinds) {
    if (association.feature !== undefined) {
      features.push(association.feature);
    }
  }
  return features;
}

function hasSimulation(resolved: ResolvedDeclaration): boolean {
  return resolved.declaration.simulation !== undefined;
}

/** The configured count, else the default of the count declaration (Req 1.26). */
function countOf(resolved: ResolvedDeclaration, settings: SimSettings, name: string): number {
  const decl = resolved.declaration.simulation?.counts.find((count) => count.name === name);
  if (decl === undefined) {
    throw new Error(`${resolved.name} declares no simulation count ${name}`);
  }
  return settings.extensionCounts[resolved.name]?.[name] ?? decl.default;
}

function exact(value: number): Bound {
  return { exact: true, value };
}

function atMost(value: number): Bound {
  return { exact: false, value };
}

const NONE = exact(0);

function expectedOf(c: SimSettingsCase): Expected {
  const { registry, settings } = c;
  const simulated = registry.declarations.filter(hasSimulation);
  for (const resolved of simulated) {
    if (resolved.name !== COMPUTE_EXTENSION_NAME && resolved.name !== FIXTURE_EXTENSION_NAME) {
      throw new Error(`No oracle for the simulation definition of ${resolved.name}`);
    }
  }

  // Capability_Set (Req 1.12, 1.14, 9.35).
  const removed = new Set<FeatureId>(c.capabilityRemovals);
  if (settings.hideHosts === true) {
    removed.add(COMPUTE_FEATURES.hosts);
  }
  const capabilitySet = new Set<FeatureId>(
    [CHANGE_EVENTS_FEATURE, ...simulated.flatMap(featuresOf)].filter((id) => !removed.has(id)),
  );
  const operations = new Set<OperationName>();
  for (const { declaration } of simulated) {
    for (const operation of declaration.operations) {
      if (capabilitySet.has(operation.feature)) {
        operations.add(operation.name);
      }
    }
    for (const feature of declaration.capabilityFeatures) {
      if (capabilitySet.has(feature.id)) {
        for (const operation of feature.operations) {
          operations.add(operation);
        }
      }
    }
  }
  const declaredFeatures = new Set<FeatureId>(registry.declarations.flatMap(featuresOf));

  // Regions, Availability_Zones, Hosts, and VMs (Req 1.5, 1.14, 9.34).
  const regions = settings.regionCount;
  const zonesPerRegion = settings.availabilityZonesPerRegion;
  const zones = regions * zonesPerRegion;
  const computeEnabled = registry.declarations.some(({ name }) => name === COMPUTE_EXTENSION_NAME);
  const hostsShown =
    computeEnabled && settings.hideHosts !== true && capabilitySet.has(COMPUTE_FEATURES.hosts);
  const vmsShown = computeEnabled && capabilitySet.has(COMPUTE_FEATURES.virtualMachines);
  const hostsPerRegion = hostsShown ? zonesPerRegion * settings.hostsPerAvailabilityZone : 0;
  const vmsPerRegion = vmsShown ? zonesPerRegion * settings.vmsPerAvailabilityZone : 0;

  const kinds: Record<string, number> = {};
  const add = (kind: KindName, count: number): void => {
    if (count > 0) {
      kinds[kind] = (kinds[kind] ?? 0) + count;
    }
  };
  add(COMPUTE_KINDS.host, regions * hostsPerRegion);
  add(COMPUTE_KINDS.vm, regions * vmsPerRegion);
  const hostingPerVm = hostsShown && settings.hostsPerAvailabilityZone > 0 ? 1 : 0;

  // The fixture Extension, by the meaning of its count declarations (Req 1.26).
  const fixture = simulated.find(({ name }) => name === FIXTURE_EXTENSION_NAME);
  if (fixture === undefined) {
    return {
      capabilitySet,
      operations,
      declaredFeatures,
      regions,
      zones,
      kinds,
      hostingPerVm,
      memberships: NONE,
      dependenciesPerAppliance: NONE,
      dependenciesPerVm: NONE,
    };
  }
  const count = (name: string) => countOf(fixture, settings, name);
  const appliancesShown = capabilitySet.has(FIXTURE_FEATURES.appliances);
  const interfacesShown = capabilitySet.has(FIXTURE_FEATURES.interfaces);
  const segmentsShown = capabilitySet.has(FIXTURE_FEATURES.segments);
  const resourcesShown = capabilitySet.has(FIXTURE_FEATURES.resources);
  const dependenciesShown = capabilitySet.has(FIXTURE_FEATURES.dependencies);

  const appliances = count("appliancesPerRegion");
  const segments = count("segmentsPerRegion");
  const resources = count("resourcesPerRegion");
  // The Fixture_Ports and Fixture_Interfaces of one Region as generated, before the Capability_Set
  // decides which of them are reported.
  const portsPerRegion =
    hostsPerRegion * count("portsPerHost") + appliances * count("portsPerAppliance");
  const interfacesPerRegion = vmsPerRegion * count("interfacesPerVm");
  const cablesPerRegion = Math.min(count("cablesPerRegion"), Math.floor(portsPerRegion / 2));

  if (appliancesShown) {
    add(FIXTURE_KINDS.appliance, regions * appliances);
    add(FIXTURE_KINDS.port, regions * portsPerRegion);
    add(FIXTURE_KINDS.cable, regions * cablesPerRegion);
  }
  if (interfacesShown) {
    add(FIXTURE_KINDS.interface, regions * interfacesPerRegion);
  }
  if (segmentsShown) {
    add(FIXTURE_KINDS.segment, regions * segments);
  }
  if (resourcesShown) {
    // The listings of the Fixture_Appliances are reported as nothing else while the appliances are
    // not reported (Req 9.29).
    add(FIXTURE_KINDS.resource, regions * (resources + (appliancesShown ? 0 : appliances)));
  }

  const membershipTotal =
    regions *
    Math.min(count("membershipsPerRegion"), (portsPerRegion + interfacesPerRegion) * segments);
  const memberships = !segmentsShown
    ? NONE
    : appliancesShown && interfacesShown
      ? exact(membershipTotal)
      : atMost(membershipTotal);

  // The other ends of Fixture_Dependency: Fixture_Appliances, Fixture_Resources, Hosts, and VMs of
  // the whole Cloud_Connection, never the holder.
  const pool = regions * (appliances + resources + hostsPerRegion + vmsPerRegion);
  const ends = (name: string) => Math.max(0, Math.min(count(name), pool - 1));
  const dependencyBound = (name: string): Bound =>
    !dependenciesShown
      ? NONE
      : appliancesShown && resourcesShown
        ? exact(ends(name))
        : atMost(ends(name));

  return {
    capabilitySet,
    operations,
    declaredFeatures,
    regions,
    zones,
    kinds,
    hostingPerVm,
    memberships,
    dependenciesPerAppliance: dependencyBound("dependenciesPerAppliance"),
    dependenciesPerVm: dependencyBound("dependenciesPerVm"),
  };
}

// ---------------------------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------------------------

/** One reported item, as far as the counts read it. */
interface Item {
  readonly kind: KindName;
  readonly groupEntities?: readonly unknown[] | undefined;
  readonly pairAssociations?: Readonly<Partial<Record<KindName, readonly unknown[]>>> | undefined;
}

interface Report {
  readonly regions: number;
  readonly zones: number;
  readonly items: readonly Item[];
}

function fallbackKindOf(registry: ExtensionRegistry): KindName | undefined {
  return registry.declarations
    .map(({ declaration }) => declaration.fallbackKind)
    .find((kind) => kind !== undefined);
}

function fallbackItems(
  registry: ExtensionRegistry,
  resources: readonly RawFallbackResource[],
): Item[] {
  if (resources.length === 0) {
    return [];
  }
  const kind = fallbackKindOf(registry);
  if (kind === undefined) {
    throw new Error("Fallback-kind resources without a fallback kind");
  }
  return resources.map(() => ({ kind }));
}

function worldReport(registry: ExtensionRegistry, world: SimWorld): Report {
  return {
    regions: world.regions.length,
    zones: world.availabilityZones.length,
    items: [
      ...world.hosts,
      ...world.vms,
      ...world.entities,
      ...world.components,
      ...world.links,
      ...fallbackItems(registry, world.fallbackResources),
    ],
  };
}

function inventoryReport(inventory: Inventory): Report {
  return {
    regions: inventory.regions.length,
    zones: inventory.availabilityZones.length,
    items: [...inventory.entities, ...inventory.components, ...inventory.links],
  };
}

function kindCounts(items: readonly Item[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { kind } of items) {
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  return counts;
}

function pairEnds(item: Item, kind: KindName): number {
  return item.pairAssociations?.[kind]?.length ?? 0;
}

function expectBound(actual: number, bound: Bound, label: string): void {
  if (bound.exact) {
    expect(actual, label).toBe(bound.value);
  } else {
    expect(actual, label).toBeLessThanOrEqual(bound.value);
  }
}

function expectReport(report: Report, expected: Expected, label: string): void {
  expect(report.regions, `${label}: Regions`).toBe(expected.regions);
  expect(report.zones, `${label}: Availability_Zones`).toBe(expected.zones);
  expect(kindCounts(report.items), `${label}: items of each kind`).toEqual(expected.kinds);

  for (const item of report.items) {
    if (item.kind === COMPUTE_KINDS.vm) {
      expect(
        pairEnds(item, COMPUTE_KINDS.hostingAssociation),
        `${label}: Hosting_Association of a VM`,
      ).toBe(expected.hostingPerVm);
      expectBound(
        pairEnds(item, FIXTURE_KINDS.dependency),
        expected.dependenciesPerVm,
        `${label}: Fixture_Dependency ends of a VM`,
      );
    } else if (item.kind === FIXTURE_KINDS.appliance) {
      expectBound(
        pairEnds(item, FIXTURE_KINDS.dependency),
        expected.dependenciesPerAppliance,
        `${label}: Fixture_Dependency ends of a Fixture_Appliance`,
      );
    } else {
      expect(pairEnds(item, FIXTURE_KINDS.dependency), `${label}: ${item.kind} holds none`).toBe(0);
      expect(pairEnds(item, COMPUTE_KINDS.hostingAssociation)).toBe(0);
    }
  }
  const memberships = report.items.reduce(
    (total, item) => total + (item.groupEntities?.length ?? 0),
    0,
  );
  expectBound(memberships, expected.memberships, `${label}: memberships`);
}

/** The case's Cloud_Connection identifier, which the generated configuration always gives. */
function connectionIdOf(c: SimSettingsCase): ConnectionId {
  const { id } = c.connectionConfig;
  if (id === undefined) {
    throw new Error("The generated Cloud_Connection has no identifier");
  }
  return id;
}

/** The settings without those that decide the answers to reads, so the first full read succeeds. */
function readableSettings(settings: SimSettings): SimSettings {
  const {
    readFailurePercentage: _failures,
    rateLimitRate: _rateLimits,
    authenticationFailurePeriod: _authFailures,
    ...rest
  } = settings;
  return rest;
}

// ---------------------------------------------------------------------------------------------
// Coverage
// ---------------------------------------------------------------------------------------------

/**
 * How often the cases of `arbCase` meet the situations that the property is about, so it is not
 * vacuous. Counted over the fixed-seed `COVERAGE_SAMPLES`, not over the random property runs.
 */
interface Coverage {
  computeDisabled: number;
  withoutSimulation: number;
  hiddenHosts: number;
  removedHosts: number;
  removedVms: number;
  removedFixtureFeature: number;
  removedOperation: number;
  keptOperation: number;
  appliancesListedAsResources: number;
  zeroRegions: number;
  zeroZones: number;
  zeroHosts: number;
  zeroVms: number;
  configuredFixtureCount: number;
  defaultFixtureCount: number;
  exactMemberships: number;
  exactDependencies: number;
}

function emptyCoverage(): Coverage {
  return {
    computeDisabled: 0,
    withoutSimulation: 0,
    hiddenHosts: 0,
    removedHosts: 0,
    removedVms: 0,
    removedFixtureFeature: 0,
    removedOperation: 0,
    keptOperation: 0,
    appliancesListedAsResources: 0,
    zeroRegions: 0,
    zeroZones: 0,
    zeroHosts: 0,
    zeroVms: 0,
    configuredFixtureCount: 0,
    defaultFixtureCount: 0,
    exactMemberships: 0,
    exactDependencies: 0,
  };
}

function record(coverage: Coverage, c: SimSettingsCase, expected: Expected): void {
  const { registry, settings } = c;
  const names = registry.declarations.map(({ name }) => name);
  const compute = names.includes(COMPUTE_EXTENSION_NAME);
  const fixture = registry.declarations.find(({ name }) => name === FIXTURE_EXTENSION_NAME);
  const removals = new Set(c.capabilityRemovals);
  const placed = settings.regionCount * settings.availabilityZonesPerRegion;
  if (!compute) {
    coverage.computeDisabled += 1;
  }
  if (fixture !== undefined && !hasSimulation(fixture)) {
    coverage.withoutSimulation += 1;
  }
  if (compute && settings.hideHosts === true && placed * settings.hostsPerAvailabilityZone > 0) {
    coverage.hiddenHosts += 1;
  }
  if (compute && removals.has(COMPUTE_FEATURES.hosts) && settings.hideHosts !== true) {
    coverage.removedHosts += 1;
  }
  if (compute && removals.has(COMPUTE_FEATURES.virtualMachines)) {
    coverage.removedVms += 1;
  }
  if (fixture !== undefined && hasSimulation(fixture)) {
    if (Object.values(FIXTURE_FEATURES).some((id) => removals.has(id))) {
      coverage.removedFixtureFeature += 1;
    }
    if (removals.has(FIXTURE_FEATURES.isolate)) {
      coverage.removedOperation += 1;
    } else {
      coverage.keptOperation += 1;
    }
    if (
      settings.regionCount > 0 &&
      countOf(fixture, settings, "appliancesPerRegion") > 0 &&
      !expected.capabilitySet.has(FIXTURE_FEATURES.appliances) &&
      expected.capabilitySet.has(FIXTURE_FEATURES.resources)
    ) {
      coverage.appliancesListedAsResources += 1;
    }
    const configured = Object.keys(settings.extensionCounts[FIXTURE_EXTENSION_NAME] ?? {}).length;
    const declared = fixture.declaration.simulation?.counts.length ?? 0;
    if (configured > 0) {
      coverage.configuredFixtureCount += 1;
    }
    if (configured < declared) {
      coverage.defaultFixtureCount += 1;
    }
    if (expected.memberships.exact && expected.memberships.value > 0) {
      coverage.exactMemberships += 1;
    }
    if (
      expected.dependenciesPerAppliance.exact &&
      expected.dependenciesPerVm.exact &&
      expected.dependenciesPerAppliance.value + expected.dependenciesPerVm.value > 0
    ) {
      coverage.exactDependencies += 1;
    }
  }
  if (settings.regionCount === 0) {
    coverage.zeroRegions += 1;
  } else if (settings.availabilityZonesPerRegion === 0) {
    coverage.zeroZones += 1;
  }
  if (placed > 0 && settings.hostsPerAvailabilityZone === 0) {
    coverage.zeroHosts += 1;
  }
  if (placed > 0 && settings.vmsPerAvailabilityZone === 0) {
    coverage.zeroVms += 1;
  }
}

function expectCovered(coverage: Coverage): void {
  for (const [situation, cases] of Object.entries(coverage)) {
    expect(cases, `cases with ${situation}`).toBeGreaterThan(0);
  }
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

describe("Feature: hall-model, Property 2: Simulated counts and Capability_Set", () => {
  it(
    "derives the Capability_Set from the enabled simulation definitions and generates the configured or default counts",
    () => {
      fc.assert(
        fc.property(arbCase, (c) => {
          const expected = expectedOf(c);
          const connection = {
            simSettings: c.settings,
            capabilityRemovals: c.capabilityRemovals,
          };

          // The Capability_Set and its Operations (Req 1.12, 9.35).
          const capabilitySet = simulatedCapabilitySet(c.registry, connection);
          expect(new Set(capabilitySet)).toEqual(expected.capabilitySet);
          expect(capabilitySet, "each item once").toHaveLength(expected.capabilitySet.size);
          for (const item of capabilitySet) {
            expect(
              item === CHANGE_EVENTS_FEATURE || expected.declaredFeatures.has(item),
              `${item} is declared by an enabled Extension`,
            ).toBe(true);
          }
          expect(new Set(capabilitySetOperations(c.registry, capabilitySet))).toEqual(
            expected.operations,
          );

          // The generated Inventory (Req 1.5, 1.26, 9.34).
          const world = generateWorld(c.settings, c.registry.declarations, c.seed, {
            capabilitySet,
            excludedResourceTypes: c.connectionConfig.excludedResourceTypes,
            startTime: c.loadedAt,
          });
          expectReport(worldReport(c.registry, world), expected, "generated world");
        }),
        { numRuns: NUM_RUNS },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it("generates every situation that the property is about, over a fixed-seed sample", () => {
    const coverage = emptyCoverage();
    for (const c of fc.sample(arbCase, COVERAGE_SAMPLES)) {
      record(coverage, c, expectedOf(c));
    }
    expectCovered(coverage);
  });

  it(
    "reports the same counts through the SimulatedAdapter's full read, which normalization accepts without problems",
    async () => {
      await fc.assert(
        fc.asyncProperty(arbCase, async (c) => {
          const expected = expectedOf(c);
          const connectionId = connectionIdOf(c);
          const adapter = new SimulatedAdapter({
            connection: {
              id: connectionId,
              simSettings: readableSettings(c.settings),
              capabilityRemovals: [...c.capabilityRemovals],
              excludedResourceTypes: [...c.connectionConfig.excludedResourceTypes],
            },
            registry: c.registry,
            clock: { now: () => c.loadedAt },
            chooseSeed: () => c.seed,
          });
          expect(new Set(adapter.capabilitySet)).toEqual(expected.capabilitySet);

          const read = await adapter.retrieveInventory();
          if (read.outcome !== "ok") {
            throw new Error(`The first full read failed: ${read.outcome}`);
          }
          const { inventory, problems, incompleteData } = normalize({
            raw: read.value,
            topology: [],
            registry: c.registry,
            capabilitySet: adapter.capabilitySet,
            connectionId,
            receivedAt: c.loadedAt,
          });
          expect(problems).toEqual([]);
          expect(incompleteData).toEqual([]);
          expectReport(inventoryReport(inventory), expected, "normalized full read");
        }),
        { numRuns: NUM_RUNS },
      );
    },
    TEST_TIMEOUT_MS,
  );
});
