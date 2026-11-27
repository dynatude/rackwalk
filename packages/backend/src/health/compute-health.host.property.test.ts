// Feature: hall-model, Property 21: Host health excludes VM health.
// For all Hosts and any set of VMs they run with any Health_States, a Host_Server's Health_State is
// a function of the Host's own Health_Signals and the Host_Server's counted Components only, and is
// unchanged by the Health_States of those VMs, their VM_Servers, and their Components.
//
// **Validates: Requirements 4.6**
//
// Each case is an Inventory of one Cloud_Connection with its Layout (`arbLayoutInput`, mapped with
// `mapLayout`), of the fixture registry or of any registry that `arbInventoryRegistry` gives, with
// its Health_Signals restamped inside and outside the Staleness_Threshold (`arbInventoryReceipts`)
// and configured Health_Rules for the registry's kinds. One Host is chosen, preferring a Host that
// runs VMs. The changed Inventory differs from the first only in the Health_Signals of the VMs that
// the chosen Host runs (those whose Hosting_Association names it) and of those VMs' Components: each
// gets a new list of 0 to 3 Health_Signals with any names, values, and receipt times. The Host's
// Health_State, its Host_Server's, and that of each of the Host's Components must be the same, with
// the same reason, under both Inventories.
//
// The fixture Extension relates a Host's Components to its VMs' Components: Fixture_Port on
// Host_Server and Fixture_Interface on VM_Server are both members of Fixture_Segments, and the
// Fixture_Port's health inputs name that membership. The coverage test checks that cases hold such
// relationships, that the changes do change states on the VM side, and that the same changes reach
// the Host's Components once the VMs' Hosting_Associations are taken away, so the exclusion of
// Req 4.6 is what keeps the Host unchanged.
import {
  COMPUTE_KINDS,
  type Component,
  type ConfiguredHealthRule,
  type Entity,
  type EntityKey,
  type FieldScalar,
  type FieldValue,
  type HealthEntry,
  type HealthSignal,
  hostKeyOf,
  type Inventory,
  type ItemKey,
  isHost,
  isVm,
  type Layout,
  type PairAssociations,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbConfiguredHealthRulesFor,
  arbInventoryReceipts,
  HEALTH_SIGNAL_NAMES,
  type HealthClock,
  healthSignalNamesOf,
  STRING_SIGNAL_VALUES,
} from "../../test/support/arb/health.js";
import {
  arbInventoryRegistry,
  FIXTURE_REGISTRY,
  TAPE_MAX,
  Tape,
} from "../../test/support/arb/inventory.js";
import { arbLayoutInput } from "../../test/support/arb/layout.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import { mapLayout } from "../layout/map-layout.js";
import { computeHealth, type HealthResult } from "./compute-health.js";

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

interface HostHealthCase {
  readonly registry: ExtensionRegistry;
  readonly clock: HealthClock;
  readonly layout: Layout;
  readonly configuredRules: readonly ConfiguredHealthRule[];
  /** The Inventory with its Health_Signals restamped. */
  readonly inventory: Inventory;
  /** The chosen Host, or undefined where the Inventory holds no Host. */
  readonly host: EntityKey | undefined;
  /** The VMs that the chosen Host runs and their Components, whose Health_Signals change. */
  readonly vmSide: ReadonlySet<ItemKey>;
  /** `inventory` with only the Health_Signals of the `vmSide` items changed. */
  readonly changed: Inventory;
}

const arbRegistry: fc.Arbitrary<ExtensionRegistry> = fc.oneof(
  { arbitrary: fc.constant(FIXTURE_REGISTRY), weight: 3 },
  { arbitrary: arbInventoryRegistry, weight: 2 },
);

/** A value of a Health_Signal: a string, a multiple of 0.25, a boolean, or a list. */
function signalValue(tape: Tape): FieldValue {
  const scalar = (type: number): FieldScalar =>
    type === 0
      ? tape.pick(STRING_SIGNAL_VALUES)
      : type === 1
        ? tape.between(-200, 400) / 4
        : tape.chance(1, 2);
  const type = tape.below(4);
  if (type < 3) {
    return scalar(type);
  }
  const listType = tape.below(3);
  return Array.from({ length: tape.below(3) }, () => scalar(listType));
}

/** A receipt time inside or outside the Staleness_Threshold, never after `now`. */
function receiptTime(clock: HealthClock, tape: Tape): number {
  const age = tape.chance(1, 2)
    ? tape.below(clock.stalenessThresholdMs)
    : clock.stalenessThresholdMs + 1 + tape.below(TAPE_MAX + 1);
  return clock.now - age;
}

/** A new list of 0 to 3 Health_Signals with distinct names from the pool. */
function newSignals(names: readonly string[], clock: HealthClock, tape: Tape): HealthSignal[] {
  return tape.sample(names, tape.below(4)).map((name) => ({
    name,
    value: signalValue(tape),
    reportedAt: receiptTime(clock, tape),
  }));
}

/** The VMs that the Host runs and their Components. */
function vmSideOf(inventory: Inventory, host: EntityKey): Set<ItemKey> {
  const vms = new Set<EntityKey>();
  for (const entity of inventory.entities) {
    if (isVm(entity) && hostKeyOf(entity) === host) {
      vms.add(entity.key);
    }
  }
  const keys = new Set<ItemKey>(vms);
  for (const component of inventory.components) {
    if (vms.has(component.entityKey)) {
      keys.add(component.key);
    }
  }
  return keys;
}

/** The Inventory with new Health_Signals for the given items and nothing else changed. */
function withChangedSignals(
  inventory: Inventory,
  keys: ReadonlySet<ItemKey>,
  names: readonly string[],
  clock: HealthClock,
  tape: Tape,
): Inventory {
  return {
    ...inventory,
    entities: inventory.entities.map(
      (entity): Entity =>
        keys.has(entity.key)
          ? { ...entity, healthSignals: newSignals(names, clock, tape) }
          : entity,
    ),
    components: inventory.components.map(
      (component): Component =>
        keys.has(component.key)
          ? { ...component, healthSignals: newSignals(names, clock, tape) }
          : component,
    ),
  };
}

const arbHostHealthCase: fc.Arbitrary<HostHealthCase> = arbRegistry.chain((registry) =>
  arbLayoutInput({ registry, layoutDefinition: false }).chain(({ input }) =>
    fc
      .record({
        receipts: arbInventoryReceipts(input.inventory),
        configuredRules: arbConfiguredHealthRulesFor(registry),
        hostChoice: fc.nat(),
        tape: fc.array(fc.nat({ max: TAPE_MAX }), { maxLength: 128 }),
      })
      .map(({ receipts, configuredRules, hostChoice, tape }): HostHealthCase => {
        const { inventory, clock } = receipts;
        const layout = mapLayout(input).layout;
        const hosts = inventory.entities.filter(isHost).map(({ key }) => key);
        const running = hosts.filter((key) => vmSideOf(inventory, key).size > 0);
        const pool = running.length > 0 ? running : hosts;
        const host = pool.length > 0 ? pool[hostChoice % pool.length] : undefined;
        const vmSide = host === undefined ? new Set<ItemKey>() : vmSideOf(inventory, host);
        const names = [...new Set([...healthSignalNamesOf(registry), ...HEALTH_SIGNAL_NAMES])];
        const changed = withChangedSignals(inventory, vmSide, names, clock, new Tape(tape));
        return { registry, clock, layout, configuredRules, inventory, host, vmSide, changed };
      }),
  ),
);

/**
 * The cases whose chosen Host runs VMs. A case without one changes nothing, and about one in eight
 * generated Inventories holds a Host with VMs, as the Inventory arbitrary also reports
 * Cloud_Connections without Hosts or VMs and registries without the Compute_Extension.
 */
const arbHostWithVmsCase: fc.Arbitrary<HostHealthCase> = arbHostHealthCase.filter(
  ({ vmSide }) => vmSide.size > 0,
);

// ---------------------------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------------------------

function healthOf(c: HostHealthCase, inventory: Inventory): HealthResult {
  return computeHealth({
    inventory,
    layout: c.layout,
    configuredRules: c.configuredRules,
    declarations: c.registry.declarations,
    now: c.clock.now,
    refreshIntervalMs: c.clock.refreshIntervalMs,
  });
}

/** The Host's own entry, its Host_Server's, and each of its Components', by key. */
interface HostSide {
  readonly host: HealthEntry | undefined;
  readonly hostServer: HealthEntry | undefined;
  readonly components: ReadonlyMap<ItemKey, HealthEntry | undefined>;
}

function hostSideOf(result: HealthResult, inventory: Inventory, host: EntityKey): HostSide {
  const components = new Map<ItemKey, HealthEntry | undefined>();
  for (const component of inventory.components) {
    if (component.entityKey === host) {
      components.set(component.key, result.items.get(component.key));
    }
  }
  return {
    host: result.items.get(host),
    hostServer: result.equipment.get(host),
    components,
  };
}

/** Whether some VM-side item, or the VM_Server of such a VM, has another state in the two results. */
function vmSideStateChanged(c: HostHealthCase, before: HealthResult, after: HealthResult): boolean {
  for (const key of c.vmSide) {
    if (before.items.get(key)?.state !== after.items.get(key)?.state) {
      return true;
    }
    const equipmentKey = key as EntityKey;
    if (
      before.equipment.has(equipmentKey) &&
      before.equipment.get(equipmentKey)?.state !== after.equipment.get(equipmentKey)?.state
    ) {
      return true;
    }
  }
  return false;
}

/** Whether a Component of the Host shares a group entity or a Link with a VM-side Component. */
function hostRelatedToVmSide(c: HostHealthCase): boolean {
  const { inventory, host, vmSide } = c;
  if (host === undefined) {
    return false;
  }
  const hostComponents = inventory.components.filter(({ entityKey }) => entityKey === host);
  const vmComponents = inventory.components.filter(({ key }) => vmSide.has(key));
  const vmGroups = new Set(vmComponents.flatMap(({ groupEntities }) => groupEntities));
  if (hostComponents.some(({ groupEntities }) => groupEntities.some((g) => vmGroups.has(g)))) {
    return true;
  }
  const hostKeys = new Set<ItemKey>(hostComponents.map(({ key }) => key));
  return inventory.links.some(
    ({ endpoints: [a, b] }) =>
      (hostKeys.has(a) && vmSide.has(b)) || (hostKeys.has(b) && vmSide.has(a)),
  );
}

/** The Inventory with the Hosting_Association of every VM-side VM taken away. */
function withoutHosting(inventory: Inventory, vmSide: ReadonlySet<ItemKey>): Inventory {
  return {
    ...inventory,
    entities: inventory.entities.map((entity): Entity => {
      if (!vmSide.has(entity.key) || entity.pairAssociations === undefined) {
        return entity;
      }
      const pairs: PairAssociations = Object.fromEntries(
        Object.entries(entity.pairAssociations).filter(
          ([kind]) => kind !== COMPUTE_KINDS.hostingAssociation,
        ),
      );
      const { pairAssociations: _, ...rest } = entity;
      return Object.keys(pairs).length > 0 ? { ...rest, pairAssociations: pairs } : rest;
    }),
  };
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

/** Each case maps one Layout and computes health two to four times; slower while files run in parallel. */
const TEST_TIMEOUT_MS = 120_000;

describe("Feature: hall-model, Property 21: Host health excludes VM health", () => {
  it(
    "keeps the Host's, its Host_Server's, and its Components' Health_States and reasons when only the Health_Signals of its VMs and their Components change",
    () => {
      fc.assert(
        fc.property(arbHostWithVmsCase, (c) => {
          const { host } = c;
          if (host === undefined) {
            throw new Error("a case of arbHostWithVmsCase has a Host");
          }
          const before = healthOf(c, c.inventory);
          const after = healthOf(c, c.changed);
          expect(hostSideOf(after, c.changed, host)).toStrictEqual(
            hostSideOf(before, c.inventory, host),
          );
        }),
        { numRuns: 200 },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "generates Hosts with VMs, VM-side changes that change VM states, Host Components related to VM Components, and changes that would reach the Host without the exclusion",
    () => {
      const cases = fc.sample(arbHostWithVmsCase, { numRuns: 200, seed: 4_621 });
      let withVms = 0;
      let withHostServer = 0;
      let vmStatesChanged = 0;
      let related = 0;
      let reachesWithoutExclusion = 0;
      let otherRegistry = 0;
      for (const c of cases) {
        const { host } = c;
        if (host === undefined || c.vmSide.size === 0) {
          continue;
        }
        withVms += 1;
        if (c.registry !== FIXTURE_REGISTRY) {
          otherRegistry += 1;
        }
        const before = healthOf(c, c.inventory);
        const after = healthOf(c, c.changed);
        if (before.equipment.has(host)) {
          withHostServer += 1;
        }
        if (vmSideStateChanged(c, before, after)) {
          vmStatesChanged += 1;
        }
        if (hostRelatedToVmSide(c)) {
          related += 1;
          // Without the Hosting_Associations the VMs are no longer the Host's, so their Components'
          // Health_Signals enter the Host's Components' inputs; the same change must then reach the
          // Host side in some cases.
          const looseBefore = withoutHosting(c.inventory, c.vmSide);
          const looseAfter = withoutHosting(c.changed, c.vmSide);
          const sideBefore = hostSideOf(healthOf(c, looseBefore), looseBefore, host);
          const sideAfter = hostSideOf(healthOf(c, looseAfter), looseAfter, host);
          if (
            JSON.stringify([...sideBefore.components]) !== JSON.stringify([...sideAfter.components])
          ) {
            reachesWithoutExclusion += 1;
          }
        }
      }
      // With this seed: 200 cases with VMs and a Host_Server, 156 with VM-side state changes, 51
      // with related Components, 47 of which reach the Host's Components without the exclusion,
      // and 30 of other registries.
      expect(withVms).toBe(cases.length);
      expect(withHostServer).toBe(cases.length);
      expect(vmStatesChanged).toBeGreaterThanOrEqual(100);
      expect(related).toBeGreaterThanOrEqual(30);
      // Since Req 9.37 a Host's Fixture_Ports reach VM-side Components through Fixture_Dependency,
      // which Fixture_Interfaces may hold to Fixture_Ports, and no longer through group entities.
      // 13 with this seed since Req 9.37.
      expect(reachesWithoutExclusion).toBeGreaterThanOrEqual(10);
      expect(otherRegistry).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
