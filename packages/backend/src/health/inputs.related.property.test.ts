// Feature: hall-model, Property 24: Related-signal inputs are own signals and acyclic.
// For all Extension_Declarations that declare related-Hall_Item Health_Signal inputs, the input
// Health_Signals of each Component, Link, or entity consist only of the own Health_Signals of the
// declared related Hall_Items (never their Health_States or their inputs), the inputs of a
// Component or entity of a Host exclude the Health_Signals of the Host's VMs and their Components,
// and no item's Health_State depends on its own Health_State.
//
// **Validates: Requirements 4.17, 4.18, 4.19, 4.20**
//
// Each case is a registry with generated health inputs (`arbHealthInputsRegistry`: each entity
// kind, Component_Kind, and Link_Kind of the fixture registry or of any registry of
// `arbInventoryRegistry` keeps, loses, or gets random inputs that name declared kinds), a
// normalized Inventory of one Cloud_Connection of that registry, its Health_Signals restamped
// inside and outside the Staleness_Threshold, and configured Health_Rules for its kinds. Half the
// cases use the fixture registry with an Inventory in which a Host runs VMs, half of those with a
// Host whose inputs take its Fixture_Ports and their Fixture_Segments, so that the Host exclusions
// occur often; their target is an item whose inputs leave out VM-side items where there is one.
//
// The oracle reads the related Hall_Items of each item from the declarations and the Inventory by
// a plain scan, independent of the indexes of `buildHealthInputIndex`:
// - a Link whose Link_Kind takes `connectedComponents`: its two Components (Req 4.17);
// - a Component whose Component_Kind names Link_Kinds and Association_Kinds: the other Component of
//   each Link of those kinds, the members of each of its group entities of a named membership
//   Association_Kind's group kind, and the other ends and holders of the named pair
//   Association_Kinds (Req 4.18);
// - an entity whose kind names Component_Kinds: its Components of those kinds and their related
//   Hall_Items as for a Component, under the entity's named Link_Kinds and Association_Kinds
//   (Req 4.19);
// - an entity whose kind takes `members`: the items that name it among their group entities
//   (Req 4.20);
// without the item itself, and, for a Host or a Component of a Host, without the VMs whose
// Hosting_Association names the Host and those VMs' Components (Req 4.6, 4.18).
//
// The first test checks that the assembled inputs of every item are its own Health_Signals and,
// for each related Hall_Item that the oracle gives and no other, that item's own Health_Signals and
// kind; an Equipment item is given by its entity's own Health_Signals. The second test checks that
// the Health_State depends on nothing else: one target item is chosen, preferring one with related
// inputs, and every Health_Signal of every item outside the target and its related Hall_Items is
// replaced. The target, and every item whose own and related Hall_Items all lie among the unchanged
// items, must keep its Health_State and reason, although the Health_States of its related Hall_Items
// may change. Since no item's state depends on another item's state, no state depends on itself.
//
// The coverage test checks that each form of input occurs, that Host exclusions occur, that the
// replaced signals change the Health_State of some related Hall_Item of the target (so the target
// would change if states were inputs), and that replacing the signals of the related Hall_Items
// alone changes the target in some cases (so the related inputs are used).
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
  type KindName,
  type Link,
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
  arbHealthInputsRegistry,
  type HealthInputsOptions,
} from "../../test/support/arb/health-inputs.js";
import {
  arbInventory,
  arbInventoryRegistry,
  FIXTURE_REGISTRY,
  TAPE_MAX,
  Tape,
} from "../../test/support/arb/inventory.js";
import { emptyLayout } from "../../test/support/arb/layout.js";
import { FIXTURE_EXTENSION_NAME, FIXTURE_KINDS } from "../../test/support/fixture-extension.js";
import { COMPUTE_EXTENSION_NAME } from "../extensions/compute.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import { computeHealth, type HealthResult } from "./compute-health.js";
import { buildHealthInputIndex } from "./inputs.js";

// ---------------------------------------------------------------------------------------------
// The oracle
// ---------------------------------------------------------------------------------------------

type Item = Entity | Component | Link;

function allItems(inventory: Inventory): Item[] {
  return [...inventory.entities, ...inventory.components, ...inventory.links];
}

function isEntity(item: Item): item is Entity {
  return "region" in item;
}

function isComponent(item: Item): item is Component {
  return "entityKey" in item;
}

function isLink(item: Item): item is Link {
  return "endpoints" in item;
}

/** The other ends that an entity or Component holds for a pair Association_Kind. */
function otherEndsOf(item: Item, association: KindName): readonly ItemKey[] {
  if (isLink(item) || item.pairAssociations === undefined) {
    return [];
  }
  return Object.hasOwn(item.pairAssociations, association)
    ? (item.pairAssociations[association] ?? [])
    : [];
}

/** The form of input through which an item has related Hall_Items. */
type InputForm = "link" | "component" | "entity-components" | "group-members";

/** What the oracle expects of one item's related Hall_Items. */
interface ExpectedInputs {
  readonly related: ReadonlySet<ItemKey>;
  /** The VMs of a Host and their Components that the related Hall_Items would hold without Req 4.6. */
  readonly excluded: ReadonlySet<ItemKey>;
  /** The forms that gave at least one related Hall_Item. */
  readonly forms: ReadonlySet<InputForm>;
}

/** The oracle's related Hall_Items of every item of the Inventory, by plain scans. */
function expectedInputsOf(
  inventory: Inventory,
  registry: ExtensionRegistry,
): Map<ItemKey, ExpectedInputs> {
  const items = allItems(inventory);
  const byKey = new Map<ItemKey, Item>(items.map((item) => [item.key, item]));
  const membersOf = (group: EntityKey): ItemKey[] =>
    items.filter((item) => (item.groupEntities ?? []).includes(group)).map(({ key }) => key);
  const holdersOf = (association: KindName, otherEnd: ItemKey): ItemKey[] =>
    items.filter((item) => otherEndsOf(item, association).includes(otherEnd)).map(({ key }) => key);

  const relatedToComponent = (
    component: Component,
    linkKinds: readonly KindName[],
    associationKinds: readonly KindName[],
  ): ItemKey[] => {
    const keys: ItemKey[] = [];
    for (const link of inventory.links) {
      if (linkKinds.includes(link.kind) && link.endpoints.includes(component.key)) {
        keys.push(...link.endpoints.filter((endpoint) => endpoint !== component.key));
      }
    }
    for (const name of associationKinds) {
      const association = registry.kind(name);
      if (association?.category !== "association") {
        continue;
      }
      const groupKind = association.decl.membershipGroupEntityKind;
      if (groupKind !== undefined) {
        for (const group of component.groupEntities) {
          if (byKey.get(group)?.kind === groupKind) {
            keys.push(...membersOf(group));
          }
        }
      } else {
        keys.push(...otherEndsOf(component, name), ...holdersOf(name, component.key));
      }
    }
    return keys;
  };

  const vmSideOf = (host: EntityKey): Set<ItemKey> => {
    const vms = new Set<ItemKey>(
      inventory.entities
        .filter((entity) => isVm(entity) && hostKeyOf(entity) === host)
        .map(({ key }) => key),
    );
    const side = new Set<ItemKey>(vms);
    for (const component of inventory.components) {
      if (vms.has(component.entityKey)) {
        side.add(component.key);
      }
    }
    return side;
  };

  const expected = new Map<ItemKey, ExpectedInputs>();
  for (const item of items) {
    const byForm: [InputForm, ItemKey[]][] = [];
    const kind = registry.kind(item.kind);
    let host: EntityKey | undefined;
    if (isLink(item)) {
      if (kind?.category === "link" && kind.decl.healthInputs?.connectedComponents === true) {
        byForm.push(["link", [...item.endpoints]]);
      }
    } else if (isComponent(item)) {
      const owner = byKey.get(item.entityKey);
      if (owner !== undefined && isEntity(owner) && isHost(owner)) {
        host = owner.key;
      }
      if (kind?.category === "component") {
        const inputs = kind.decl.healthInputs;
        byForm.push([
          "component",
          relatedToComponent(item, inputs?.linkKinds ?? [], inputs?.associationKinds ?? []),
        ]);
      }
    } else {
      if (isHost(item)) {
        host = item.key;
      }
      if (kind?.category === "entity") {
        const inputs = kind.decl.healthInputs;
        const componentKinds = inputs?.componentKinds ?? [];
        const keys: ItemKey[] = [];
        for (const component of inventory.components) {
          if (component.entityKey === item.key && componentKinds.includes(component.kind)) {
            keys.push(
              component.key,
              ...relatedToComponent(
                component,
                inputs?.linkKinds ?? [],
                inputs?.associationKinds ?? [],
              ),
            );
          }
        }
        byForm.push(["entity-components", keys]);
        if (inputs?.members === true) {
          byForm.push(["group-members", membersOf(item.key)]);
        }
      }
    }

    const vmSide = host === undefined ? new Set<ItemKey>() : vmSideOf(host);
    const related = new Set<ItemKey>();
    const excluded = new Set<ItemKey>();
    const forms = new Set<InputForm>();
    for (const [form, keys] of byForm) {
      for (const key of keys) {
        if (key === item.key || !byKey.has(key)) {
          continue;
        }
        if (vmSide.has(key)) {
          excluded.add(key);
          continue;
        }
        related.add(key);
        forms.add(form);
      }
    }
    for (const key of related) {
      excluded.delete(key);
    }
    expected.set(item.key, { related, excluded, forms });
  }
  return expected;
}

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

interface RelatedInputsCase {
  readonly registry: ExtensionRegistry;
  readonly clock: HealthClock;
  readonly configuredRules: readonly ConfiguredHealthRule[];
  /** The Inventory with its Health_Signals restamped. */
  readonly inventory: Inventory;
  readonly expected: ReadonlyMap<ItemKey, ExpectedInputs>;
  /** The chosen item, or undefined where the Inventory holds none. */
  readonly target: ItemKey | undefined;
  /** The target and its related Hall_Items, whose Health_Signals `changedOutside` keeps. */
  readonly kept: ReadonlySet<ItemKey>;
  /** `inventory` with new Health_Signals for every item outside `kept`. */
  readonly changedOutside: Inventory;
  /** `inventory` with new Health_Signals for the target's related Hall_Items only. */
  readonly changedRelated: Inventory;
}

const arbBaseRegistry: fc.Arbitrary<ExtensionRegistry> = fc.oneof(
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

/** The Inventory with new Health_Signals for the given items and nothing else changed. */
function withChangedSignals(
  inventory: Inventory,
  keys: ReadonlySet<ItemKey>,
  names: readonly string[],
  clock: HealthClock,
  tape: Tape,
): Inventory {
  const change = <T extends Item>(item: T): T =>
    keys.has(item.key) ? { ...item, healthSignals: newSignals(names, clock, tape) } : item;
  return {
    ...inventory,
    entities: inventory.entities.map(change),
    components: inventory.components.map(change),
    links: inventory.links.map(change),
  };
}

/** Whether some Host of the Inventory runs a VM. */
function hostRunsVms(inventory: Inventory): boolean {
  const hosts = new Set<EntityKey>(inventory.entities.filter(isHost).map(({ key }) => key));
  return inventory.entities.some((entity) => {
    const host = isVm(entity) ? hostKeyOf(entity) : undefined;
    return host !== undefined && hosts.has(host);
  });
}

/**
 * The cases of registries from `base`. With `hostsWithVms`, only Inventories in which a Host runs
 * VMs, and the target is an item whose inputs leave out VM-side items where there is one: about
 * one generated Inventory in eight holds a Host with VMs, and few of those relate the Host's
 * Components to its VMs' Components, so the Host exclusions need this share.
 */
function arbCaseOf(
  base: fc.Arbitrary<ExtensionRegistry>,
  hostsWithVms: boolean,
  options: HealthInputsOptions = {},
): fc.Arbitrary<RelatedInputsCase> {
  return arbHealthInputsRegistry(base, options).chain((registry) =>
    arbInventory({ registry, maxConnections: 1 })
      .map(({ inventories }) => {
        const first = inventories[0];
        if (first === undefined) {
          throw new Error("arbInventory gave no Cloud_Connection");
        }
        return first;
      })
      .filter((inventory) => !hostsWithVms || hostRunsVms(inventory))
      .chain((first) =>
        fc
          .record({
            receipts: arbInventoryReceipts(first),
            configuredRules: arbConfiguredHealthRulesFor(registry),
            targetChoice: fc.nat(),
            tape: fc.array(fc.nat({ max: TAPE_MAX }), { maxLength: 128 }),
          })
          .map((drawn) => caseOf(registry, hostsWithVms, drawn)),
      ),
  );
}

interface DrawnParts {
  readonly receipts: { readonly inventory: Inventory; readonly clock: HealthClock };
  readonly configuredRules: readonly ConfiguredHealthRule[];
  readonly targetChoice: number;
  readonly tape: readonly number[];
}

function caseOf(
  registry: ExtensionRegistry,
  preferExcluded: boolean,
  { receipts, configuredRules, targetChoice, tape: values }: DrawnParts,
): RelatedInputsCase {
  const { inventory, clock } = receipts;
  const expected = expectedInputsOf(inventory, registry);
  const keys = [...expected.keys()];
  const withRelated = keys.filter((key) => (expected.get(key)?.related.size ?? 0) > 0);
  const withExcluded = keys.filter((key) => (expected.get(key)?.excluded.size ?? 0) > 0);
  const pool =
    preferExcluded && withExcluded.length > 0
      ? withExcluded
      : withRelated.length > 0
        ? withRelated
        : keys;
  const target = pool.length > 0 ? pool[targetChoice % pool.length] : undefined;
  const related =
    target === undefined ? new Set<ItemKey>() : (expected.get(target)?.related ?? new Set());
  const kept = new Set<ItemKey>(related);
  if (target !== undefined) {
    kept.add(target);
  }
  const outside = new Set(keys.filter((key) => !kept.has(key)));
  const names = [...new Set([...healthSignalNamesOf(registry), ...HEALTH_SIGNAL_NAMES])];
  const tape = new Tape(values);
  return {
    registry,
    clock,
    configuredRules,
    inventory,
    expected,
    target,
    kept,
    changedOutside: withChangedSignals(inventory, outside, names, clock, tape),
    changedRelated: withChangedSignals(inventory, related, names, clock, tape),
  };
}

/**
 * A Host whose Health_Rules take its Fixture_Ports and the Hall_Items that Fixture_Cables and
 * Fixture_Dependency relate to them, among which the Fixture_Interfaces of its own VMs can be. A
 * membership Association_Kind such as that of the Fixture_Segments may be no input of an entity
 * kind (Req 9.37).
 */
const HOST_WITH_PORT_INPUTS: HealthInputsOptions = {
  fixedEntityInputs: new Map([
    [
      COMPUTE_KINDS.host,
      {
        componentKinds: [FIXTURE_KINDS.port],
        linkKinds: [FIXTURE_KINDS.cable],
        associationKinds: [FIXTURE_KINDS.dependency],
      },
    ],
  ]),
};

/**
 * Half the cases of any registry; the other half of the fixture registry with a Host running VMs,
 * half of those with a Host that takes the inputs of `HOST_WITH_PORT_INPUTS`.
 */
const arbRelatedInputsCase: fc.Arbitrary<RelatedInputsCase> = fc.oneof(
  { arbitrary: arbCaseOf(arbBaseRegistry, false), weight: 2 },
  { arbitrary: arbCaseOf(fc.constant(FIXTURE_REGISTRY), true), weight: 1 },
  { arbitrary: arbCaseOf(fc.constant(FIXTURE_REGISTRY), true, HOST_WITH_PORT_INPUTS), weight: 1 },
);

// ---------------------------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------------------------

function healthOf(c: RelatedInputsCase, inventory: Inventory): HealthResult {
  return computeHealth({
    inventory,
    layout: emptyLayout(),
    configuredRules: c.configuredRules,
    declarations: c.registry.declarations,
    now: c.clock.now,
    refreshIntervalMs: c.clock.refreshIntervalMs,
  });
}

/** The items whose own and related Hall_Items all keep their Health_Signals: the target among them. */
function unaffectedItems(c: RelatedInputsCase): ItemKey[] {
  return [...c.expected].flatMap(([key, { related }]) =>
    c.kept.has(key) && [...related].every((relatedKey) => c.kept.has(relatedKey)) ? [key] : [],
  );
}

const sameEntry = (a: HealthEntry | undefined, b: HealthEntry | undefined): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/** Ascending order of UTF-16 code units, as the assembled inputs use. */
function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

/** Each case builds a registry and computes health up to three times; slower while files run in parallel. */
const TEST_TIMEOUT_MS = 120_000;

describe("Feature: hall-model, Property 24: Related-signal inputs are own signals and acyclic", () => {
  it(
    "assembles each item's inputs from its own Health_Signals and only the own Health_Signals of the declared related Hall_Items, without a Host's VMs and their Components",
    () => {
      fc.assert(
        fc.property(arbRelatedInputsCase, (c) => {
          const index = buildHealthInputIndex(c.inventory, c.registry.declarations);
          const byKey = new Map<ItemKey, Item>(
            allItems(c.inventory).map((item) => [item.key, item]),
          );
          for (const item of byKey.values()) {
            const inputs = index.inputsOf(item.key);
            const expected = c.expected.get(item.key);
            expect(inputs).toBeDefined();
            expect(expected).toBeDefined();
            if (inputs === undefined || expected === undefined) {
              return;
            }
            expect(inputs.key).toBe(item.key);
            expect(inputs.kind).toBe(item.kind);
            expect(inputs.own).toStrictEqual(item.healthSignals);
            const keys = inputs.related.map(({ key }) => key);
            expect(keys).toStrictEqual([...expected.related].sort(compareKeys));
            expect(keys).not.toContain(item.key);
            for (const excluded of expected.excluded) {
              expect(keys).not.toContain(excluded);
            }
            for (const related of inputs.related) {
              const source = byKey.get(related.key);
              expect(source).toBeDefined();
              // The related Hall_Item's own Health_Signals, never its state or its own inputs.
              expect(related.kind).toBe(source?.kind);
              expect(related.signals).toStrictEqual(source?.healthSignals);
            }
          }
        }),
        { numRuns: 150 },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "keeps an item's Health_State and reason when every Health_Signal outside the item and its related Hall_Items changes",
    () => {
      fc.assert(
        fc.property(arbRelatedInputsCase, (c) => {
          const before = healthOf(c, c.inventory);
          const after = healthOf(c, c.changedOutside);
          const unaffected = unaffectedItems(c);
          if (c.target !== undefined) {
            expect(unaffected).toContain(c.target);
          }
          for (const key of unaffected) {
            expect(after.items.get(key)).toStrictEqual(before.items.get(key));
          }
        }),
        { numRuns: 150 },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "generates every form of related input, Host exclusions, related Hall_Items whose states change, and targets that their related signals change",
    () => {
      const cases = fc.sample(arbRelatedInputsCase, { numRuns: 400, seed: 2_417 });
      const forms = new Map<InputForm, number>();
      let withTarget = 0;
      let hostExclusions = 0;
      let hostComponentExclusions = 0;
      let targetExcluded = 0;
      let relatedStateChanged = 0;
      let relatedChangeTarget = 0;
      let otherRegistry = 0;
      for (const c of cases) {
        const formsOfCase = new Set<InputForm>();
        let hostExcludes = false;
        let hostComponentExcludes = false;
        for (const [key, expected] of c.expected) {
          for (const form of expected.forms) {
            formsOfCase.add(form);
          }
          if (expected.excluded.size > 0) {
            const item = allItems(c.inventory).find((candidate) => candidate.key === key);
            if (item !== undefined && isComponent(item)) {
              hostComponentExcludes = true;
            } else {
              hostExcludes = true;
            }
          }
        }
        for (const form of formsOfCase) {
          forms.set(form, (forms.get(form) ?? 0) + 1);
        }
        hostExclusions += hostExcludes ? 1 : 0;
        hostComponentExclusions += hostComponentExcludes ? 1 : 0;
        if (
          c.registry.declarations.some(
            ({ name }) => name !== COMPUTE_EXTENSION_NAME && name !== FIXTURE_EXTENSION_NAME,
          )
        ) {
          otherRegistry += 1;
        }
        const { target } = c;
        if (target !== undefined && (c.expected.get(target)?.excluded.size ?? 0) > 0) {
          // The VM-side items of the target change in `changedOutside`.
          targetExcluded += 1;
        }
        const related = target === undefined ? undefined : c.expected.get(target)?.related;
        if (target === undefined || related === undefined || related.size === 0) {
          continue;
        }
        withTarget += 1;
        const before = healthOf(c, c.inventory);
        const outside = healthOf(c, c.changedOutside);
        if (
          [...related].some((key) => before.items.get(key)?.state !== outside.items.get(key)?.state)
        ) {
          relatedStateChanged += 1;
        }
        const relatedOnly = healthOf(c, c.changedRelated);
        if (!sameEntry(before.items.get(target), relatedOnly.items.get(target))) {
          relatedChangeTarget += 1;
        }
      }
      // With this seed: 314 targets with related Hall_Items; cases with related inputs of a
      // Link 194, of a Component 212, of an entity's Components 248, and of a group entity's
      // members 159; 52 cases in which a Host's inputs and 55 in which a Host Component's inputs
      // leave out VM-side items, 64 of whose targets do; 26 in which a related Hall_Item of the
      // target changes its Health_State while the target keeps its own; 269 in which the related
      // signals alone change the target; and 21 of generated registries.
      expect(withTarget).toBeGreaterThanOrEqual(250);
      for (const form of ["link", "component", "entity-components", "group-members"] as const) {
        expect(forms.get(form) ?? 0).toBeGreaterThanOrEqual(100);
      }
      // Since Req 9.37 a Host's Fixture_Ports reach VM-side items through Fixture_Dependency,
      // which Fixture_Interfaces may hold to Fixture_Ports, and no longer through the members of
      // their Fixture_Segments.
      expect(hostExclusions).toBeGreaterThanOrEqual(30);
      expect(hostComponentExclusions).toBeGreaterThanOrEqual(30);
      expect(targetExcluded).toBeGreaterThanOrEqual(30);
      // 13 with this seed since Req 9.37, which leaves fewer related Hall_Items per target.
      expect(relatedStateChanged).toBeGreaterThanOrEqual(10);
      expect(relatedChangeTarget).toBeGreaterThanOrEqual(150);
      expect(otherRegistry).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
