// Feature: hall-model, Property 3: Hidden Hosts.
// For all Simulated_Adapter settings with the hide-Hosts setting enabled, the reported Inventory
// contains no Host, no Component of a Host, and no Link connecting a Host's Component, and every VM
// is reported without a Hosting_Association, regardless of the configured Host count.
//
// **Validates: Requirements 1.14**
//
// Each case is a case of `arbSimSettings` with `arbSimRegistry` whose hide-Hosts setting is forced
// on, in the configuration and in the loaded settings alike. The configured counts of Hosts stay as
// drawn, 0 to 4 per Availability_Zone.
//
// The Host items. The test first generates the "shown" world of the case: the same settings, seed,
// Extensions, and Capability_Set removals, with the hide-Hosts setting off and `hosts` not removed.
// Its Hosts, their Components (the fixture's Fixture_Ports on Host_Servers), and the Links that
// connect those Components (Fixture_Cables) are what the hidden world must not expose. The fixture
// names each Component after its entity (`fixture:port:<entity>:<slot>`), so a Host's Component has
// an identifier that no Component of the hidden world takes, and the keys of the Hosts and of their
// Components must be not-found in the hidden world. A Fixture_Cable is named after its position in
// the Region, which a cable between other Fixture_Ports can take in the hidden world, so a Link is
// checked by its endpoints and not by its key.
//
// The hidden case is then checked at every point where the Simulated_Adapter exposes items:
// - the generated world, before and after every change of the event schedule;
// - every full report of the `SimulatedAdapter` that succeeds, as reported and as normalized: no
//   Host, no Component of a Host, no Link to one, no VM with a Hosting_Association, no relationship
//   that names a Host or a Host's Component, and no problem recorded by normalization, because
//   hidden Hosts hide their Components and Links instead of leaving them for normalization to skip
//   (decisions.md item 43);
// - every read on request that succeeds, at the request times of the case, with `target` picking
//   a Host key, a Host Component key, or a key of the hidden world, and a sweep over every Host and
//   Host Component key after the last request, each of which must be not-found;
// - every Change_Event that a subscription receives while the Capability_Set includes Change_Events,
//   and every change and Change_Event that the pure schedule makes up to the end of the request
//   horizon, also where Change_Events are removed: no migration happens, because no Availability_Zone
//   has two Hosts, and no fault or recovery targets a Host, a Host's Component, or a Link to one.
//
// The coverage test checks that the sampled cases configure Hosts whose shown world holds Hosts,
// Host Components, Links to Host Components, Hosting_Associations, and Fixture_Dependency
// relationships to Hosts, with faults, migrations, and reads of Host keys, so the property is not
// vacuous.
//
// Runtime. Rates take the top of their ranges at times, so one case can make about 20,000 schedule
// changes in the adapter and as many in the pure schedule; the tests get a 60-second timeout.
import {
  type CapabilitySet,
  type ChangeEvent,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ConnectionId,
  hostKeyOf,
  type Inventory,
  type ItemKey,
  isHost,
  isVm,
  type ProviderId,
  type RawInventory,
  type RawItem,
  type ReadResult,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbSimRegistry,
  arbSimSettings,
  DEFAULT_SIM_SETTINGS_SIZE,
  type SimSettingsCase,
} from "../../../test/support/arb/sim-settings.js";
import { FIXTURE_KINDS } from "../../../test/support/fixture-extension.js";
import { componentKey, entityKey } from "../../core/keys.js";
import { normalize } from "../../inventory/normalize.js";
import { simulatedCapabilitySet } from "./capabilities.js";
import { generateWorld, type SimWorld } from "./generate.js";
import { advance, createSchedule, itemKey, rawItemOf, type SimCollection } from "./schedule.js";
import { SimulatedAdapter } from "./simulated-adapter.js";

const NUM_RUNS = 150;
const TEST_TIMEOUT_MS = 60_000;
const HOSTING = COMPUTE_KINDS.hostingAssociation;

const COLLECTIONS: readonly SimCollection[] = [
  "hosts",
  "vms",
  "entities",
  "components",
  "links",
  "fallbackResources",
];

/** A provider identifier that the Simulated_Adapter never generates. */
const MISSING_PROVIDER_ID = "sim:missing:no-such-item" as ProviderId;

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

/** The case with the hide-Hosts setting on, in the configuration and the loaded settings. */
function withHiddenHosts(c: SimSettingsCase): SimSettingsCase {
  const simulatedConfig = { ...c.simulatedConfig, hideHosts: true };
  return {
    ...c,
    simulatedConfig,
    settings: { ...c.settings, hideHosts: true },
    connectionConfig: { ...c.connectionConfig, simulated: simulatedConfig },
  };
}

const arbHiddenCase: fc.Arbitrary<SimSettingsCase> = arbSimSettings({
  registry: arbSimRegistry,
}).map(withHiddenHosts);

/** The case's Cloud_Connection identifier, which `arbSimSettings` always sets. */
function connectionIdOf(c: SimSettingsCase): ConnectionId {
  const { id } = c.connectionConfig;
  if (id === undefined) {
    throw new Error("arbSimSettings gives every Cloud_Connection an identifier");
  }
  return id;
}

function connectionOf(c: SimSettingsCase) {
  return {
    id: connectionIdOf(c),
    simSettings: c.settings,
    capabilityRemovals: [...c.capabilityRemovals],
    excludedResourceTypes: [] as string[],
  };
}

function capabilitySetOf(c: SimSettingsCase): CapabilitySet {
  return simulatedCapabilitySet(c.registry, connectionOf(c));
}

/** The world of the hidden case, as the `SimulatedAdapter` generates it. */
function hiddenWorldOf(c: SimSettingsCase): SimWorld {
  return generateWorld(c.settings, c.registry.declarations, c.seed, {
    capabilitySet: capabilitySetOf(c),
    excludedResourceTypes: [],
    startTime: c.loadedAt,
  });
}

/** The world of the same case with the Hosts shown: hide-Hosts off and `hosts` not removed. */
function shownWorldOf(c: SimSettingsCase): SimWorld {
  const settings = { ...c.settings, hideHosts: false };
  const capabilitySet = simulatedCapabilitySet(c.registry, {
    simSettings: settings,
    capabilityRemovals: c.capabilityRemovals.filter((id) => id !== COMPUTE_FEATURES.hosts),
  });
  return generateWorld(settings, c.registry.declarations, c.seed, {
    capabilitySet,
    excludedResourceTypes: [],
    startTime: c.loadedAt,
  });
}

// ---------------------------------------------------------------------------------------------
// The Host items of the shown world
// ---------------------------------------------------------------------------------------------

interface HostItems {
  readonly hostIds: ReadonlySet<ProviderId>;
  readonly componentIds: ReadonlySet<ProviderId>;
  readonly linkIds: ReadonlySet<ProviderId>;
  /** The keys of the Hosts and of their Components, which the hidden world must not hold. */
  readonly keys: readonly ItemKey[];
  readonly keySet: ReadonlySet<ItemKey>;
}

function hostItemsOf(connectionId: ConnectionId, shown: SimWorld): HostItems {
  const hostIds = new Set(shown.hosts.map(({ providerId }) => providerId));
  const componentIds = new Set(
    shown.components
      .filter(({ entityProviderId }) => hostIds.has(entityProviderId))
      .map(({ providerId }) => providerId),
  );
  const linkIds = new Set(
    shown.links
      .filter(({ endpoints }) => endpoints.some((end) => componentIds.has(end)))
      .map(({ providerId }) => providerId),
  );
  const keys: ItemKey[] = [
    ...[...hostIds].map((id) => entityKey(connectionId, id)),
    ...[...componentIds].map((id) => componentKey(connectionId, id)),
  ];
  return { hostIds, componentIds, linkIds, keys, keySet: new Set(keys) };
}

// ---------------------------------------------------------------------------------------------
// Violations
// ---------------------------------------------------------------------------------------------

/** The group entities and the other ends of the pair relationships that a raw item carries. */
function referencesOf(item: RawItem): ProviderId[] {
  switch (item.category) {
    case "entity":
    case "component":
      return [
        ...(item.groupEntities ?? []),
        ...Object.values(item.pairAssociations ?? {}).flatMap((ends) => [...ends]),
      ];
    case "link":
      return [...(item.groupEntities ?? [])];
    case "fallback-resource":
      return [];
  }
}

/** What exposes a Host, a Host's Component, or a Link to one in one raw item. */
function itemViolations(where: string, item: RawItem, host: HostItems): string[] {
  const violations: string[] = [];
  const name = `${where}: ${item.category} ${item.providerId}`;
  switch (item.category) {
    case "entity":
      if (item.kind === COMPUTE_KINDS.host) {
        violations.push(`${name} is a Host`);
      }
      if (host.hostIds.has(item.providerId)) {
        violations.push(`${name} has the identifier of a Host`);
      }
      if (item.pairAssociations?.[HOSTING] !== undefined) {
        violations.push(`${name} has a Hosting_Association`);
      }
      break;
    case "component":
      if (host.componentIds.has(item.providerId)) {
        violations.push(`${name} is a Component of a Host`);
      }
      if (host.hostIds.has(item.entityProviderId)) {
        violations.push(`${name} belongs to the Host ${item.entityProviderId}`);
      }
      break;
    case "link":
      for (const end of item.endpoints) {
        if (host.componentIds.has(end)) {
          violations.push(`${name} connects the Host Component ${end}`);
        }
      }
      break;
    case "fallback-resource":
      if (host.hostIds.has(item.providerId)) {
        violations.push(`${name} has the identifier of a Host`);
      }
      break;
  }
  for (const reference of referencesOf(item)) {
    if (host.hostIds.has(reference) || host.componentIds.has(reference)) {
      violations.push(`${name} names the Host item ${reference}`);
    }
  }
  return violations;
}

function worldViolations(where: string, world: SimWorld, host: HostItems): string[] {
  const violations: string[] = [];
  if (world.hosts.length > 0) {
    violations.push(`${where}: the world holds ${world.hosts.length} Hosts`);
  }
  for (const collection of COLLECTIONS) {
    for (const item of world[collection]) {
      violations.push(...itemViolations(where, rawItemOf(collection, item), host));
    }
  }
  return violations;
}

function reportViolations(where: string, raw: RawInventory, host: HostItems): string[] {
  const items: RawItem[] = [
    ...raw.entities.map((item) => rawItemOf("entities", item)),
    ...raw.components.map((item) => rawItemOf("components", item)),
    ...raw.links.map((item) => rawItemOf("links", item)),
    ...raw.fallbackResources.map((item) => rawItemOf("fallbackResources", item)),
  ];
  return items.flatMap((item) => itemViolations(where, item, host));
}

/** The same check on the normalized Inventory, by key. */
function inventoryViolations(where: string, inventory: Inventory, host: HostItems): string[] {
  const violations: string[] = [];
  const entities = new Map(inventory.entities.map((entity) => [entity.key as ItemKey, entity]));
  const components = new Map(inventory.components.map((item) => [item.key as ItemKey, item]));
  const named = (keys: readonly ItemKey[], name: string) => {
    for (const key of keys) {
      if (host.keySet.has(key)) {
        violations.push(`${where}: ${name} names the Host item ${key}`);
      }
    }
  };
  for (const entity of inventory.entities) {
    if (isHost(entity)) {
      violations.push(`${where}: ${entity.key} is a Host`);
    }
    if (isVm(entity) && hostKeyOf(entity) !== undefined) {
      violations.push(`${where}: the VM ${entity.key} has the Host ${hostKeyOf(entity)}`);
    }
    named([entity.key], `the entity ${entity.key}`);
    named(entity.groupEntities ?? [], `the entity ${entity.key}`);
    named(Object.values(entity.pairAssociations ?? {}).flat(), `the entity ${entity.key}`);
  }
  for (const component of inventory.components) {
    const owner = entities.get(component.entityKey);
    if (owner !== undefined && isHost(owner)) {
      violations.push(`${where}: the Component ${component.key} belongs to a Host`);
    }
    named([component.key, component.entityKey], `the Component ${component.key}`);
    named(component.groupEntities, `the Component ${component.key}`);
    named(Object.values(component.pairAssociations ?? {}).flat(), `the Component ${component.key}`);
  }
  for (const link of inventory.links) {
    named(link.endpoints, `the Link ${link.key}`);
    for (const end of link.endpoints) {
      const owner = entities.get(components.get(end)?.entityKey ?? ("" as ItemKey));
      if (owner !== undefined && isHost(owner)) {
        violations.push(`${where}: the Link ${link.key} connects a Component of a Host`);
      }
    }
  }
  return violations;
}

function eventViolations(where: string, event: ChangeEvent, host: HostItems): string[] {
  const violations: string[] = [];
  if (host.keySet.has(event.key)) {
    violations.push(`${where}: a ${event.change} Change_Event for the Host item ${event.key}`);
  }
  if (event.change === "values") {
    violations.push(...itemViolations(where, event.item, host));
  }
  return violations;
}

function readViolations(where: string, key: ItemKey, read: ReadResult, host: HostItems): string[] {
  if (read.result === "not-found") {
    return [];
  }
  const violations = itemViolations(where, read.item, host);
  if (host.keySet.has(key)) {
    violations.push(`${where}: the read of the Host item ${key} found it`);
  }
  return violations;
}

// ---------------------------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------------------------

/** The pure schedule up to the end of the request horizon, change by change. */
function scheduleViolations(c: SimSettingsCase, host: HostItems): string[] {
  const world = hiddenWorldOf(c);
  const violations = worldViolations("generated world", world, host);
  let state = createSchedule(world, c.settings, c.registry.declarations, connectionIdOf(c));
  const times = [
    ...c.requests.map(({ at }) => at),
    c.loadedAt + DEFAULT_SIM_SETTINGS_SIZE.maxHorizonMs,
  ];
  for (const time of times) {
    const result = advance(state, Math.max(time, state.time));
    state = result.state;
    for (const change of result.changes) {
      const where = `schedule at ${change.at}`;
      if (change.type === "migration") {
        violations.push(`${where}: migrated ${change.vm} to the Host ${change.toHost}`);
        continue;
      }
      const { fault } = change;
      if (
        fault.collection === "hosts" ||
        fault.kind === COMPUTE_KINDS.host ||
        host.hostIds.has(fault.providerId) ||
        host.componentIds.has(fault.providerId)
      ) {
        violations.push(`${where}: a ${change.type} on the Host item ${fault.providerId}`);
      }
    }
    for (const event of result.events) {
      violations.push(...eventViolations(`schedule event ${event.order.value}`, event, host));
    }
  }
  violations.push(...worldViolations("world at the horizon", state.world, host));
  return violations;
}

interface AdapterRun {
  readonly violations: string[];
  /** The reads of Host and Host Component keys that the adapter answered without a failure. */
  readonly hostReadsAnswered: number;
}

/** The `SimulatedAdapter` at the request times of the case, with a fake clock. */
async function adapterRun(c: SimSettingsCase, host: HostItems): Promise<AdapterRun> {
  const connectionId = connectionIdOf(c);
  const clock = {
    time: c.loadedAt,
    now(): number {
      return this.time;
    },
  };
  const adapter = new SimulatedAdapter({
    connection: connectionOf(c),
    registry: c.registry,
    clock,
    loadedAt: c.loadedAt,
    chooseSeed: () => c.seed,
  });
  const violations: string[] = [];
  let hostReadsAnswered = 0;
  if (adapter.capabilitySet.includes(COMPUTE_FEATURES.hosts)) {
    violations.push("the Capability_Set includes hosts");
  }
  const events: ChangeEvent[] = [];
  adapter.subscribeChangeEvents?.((event) => events.push(event));

  const world = hiddenWorldOf(c);
  const targets: ItemKey[] = [...host.keys];
  for (const collection of COLLECTIONS) {
    for (const item of world[collection]) {
      targets.push(itemKey(connectionId, collection, item.providerId));
    }
  }

  const readKey = async (key: ItemKey, where: string): Promise<void> => {
    const answer = await adapter.readOne(key);
    if (answer.outcome !== "ok") {
      return;
    }
    if (host.keySet.has(key)) {
      hostReadsAnswered += 1;
    }
    violations.push(...readViolations(where, key, answer.value, host));
  };

  for (const [index, request] of c.requests.entries()) {
    clock.time = request.at;
    const where = `request ${index} (${request.kind} at ${request.at})`;
    switch (request.kind) {
      case "authenticate":
        await adapter.authenticate();
        break;
      case "retrieveInventory": {
        const answer = await adapter.retrieveInventory();
        if (answer.outcome !== "ok") {
          break;
        }
        violations.push(...reportViolations(where, answer.value, host));
        const { inventory, problems } = normalize({
          raw: answer.value,
          topology: [],
          registry: c.registry,
          capabilitySet: adapter.capabilitySet,
          connectionId,
          receivedAt: request.at,
        });
        for (const problem of problems) {
          violations.push(`${where}: normalization recorded ${JSON.stringify(problem)}`);
        }
        violations.push(...inventoryViolations(where, inventory, host));
        break;
      }
      case "readOne": {
        const key =
          targets[request.target % Math.max(1, targets.length)] ??
          entityKey(connectionId, MISSING_PROVIDER_ID);
        await readKey(key, where);
        break;
      }
    }
  }
  for (const key of host.keys) {
    await readKey(key, `the sweep read of ${key}`);
  }
  for (const event of events) {
    violations.push(...eventViolations(`Change_Event ${event.order.value}`, event, host));
  }
  return { violations, hostReadsAnswered };
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

describe("Feature: hall-model, Property 3: Hidden Hosts", () => {
  it(
    "exposes no Host, no Host Component, no Link to one, and no Hosting_Association, in reports, reads, and Change_Events",
    async () => {
      await fc.assert(
        fc.asyncProperty(arbHiddenCase, async (c) => {
          const host = hostItemsOf(connectionIdOf(c), shownWorldOf(c));
          expect(scheduleViolations(c, host)).toEqual([]);
          const run = await adapterRun(c, host);
          expect(run.violations).toEqual([]);
        }),
        { numRuns: NUM_RUNS },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "samples configured Hosts whose shown world holds Host Components, Links, Hosting_Associations, and relationships to Hosts, with faults, migrations, and reads of Host keys",
    async () => {
      const cases = fc.sample(arbHiddenCase, { numRuns: 200, seed: 10_008 });
      const counts = {
        configuredHosts: 0,
        hostComponents: 0,
        hostLinks: 0,
        hostingAssociations: 0,
        dependenciesOnHosts: 0,
        faultsWithHosts: 0,
        migrationsWithHosts: 0,
        hostReadsAnswered: 0,
      };
      for (const c of cases) {
        expect(c.settings.hideHosts).toBe(true);
        expect(c.connectionConfig.simulated.hideHosts).toBe(true);
        const shown = shownWorldOf(c);
        const host = hostItemsOf(connectionIdOf(c), shown);
        if (c.settings.hostsPerAvailabilityZone === 0 || host.hostIds.size === 0) {
          continue;
        }
        counts.configuredHosts += 1;
        counts.hostComponents += host.componentIds.size > 0 ? 1 : 0;
        counts.hostLinks += host.linkIds.size > 0 ? 1 : 0;
        counts.hostingAssociations += shown.vms.some((vm) => vm.pairAssociations?.[HOSTING])
          ? 1
          : 0;
        counts.dependenciesOnHosts += [...shown.vms, ...shown.entities].some((item) =>
          item.pairAssociations?.[FIXTURE_KINDS.dependency]?.some((end) => host.hostIds.has(end)),
        )
          ? 1
          : 0;
        counts.faultsWithHosts += (c.settings.faultRate ?? 0) > 0 ? 1 : 0;
        counts.migrationsWithHosts += (c.settings.migrationRate ?? 0) > 0 ? 1 : 0;
        // The sweep reads every Host key; one case whose reads do not all fail is enough.
        if (counts.hostReadsAnswered === 0) {
          counts.hostReadsAnswered += (await adapterRun(c, host)).hostReadsAnswered > 0 ? 1 : 0;
        }
      }
      for (const [name, count] of Object.entries(counts)) {
        expect(count, name).toBeGreaterThan(0);
      }
    },
    TEST_TIMEOUT_MS,
  );
});
