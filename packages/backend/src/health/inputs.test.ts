import {
  COMPUTE_KINDS,
  type Component,
  type ConnectionId,
  type Entity,
  type ExtensionModule,
  type FieldValues,
  type HealthSignal,
  type Inventory,
  type ItemKey,
  type KindName,
  type Link,
  type PairAssociations,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_HEALTH_RULES,
  FIXTURE_KINDS,
  FIXTURE_SIGNALS,
  fixtureExtension,
} from "../../test/support/fixture-extension.js";
import { componentKey, entityKey, linkKey } from "../core/keys.js";
import { computeExtension } from "../extensions/compute.js";
import { buildExtensionRegistry, type ExtensionRegistry } from "../extensions/registry.js";
import {
  buildHealthInputIndex,
  type HealthInputs,
  inputSignalValues,
  latestReceipt,
  ruleItemInput,
} from "./inputs.js";

const conn = "conn" as ConnectionId;
const REGION = "region-1";
const ZONE = "az-1";
const e = (id: string) => entityKey(conn, id);
const c = (id: string) => componentKey(conn, id);
const l = (id: string) => linkKey(conn, id);

/** A Health_Signal received at `at`. */
function sig(name: string, value: HealthSignal["value"], at = 1_000): HealthSignal {
  return { name, value, reportedAt: at };
}

function entity(
  id: string,
  kind: KindName,
  options: {
    fields?: FieldValues;
    groups?: string[];
    pairs?: PairAssociations;
    zone?: string;
  } = {},
): Entity {
  return {
    key: e(id),
    providerId: id,
    kind,
    name: id,
    region: REGION,
    ...(options.zone === undefined ? {} : { availabilityZone: options.zone }),
    healthSignals: [sig(STATUS_SIGNAL, `ok-${id}`)],
    fields: options.fields ?? {},
    ...(options.groups === undefined ? {} : { groupEntities: options.groups.map(e) }),
    ...(options.pairs === undefined ? {} : { pairAssociations: options.pairs }),
  };
}

function component(
  id: string,
  kind: KindName,
  owner: string,
  groups: string[] = [],
  pairs?: PairAssociations,
): Component {
  return {
    key: c(id),
    providerId: id,
    kind,
    name: id,
    entityKey: e(owner),
    panelFace: kind === FIXTURE_KINDS.port ? "rear" : "front",
    healthSignals: [sig(FIXTURE_SIGNALS.linkState, `up-${id}`)],
    fields: {},
    groupEntities: groups.map(e),
    ...(pairs === undefined ? {} : { pairAssociations: pairs }),
  };
}

function cable(id: string, from: string, to: string, groups: string[] = []): Link {
  return {
    key: l(id),
    providerId: id,
    kind: FIXTURE_KINDS.cable,
    endpoints: [c(from), c(to)],
    healthSignals: [sig(FIXTURE_SIGNALS.signalLoss, 1)],
    fields: {},
    groupEntities: groups.map(e),
  };
}

const hosting = (host: string): PairAssociations => ({
  [COMPUTE_KINDS.hostingAssociation]: [e(host)],
});

/**
 * Two Hosts, each running one VM, a Fixture_Appliance, and one Fixture_Segment seg-1, whose members
 * are appliance-1's Equipment item, port-h1 of host-1, port-a2 of appliance-1, cable-1, and the
 * Fixture_Interfaces iface-1 of vm-1 (on host-1) and iface-2 of vm-2 (on host-2). cable-1 connects
 * port-h1 to port-h2, and cable-2 connects port-a1 to port-h2.
 */
function inventory(
  extra: {
    vm1Pairs?: PairAssociations;
    vm2Pairs?: PairAssociations;
    portH2Pairs?: PairAssociations;
    iface1Pairs?: PairAssociations;
    iface2Pairs?: PairAssociations;
  } = {},
): Inventory {
  return {
    connectionId: conn,
    regions: [{ name: REGION }],
    availabilityZones: [{ name: ZONE, region: REGION }],
    entities: [
      entity("host-1", COMPUTE_KINDS.host, { zone: ZONE }),
      entity("host-2", COMPUTE_KINDS.host, { zone: ZONE }),
      entity("vm-1", COMPUTE_KINDS.vm, {
        zone: ZONE,
        fields: { powerState: "Running" },
        pairs: { ...hosting("host-1"), ...extra.vm1Pairs },
      }),
      entity("vm-2", COMPUTE_KINDS.vm, {
        zone: ZONE,
        pairs: { ...hosting("host-2"), ...extra.vm2Pairs },
      }),
      entity("appliance-1", FIXTURE_KINDS.appliance, { zone: "none", groups: ["seg-1"] }),
      entity("seg-1", FIXTURE_KINDS.segment),
    ],
    components: [
      component("port-h1", FIXTURE_KINDS.port, "host-1", ["seg-1"]),
      component("port-h2", FIXTURE_KINDS.port, "host-2", [], extra.portH2Pairs),
      component("port-a1", FIXTURE_KINDS.port, "appliance-1"),
      component("port-a2", FIXTURE_KINDS.port, "appliance-1", ["seg-1"]),
      component("iface-1", FIXTURE_KINDS.interface, "vm-1", ["seg-1"], extra.iface1Pairs),
      component("iface-2", FIXTURE_KINDS.interface, "vm-2", ["seg-1"], extra.iface2Pairs),
    ],
    links: [
      cable("cable-1", "port-h1", "port-h2", ["seg-1"]),
      cable("cable-2", "port-a1", "port-h2"),
    ],
  };
}

/** The registry of the modules, with the fixture Extension enabled where `modules` holds it. */
function registryOf(modules: readonly ExtensionModule[]): ExtensionRegistry {
  const withFixture = modules.some(
    ({ declaration }) => declaration.name === FIXTURE_EXTENSION_NAME,
  );
  const result = buildExtensionRegistry(
    withFixture ? { extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } } } : {},
    modules,
  );
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  }
  return result.registry;
}

const fixtureRegistry = registryOf([computeExtension, fixtureExtension]);

/**
 * A variant in which the Health_Rules of Host take its Fixture_Ports and the Hall_Items that
 * Fixture_Cables and Fixture_Dependency relate to them, and those of Fixture_Port also take
 * Fixture_Dependency, which a Fixture_Port may hold or be the other end of.
 */
function widenedRegistry(): ExtensionRegistry {
  const compute = computeExtension.declaration;
  const fixture = fixtureExtension.declaration;
  const widenedCompute: ExtensionModule = {
    ...computeExtension,
    declaration: {
      ...compute,
      entityKinds: compute.entityKinds.map((kind) =>
        kind.name === COMPUTE_KINDS.host
          ? {
              ...kind,
              healthInputs: {
                componentKinds: [FIXTURE_KINDS.port],
                linkKinds: [FIXTURE_KINDS.cable],
                associationKinds: [FIXTURE_KINDS.dependency],
              },
            }
          : kind,
      ),
    },
  };
  const widenedFixture: ExtensionModule = {
    ...fixtureExtension,
    declaration: {
      ...fixture,
      componentKinds: fixture.componentKinds.map((kind) =>
        kind.name === FIXTURE_KINDS.port
          ? {
              ...kind,
              healthInputs: {
                linkKinds: [FIXTURE_KINDS.cable],
                associationKinds: [FIXTURE_KINDS.dependency],
              },
            }
          : kind,
      ),
      associationKinds: fixture.associationKinds.map((kind) =>
        kind.name === FIXTURE_KINDS.dependency && kind.holderKinds !== undefined
          ? {
              ...kind,
              holderKinds: [...kind.holderKinds, FIXTURE_KINDS.port, FIXTURE_KINDS.interface],
              otherEndKinds: [...kind.otherEndKinds, FIXTURE_KINDS.port],
            }
          : kind,
      ),
    },
  };
  return registryOf([widenedCompute, widenedFixture]);
}

function inputsOf(inv: Inventory, registry: ExtensionRegistry, key: ItemKey): HealthInputs {
  const inputs = buildHealthInputIndex(inv, registry.declarations).inputsOf(key);
  if (inputs === undefined) {
    throw new Error(`no inputs for ${key}`);
  }
  return inputs;
}

const relatedKeys = (inputs: HealthInputs) => inputs.related.map(({ key }) => key);

/** The own Health_Signals of the item with that key in the Inventory. */
function ownSignalsOf(inv: Inventory, key: ItemKey): readonly HealthSignal[] | undefined {
  return [...inv.entities, ...inv.components, ...inv.links].find((item) => item.key === key)
    ?.healthSignals;
}

describe("buildHealthInputIndex: the fixture Extension", () => {
  const inv = inventory();

  it("gives a Link of a Link_Kind with connectedComponents its two Components (Req 4.17)", () => {
    const inputs = inputsOf(inv, fixtureRegistry, l("cable-1"));
    expect(inputs.own).toBe(inv.links[0]?.healthSignals);
    expect(relatedKeys(inputs)).toEqual([c("port-h1"), c("port-h2")]);
    expect(inputs.related.map(({ kind }) => kind)).toEqual([
      FIXTURE_KINDS.port,
      FIXTURE_KINDS.port,
    ]);
  });

  it("gives a Component the other ends of its Links, and nothing through its group entities (Req 4.18, 9.37)", () => {
    expect(relatedKeys(inputsOf(inv, fixtureRegistry, c("port-h2")))).toEqual([
      c("port-a1"),
      c("port-h1"),
    ]);
    // port-a2 has no Link. It is a member of seg-1, but the other members of a group entity are
    // no inputs of a Component: seg-1 takes the Health_Signals of its members instead.
    expect(relatedKeys(inputsOf(inv, fixtureRegistry, c("port-a2")))).toEqual([]);
    // port-h1 of host-1: port-h2 through cable-1, and nothing through seg-1. The describe on pair
    // Association_Kinds below shows that the VMs of a Host are left out (Req 4.6).
    expect(relatedKeys(inputsOf(inv, fixtureRegistry, c("port-h1")))).toEqual([c("port-h2")]);
  });

  it("gives an entity its Components of the named kinds and the Hall_Items related to them (Req 4.19)", () => {
    const inputs = inputsOf(inv, fixtureRegistry, e("appliance-1"));
    // port-a1 and port-a2, and port-h2 through cable-2; nothing through seg-1, of which port-a2
    // and appliance-1 are members.
    expect(relatedKeys(inputs)).toEqual([c("port-a1"), c("port-a2"), c("port-h2")]);
  });

  it("gives a group entity its members, an Equipment item by its entity's own signals (Req 4.20)", () => {
    const inputs = inputsOf(inv, fixtureRegistry, e("seg-1"));
    expect(relatedKeys(inputs)).toEqual([
      e("appliance-1"),
      l("cable-1"),
      c("iface-1"),
      c("iface-2"),
      c("port-a2"),
      c("port-h1"),
    ]);
    const appliance = inputs.related.find(({ key }) => key === e("appliance-1"));
    expect(appliance?.kind).toBe(FIXTURE_KINDS.appliance);
    expect(appliance?.signals).toBe(ownSignalsOf(inv, e("appliance-1")));
  });

  it("takes only the own Health_Signals of related items, never their related inputs", () => {
    for (const key of [e("appliance-1"), e("seg-1"), c("port-h1"), l("cable-1")]) {
      for (const item of inputsOf(inv, fixtureRegistry, key).related) {
        expect(item.signals).toBe(ownSignalsOf(inv, item.key));
      }
    }
  });

  it("gives kinds without health inputs their own Health_Signals only", () => {
    for (const key of [e("host-1"), e("vm-1"), c("iface-1"), e("seg-1")]) {
      const inputs = inputsOf(inv, fixtureRegistry, key);
      expect(inputs.own).toBe(ownSignalsOf(inv, key));
    }
    expect(inputsOf(inv, fixtureRegistry, e("host-1")).related).toEqual([]);
    expect(inputsOf(inv, fixtureRegistry, e("vm-1")).related).toEqual([]);
    expect(inputsOf(inv, fixtureRegistry, c("iface-1")).related).toEqual([]);
  });

  it("gives own Health_Signals only for kinds that no enabled declaration declares", () => {
    const computeOnly = registryOf([computeExtension]);
    expect(inputsOf(inv, computeOnly, l("cable-1")).related).toEqual([]);
    expect(inputsOf(inv, computeOnly, e("seg-1")).related).toEqual([]);
  });

  it("returns undefined for a key that the Inventory does not hold", () => {
    expect(
      buildHealthInputIndex(inv, fixtureRegistry.declarations).inputsOf(e("missing")),
    ).toBeUndefined();
  });

  it("does not depend on the order of the Inventory's lists", () => {
    const reversed: Inventory = {
      ...inv,
      entities: [...inv.entities].reverse(),
      components: [...inv.components].reverse(),
      links: [...inv.links].reverse(),
    };
    const forward = buildHealthInputIndex(inv, fixtureRegistry.declarations);
    const backward = buildHealthInputIndex(reversed, fixtureRegistry.declarations);
    for (const item of [...inv.entities, ...inv.components, ...inv.links]) {
      expect(backward.inputsOf(item.key)).toEqual(forward.inputsOf(item.key));
    }
  });
});

describe("buildHealthInputIndex: pair Association_Kinds and the inputs of a Host", () => {
  const registry = widenedRegistry();
  // vm-1 (on host-1) and vm-2 (on host-2) hold Fixture_Dependency to port-h1, and so do their
  // Fixture_Interfaces iface-1 and iface-2; port-h2 (of host-2) holds it to vm-1.
  const dependsOn = (key: ItemKey): PairAssociations => ({ [FIXTURE_KINDS.dependency]: [key] });
  const inv = inventory({
    vm1Pairs: dependsOn(c("port-h1")),
    vm2Pairs: dependsOn(c("port-h1")),
    portH2Pairs: dependsOn(e("vm-1")),
    iface1Pairs: dependsOn(c("port-h1")),
    iface2Pairs: dependsOn(c("port-h1")),
  });

  it("relates a Component to the holders that name it and to the other ends it holds", () => {
    // port-h1 is the other end of the relationships of vm-1, vm-2, iface-1, and iface-2; vm-1
    // runs on host-1, the Host of port-h1, so vm-1 and its iface-1 are left out (Req 4.18).
    // port-h2 comes through cable-1.
    expect(relatedKeys(inputsOf(inv, registry, c("port-h1")))).toEqual([
      c("iface-2"),
      c("port-h2"),
      e("vm-2"),
    ]);
    // port-h2 holds a relationship to vm-1, which runs on host-1, not on port-h2's host-2.
    expect(relatedKeys(inputsOf(inv, registry, c("port-h2")))).toEqual([
      c("port-a1"),
      c("port-h1"),
      e("vm-1"),
    ]);
  });

  it("leaves the Host's VMs and their Components out of the inputs of the Host (Req 4.6)", () => {
    const keys = relatedKeys(inputsOf(inv, registry, e("host-1")));
    // port-h1 of host-1, port-h2 through cable-1, and vm-2 and iface-2, which name port-h1; not
    // vm-1 and iface-1, which name port-h1 too but belong to a VM on host-1.
    expect(keys).toEqual([c("iface-2"), c("port-h1"), c("port-h2"), e("vm-2")]);
    expect(keys).not.toContain(e("vm-1"));
    expect(keys).not.toContain(c("iface-1"));
  });

  it("leaves the inputs of a Host unchanged by the Health_Signals of its VMs", () => {
    const faulty: Inventory = {
      ...inv,
      entities: inv.entities.map((item) =>
        item.key === e("vm-1")
          ? { ...item, healthSignals: [sig(STATUS_SIGNAL, "fault", 5_000)] }
          : item,
      ),
      components: inv.components.map((item) =>
        item.key === c("iface-1")
          ? { ...item, healthSignals: [sig(STATUS_SIGNAL, "fault", 5_000)] }
          : item,
      ),
    };
    for (const key of [e("host-1"), c("port-h1")]) {
      expect(inputsOf(faulty, registry, key)).toEqual(inputsOf(inv, registry, key));
    }
  });
});

describe("views of the inputs", () => {
  const inputs: HealthInputs = {
    key: c("port-1"),
    kind: FIXTURE_KINDS.port,
    own: [sig(FIXTURE_SIGNALS.linkState, "up", 100), sig(FIXTURE_SIGNALS.errorRate, 0.5, 300)],
    related: [
      {
        key: c("port-2"),
        kind: FIXTURE_KINDS.port,
        signals: [sig(FIXTURE_SIGNALS.linkState, "down", 200)],
      },
      { key: e("seg-1"), kind: FIXTURE_KINDS.segment, signals: [] },
    ],
  };

  it("finds the latest receipt time among own and related signals", () => {
    expect(latestReceipt(inputs)).toBe(300);
    expect(latestReceipt({ ...inputs, own: [] })).toBe(200);
    expect(latestReceipt({ ...inputs, own: [], related: [] })).toBeUndefined();
  });

  it("lists every input value with the key of its item, own values first", () => {
    expect(inputSignalValues(inputs)).toEqual([
      { itemKey: c("port-1"), signal: FIXTURE_SIGNALS.linkState, value: "up" },
      { itemKey: c("port-1"), signal: FIXTURE_SIGNALS.errorRate, value: 0.5 },
      { itemKey: c("port-2"), signal: FIXTURE_SIGNALS.linkState, value: "down" },
    ]);
  });

  it("gives a default Health_Rule's condition the values by name, the fields, and the related values", () => {
    const fields = { mac: "02:00:00:00:00:01" };
    expect(ruleItemInput(inputs, fields)).toEqual({
      own: { [FIXTURE_SIGNALS.linkState]: "up", [FIXTURE_SIGNALS.errorRate]: 0.5 },
      fields,
      related: [
        {
          key: c("port-2"),
          kind: FIXTURE_KINDS.port,
          signals: { [FIXTURE_SIGNALS.linkState]: "down" },
        },
        { key: e("seg-1"), kind: FIXTURE_KINDS.segment, signals: {} },
      ],
    });
  });

  it("feeds the fixture's relatedPortDown rule through the registry", () => {
    const rule = fixtureRegistry
      .healthRulesFor(FIXTURE_KINDS.port)
      .find(({ id }) => id === FIXTURE_HEALTH_RULES.relatedPortDown);
    expect(rule?.matches(ruleItemInput(inputs, {}))).toBe(true);
    expect(rule?.matches(ruleItemInput({ ...inputs, related: [] }, {}))).toBe(false);
  });
});
