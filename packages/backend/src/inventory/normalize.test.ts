// Example-based unit tests of Inventory normalization (task 4.1). Property 29 is task 4.5.
import {
  type CapabilitySet,
  COMPUTE_FEATURE_IDS,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ConnectionId,
  type ExtensionModule,
  type FeatureId,
  type FieldValues,
  hostKeyOf,
  isVm,
  type KindName,
  type ProviderId,
  type RawComponent,
  type RawEntity,
  type RawFallbackResource,
  type RawInventory,
  type RawLink,
  STATUS_SIGNAL,
  type TopologyItem,
  type VmFields,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_FEATURES,
  FIXTURE_KINDS,
  fixtureExtension,
} from "../../test/support/fixture-extension.js";
import { componentKey, entityKey, linkKey } from "../core/keys.js";
import { COMPUTE_EXTENSION_NAME, computeExtension } from "../extensions/compute.js";
import {
  buildExtensionRegistry,
  type ExtensionRegistry,
  type ExtensionRegistryResult,
  type RegistryConfig,
} from "../extensions/registry.js";
import { type NormalizeResult, normalize, type StructureProblem } from "./normalize.js";

// ---------------------------------------------------------------------------------------------
// Registries
// ---------------------------------------------------------------------------------------------

function registryOf(result: ExtensionRegistryResult): ExtensionRegistry {
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  }
  return result.registry;
}

/** The Compute_Extension and the fixture Extension. */
const registry = registryOf(
  buildExtensionRegistry({ extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } } }, [
    computeExtension,
    fixtureExtension,
  ]),
);

const kind = (name: string) => name as KindName;
const BOX = {
  box: kind("Box"),
  unit: kind("Box_Unit"),
  rack: kind("Box_Rack"),
  port: kind("Box_Port"),
  peer: kind("Box_Peer"),
};
const BOX_FEATURE = "boxes" as FeatureId;

/**
 * A test-only Extension that names no kind of the Compute_Extension, so it stays enabled while the
 * Compute_Extension is disabled, and whose pair Association_Kind has a Component_Kind as its holder.
 */
const boxExtension: ExtensionModule = {
  declaration: {
    name: "Box",
    enabledByDefault: true,
    entityKinds: [{ name: BOX.box, fields: [], healthSignals: [] }],
    equipmentKinds: [
      {
        name: BOX.unit,
        entityKind: BOX.box,
        height: 1,
        rackKinds: [BOX.rack],
        appearanceId: "box",
      },
    ],
    rackKinds: [
      {
        name: BOX.rack,
        declaredSlotCount: 10,
        equipmentKinds: [BOX.unit],
        overviewAppearanceId: "box-rack",
      },
    ],
    componentKinds: [
      {
        name: BOX.port,
        equipmentKinds: [BOX.unit],
        panelFace: "rear",
        countsTowardEquipment: false,
        fields: [],
        healthSignals: [],
        appearanceId: "box-port",
      },
    ],
    linkKinds: [],
    associationKinds: [
      { name: BOX.peer, holderKinds: [BOX.port], otherEndKinds: [BOX.unit], feature: BOX_FEATURE },
    ],
    healthRules: [],
    settings: [],
    operations: [],
    capabilityFeatures: [{ id: BOX_FEATURE, kinds: [BOX.box, BOX.port], operations: [] }],
    topologyEntries: [],
  },
  conditions: {},
  providerSupports: {},
};

function boxRegistry(config: RegistryConfig = {}): ExtensionRegistry {
  return registryOf(buildExtensionRegistry(config, [computeExtension, boxExtension]));
}

const allFeatures = (of: ExtensionRegistry): CapabilitySet => of.features.map(({ id }) => id);

// ---------------------------------------------------------------------------------------------
// Raw items
// ---------------------------------------------------------------------------------------------

const CONN = "conn-1" as ConnectionId;
const RECEIVED_AT = 1_790_000_000_000;

const key = (id: string) => entityKey(CONN, id);
const cKey = (id: string) => componentKey(CONN, id);
const lKey = (id: string) => linkKey(CONN, id);

function pairs(...entries: [KindName, string[]][]): Record<KindName, ProviderId[]> {
  const result: Record<KindName, ProviderId[]> = {};
  for (const [name, ids] of entries) {
    result[name] = ids;
  }
  return result;
}

interface EntityOptions {
  region?: string;
  zone?: string;
  name?: string;
  fields?: FieldValues;
  groups?: string[];
  pairs?: Record<KindName, ProviderId[]>;
}

function entity(kindName: KindName, id: string, options: EntityOptions = {}): RawEntity {
  return {
    providerId: id,
    kind: kindName,
    name: options.name ?? id,
    region: options.region ?? "r1",
    ...(options.zone !== undefined ? { availabilityZone: options.zone } : {}),
    healthSignals: [{ name: STATUS_SIGNAL, value: "ok" }],
    fields: options.fields ?? {},
    ...(options.groups !== undefined ? { groupEntities: options.groups } : {}),
    ...(options.pairs !== undefined ? { pairAssociations: options.pairs } : {}),
  };
}

const VM_FIELDS: VmFields = {
  powerState: "Running",
  vcpuCount: 2,
  memoryBytes: 4_294_967_296,
  ipAddresses: ["10.0.0.5"],
  lastPowerChange: 1_789_000_000_000,
};

const host = (id: string, options: EntityOptions = {}) =>
  entity(COMPUTE_KINDS.host, id, { zone: "r1a", ...options });
const vm = (id: string, options: EntityOptions = {}) =>
  entity(COMPUTE_KINDS.vm, id, { zone: "r1a", fields: VM_FIELDS, ...options });
const appliance = (id: string, options: EntityOptions = {}) =>
  entity(FIXTURE_KINDS.appliance, id, { zone: "r1a", ...options });
const segment = (id: string, options: EntityOptions = {}) =>
  entity(FIXTURE_KINDS.segment, id, options);

function component(
  kindName: KindName,
  id: string,
  entityId: string,
  options: { groups?: string[]; pairs?: Record<KindName, ProviderId[]> } = {},
): RawComponent {
  return {
    providerId: id,
    kind: kindName,
    name: id,
    entityProviderId: entityId,
    healthSignals: [{ name: "linkState", value: "up" }],
    fields: {},
    ...(options.groups !== undefined ? { groupEntities: options.groups } : {}),
    ...(options.pairs !== undefined ? { pairAssociations: options.pairs } : {}),
  };
}

const port = (id: string, entityId: string, options: { groups?: string[] } = {}) =>
  component(FIXTURE_KINDS.port, id, entityId, options);
const iface = (id: string, entityId: string) => component(FIXTURE_KINDS.interface, id, entityId);

function cable(id: string, a: string, b: string, groups?: string[]): RawLink {
  return {
    providerId: id,
    kind: FIXTURE_KINDS.cable,
    endpoints: [a, b],
    healthSignals: [{ name: "signalLoss", value: 0.5 }],
    fields: { lengthMeters: 3 },
    ...(groups !== undefined ? { groupEntities: groups } : {}),
  };
}

function rawInventory(parts: Partial<RawInventory>): RawInventory {
  return {
    order: { basis: "sequence", value: 1 },
    regions: [],
    availabilityZones: [],
    entities: [],
    components: [],
    links: [],
    fallbackResources: [],
    incompleteReads: [],
    ...parts,
  };
}

interface RunOptions {
  topology?: TopologyItem[];
  registry?: ExtensionRegistry;
  capabilitySet?: CapabilitySet;
}

function run(raw: Partial<RawInventory>, options: RunOptions = {}): NormalizeResult {
  const used = options.registry ?? registry;
  return normalize({
    raw: rawInventory(raw),
    topology: options.topology ?? [],
    registry: used,
    capabilitySet: options.capabilitySet ?? allFeatures(used),
    connectionId: CONN,
    receivedAt: RECEIVED_AT,
  });
}

function problemsOf<K extends StructureProblem["kind"]>(
  result: NormalizeResult,
  problemKind: K,
): Extract<StructureProblem, { kind: K }>[] {
  return result.problems.filter(
    (problem): problem is Extract<StructureProblem, { kind: K }> => problem.kind === problemKind,
  );
}

function entityOf(result: NormalizeResult, id: string) {
  return result.inventory.entities.find((item) => item.key === key(id));
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("normalize", () => {
  it("keys every item through one path and stamps every Health_Signal with the receipt time (Req 2.7, 2.9)", () => {
    const result = run({
      regions: [{ name: "r1" }],
      availabilityZones: [{ name: "r1a", region: "r1" }],
      entities: [
        vm("v1", { pairs: pairs([COMPUTE_KINDS.hostingAssociation, ["h1"]]) }),
        host("h1"),
        appliance("a1", { zone: "none" }),
      ],
      components: [port("p1", "h1"), port("p2", "a1"), iface("i1", "v1")],
      links: [cable("c1", "p1", "p2")],
    });

    const { inventory } = result;
    expect(inventory.connectionId).toBe(CONN);
    expect(inventory.entities.map(({ key: itemKey }) => itemKey)).toEqual([
      key("a1"),
      key("h1"),
      key("v1"),
    ]);
    for (const item of [...inventory.entities, ...inventory.components, ...inventory.links]) {
      expect(item.healthSignals.length).toBeGreaterThan(0);
      for (const signal of item.healthSignals) {
        expect(signal.reportedAt).toBe(RECEIVED_AT);
      }
    }
    // Hosts and VMs carry `status` among their Health_Signals, as every other entity carries its own.
    expect(entityOf(result, "h1")?.healthSignals).toEqual([
      { name: STATUS_SIGNAL, value: "ok", reportedAt: RECEIVED_AT },
    ]);
    const vmEntity = entityOf(result, "v1");
    expect(vmEntity?.fields).toEqual(VM_FIELDS);
    expect(vmEntity !== undefined && isVm(vmEntity) ? hostKeyOf(vmEntity) : undefined).toBe(
      key("h1"),
    );
    expect(inventory.components).toEqual([
      expect.objectContaining({ key: cKey("i1"), entityKey: key("v1"), panelFace: "front" }),
      expect.objectContaining({ key: cKey("p1"), entityKey: key("h1"), panelFace: "rear" }),
      expect.objectContaining({ key: cKey("p2"), entityKey: key("a1"), groupEntities: [] }),
    ]);
    expect(inventory.links).toEqual([
      expect.objectContaining({ key: lKey("c1"), endpoints: [cKey("p1"), cKey("p2")] }),
    ]);
    expect(result.problems).toEqual([]);
    expect(result.incompleteData).toEqual([]);
    expect(result.superseded).toEqual([]);
  });

  it("gives the same result whatever order the items are reported in", () => {
    const raw: Partial<RawInventory> = {
      regions: [{ name: "r2" }, { name: "r1" }],
      availabilityZones: [
        { name: "r1b", region: "r1" },
        { name: "r1a", region: "r1" },
      ],
      entities: [
        host("h1"),
        host("h2", { zone: "r1b" }),
        vm("v1", { pairs: pairs([COMPUTE_KINDS.hostingAssociation, ["h2"]]) }),
        segment("s1", { name: "beta" }),
        segment("s1", { name: "alpha" }),
      ],
      components: [port("p2", "h2", { groups: ["s1"] }), port("p1", "h1"), port("p0", "ghost")],
      links: [cable("c2", "p1", "p0"), cable("c1", "p1", "p2")],
    };
    const reverse = <T>(list: readonly T[] | undefined): T[] => [...(list ?? [])].reverse();
    const reversed: Partial<RawInventory> = {
      regions: reverse(raw.regions),
      availabilityZones: reverse(raw.availabilityZones),
      entities: reverse(raw.entities),
      components: reverse(raw.components),
      links: reverse(raw.links),
    };

    const result = run(raw);
    expect(run(reversed)).toEqual(result);
    expect(result.problems.length).toBeGreaterThan(0);
  });

  it("adds the Region and Availability_Zone of every kept entity to the reported ones, each once (Req 2.10)", () => {
    const resource: RawFallbackResource = {
      providerId: "res1",
      providerType: "fixture::disk",
      name: "disk-1",
      region: "r4",
      availabilityZone: "none",
      healthSignals: [],
      fields: { resourceType: "fixture::disk" },
    };
    const result = run({
      regions: [{ name: "r1" }],
      availabilityZones: [
        { name: "r1a", region: "r1" },
        { name: "r1a", region: "r1" },
      ],
      // No Host and no VM (design choice 15).
      entities: [
        appliance("a1", { region: "r2", zone: "r2a" }),
        appliance("a2", { region: "r2", zone: "r2a" }),
        segment("s1", { region: "r3" }),
      ],
      fallbackResources: [resource],
    });

    expect(result.inventory.regions).toEqual([
      { name: "r1" },
      { name: "r2" },
      { name: "r3" },
      { name: "r4" },
    ]);
    expect(result.inventory.availabilityZones).toEqual([
      { name: "r1a", region: "r1" },
      { name: "r2a", region: "r2" },
    ]);
    // The fallback-kind resource is an entity of the fallback kind, its type in its fields.
    expect(entityOf(result, "res1")).toMatchObject({
      kind: FIXTURE_KINDS.resource,
      region: "r4",
      availabilityZone: "none",
      fields: { resourceType: "fixture::disk" },
    });
    expect(result.inventory.entities).toHaveLength(4);
    expect(result.problems).toEqual([]);
  });

  it("keeps no Host and no VM while the Compute_Extension is disabled (Req 9.11, 9.34)", () => {
    const withoutCompute = boxRegistry({
      extensions: { [COMPUTE_EXTENSION_NAME]: { enabled: false } },
    });
    const result = run(
      {
        regions: [{ name: "r0" }],
        entities: [
          host("h1"),
          vm("v1", { pairs: pairs([COMPUTE_KINDS.hostingAssociation, ["h1"]]) }),
          entity(BOX.box, "b1", { region: "r2", zone: "r2a" }),
        ],
      },
      {
        registry: withoutCompute,
        // Even where a misbehaving adapter claims the features of the Compute_Extension.
        capabilitySet: [...allFeatures(withoutCompute), ...COMPUTE_FEATURE_IDS],
      },
    );

    expect(result.inventory.entities.map(({ key: itemKey }) => itemKey)).toEqual([key("b1")]);
    expect(result.inventory.regions).toEqual([{ name: "r0" }, { name: "r2" }]);
    expect(result.inventory.availabilityZones).toEqual([{ name: "r2a", region: "r2" }]);
    expect(result.problems).toEqual([]);
  });

  it("keeps only Topology_Definition items of a kind whose feature the Capability_Set lacks (Req 9.10)", () => {
    const capabilitySet = allFeatures(registry).filter(
      (feature) => feature !== FIXTURE_FEATURES.appliances && feature !== COMPUTE_FEATURES.hosts,
    );
    const result = run(
      {
        entities: [
          host("h1"),
          vm("v1", { pairs: pairs([COMPUTE_KINDS.hostingAssociation, ["h1"]]) }),
          appliance("a1"),
        ],
        components: [port("p1", "a1"), port("p2", "a1")],
        links: [cable("c1", "p1", "p2")],
      },
      {
        capabilitySet,
        topology: [
          { category: "entity", ...appliance("a2") },
          { category: "component", ...port("tp1", "a2") },
        ],
      },
    );

    expect(result.inventory.entities.map(({ key: itemKey }) => itemKey)).toEqual([
      key("a2"),
      key("v1"),
    ]);
    // The Hosting_Association belongs to `hosts`, so the VM keeps none, and nothing is recorded.
    expect(entityOf(result, "v1")?.pairAssociations).toBeUndefined();
    expect(result.inventory.components.map(({ key: itemKey }) => itemKey)).toEqual([cKey("tp1")]);
    expect(result.inventory.links).toEqual([]);
    expect(result.problems).toEqual([]);
  });

  it("lets reported items and reported memberships supersede Topology_Definition items", () => {
    const topologyAppliance: TopologyItem = {
      category: "entity",
      ...appliance("a1", { name: "from-topology" }),
    };
    const supersededMembership: TopologyItem = {
      category: "membership",
      associationKind: FIXTURE_KINDS.segmentMembership,
      memberProviderId: "p1",
      groupEntityProviderId: "s1",
    };
    const keptMembership: TopologyItem = {
      category: "membership",
      associationKind: FIXTURE_KINDS.segmentMembership,
      memberProviderId: "p2",
      groupEntityProviderId: "s1",
    };
    const result = run(
      {
        entities: [appliance("a1", { name: "reported" }), segment("s1"), segment("s2")],
        components: [port("p1", "a1", { groups: ["s2"] }), port("p2", "a1")],
      },
      {
        topology: [
          topologyAppliance,
          { category: "entity", ...appliance("a2") },
          supersededMembership,
          keptMembership,
        ],
      },
    );

    expect(entityOf(result, "a1")?.name).toBe("reported");
    expect(entityOf(result, "a2")).toBeDefined();
    expect(result.superseded).toEqual([topologyAppliance, supersededMembership]);
    const groupsOf = (id: string) =>
      result.inventory.components.find((item) => item.key === cKey(id))?.groupEntities;
    expect(groupsOf("p1")).toEqual([key("s2")]);
    expect(groupsOf("p2")).toEqual([key("s1")]);
    expect(result.problems).toEqual([]);
  });

  it("skips and records each item whose provider identifier repeats another's (Req 2.7)", () => {
    const result = run({
      entities: [host("h1"), appliance("a1"), segment("s1", { name: "beta" }), segment("s1")],
      components: [port("a1", "h1")],
    });

    expect(result.inventory.entities.map(({ key: itemKey }) => itemKey)).toEqual([
      key("a1"),
      key("h1"),
      key("s1"),
    ]);
    expect(entityOf(result, "a1")?.kind).toBe(FIXTURE_KINDS.appliance);
    expect(result.inventory.components).toEqual([]);
    expect(
      problemsOf(result, "duplicate-provider-id-skipped").map(
        ({ key: itemKey, providerId, itemKind }) => [itemKey, providerId, itemKind],
      ),
    ).toEqual([
      [key("a1"), "a1", FIXTURE_KINDS.port],
      [key("s1"), "s1", FIXTURE_KINDS.segment],
    ]);
    expect(result.problems).toHaveLength(2);
  });

  it("skips and records each Component without exactly one entity whose Equipment_Kind it lists (Req 9.13, 9.15)", () => {
    const result = run({
      entities: [host("h1"), vm("v1"), segment("s1")],
      components: [
        port("p-ok", "h1"),
        port("p-orphan", "ghost"),
        port("p-vm", "v1"),
        iface("i-host", "h1"),
        port("p-segment", "s1"),
      ],
    });

    expect(result.inventory.components.map(({ key: itemKey }) => itemKey)).toEqual([cKey("p-ok")]);
    expect(
      problemsOf(result, "component-skipped").map(
        ({ componentKey: itemKey, entityKeys, reason }) => [itemKey, entityKeys, reason],
      ),
    ).toEqual([
      [cKey("i-host"), [key("h1")], "equipment-kind-not-listed"],
      [cKey("p-orphan"), [key("ghost")], "no-entity"],
      [cKey("p-segment"), [key("s1")], "equipment-kind-not-listed"],
      [cKey("p-vm"), [key("v1")], "equipment-kind-not-listed"],
    ]);
    expect(result.problems).toHaveLength(4);
  });

  it("skips and records each Link with a missing or wrong-kind Component, a self-connection, or two Data_Halls (Req 9.14, 9.16)", () => {
    const result = run({
      entities: [host("h1"), host("h2", { region: "r2", zone: "r2a" }), vm("v1"), segment("s1")],
      components: [
        port("p1", "h1"),
        port("p2", "h1"),
        port("p3", "h2"),
        port("p-orphan", "ghost"),
        iface("i1", "v1"),
      ],
      links: [
        cable("c-ok", "p1", "p2"),
        cable("c-absent", "p1", "nothing"),
        cable("c-skipped", "p-orphan", "p1"),
        cable("c-kind", "p1", "i1"),
        cable("c-self", "p1", "p1", ["s1"]),
        cable("c-halls", "p1", "p3"),
      ],
    });

    expect(result.inventory.links.map(({ key: itemKey }) => itemKey)).toEqual([lKey("c-ok")]);
    expect(
      problemsOf(result, "link-skipped").map(({ linkKey: itemKey, reason }) => [itemKey, reason]),
    ).toEqual([
      [lKey("c-absent"), "component-absent"],
      [lKey("c-halls"), "different-data-halls"],
      [lKey("c-kind"), "component-kind-not-listed"],
      [lKey("c-self"), "self-connection"],
      [lKey("c-skipped"), "component-absent"],
    ]);
    // The skipped Link is not in the Inventory, so its membership is recorded too.
    expect(problemsOf(result, "membership-skipped")).toEqual([
      expect.objectContaining({
        memberKey: lKey("c-self"),
        groupEntityKey: key("s1"),
        reason: "member-absent",
      }),
    ]);
  });

  it("skips and records each membership whose member kind, group entity, or group entity kind is wrong (Req 9.24)", () => {
    const result = run(
      {
        entities: [host("h1"), segment("s1"), appliance("a1"), appliance("a2", { groups: ["s1"] })],
        components: [port("p1", "h1", { groups: ["s1", "ghost", "a1"] }), port("p2", "h1")],
        links: [cable("c1", "p1", "p2", ["s1"])],
      },
      {
        topology: [
          {
            category: "membership",
            associationKind: FIXTURE_KINDS.segmentMembership,
            memberProviderId: "nothing",
            groupEntityProviderId: "s1",
          },
          {
            category: "membership",
            associationKind: FIXTURE_KINDS.segmentMembership,
            memberProviderId: "p2",
            groupEntityProviderId: "a1",
          },
        ],
      },
    );

    expect(
      result.inventory.components.find(({ key: k }) => k === cKey("p1"))?.groupEntities,
    ).toEqual([key("s1")]);
    expect(
      result.inventory.components.find(({ key: k }) => k === cKey("p2"))?.groupEntities,
    ).toEqual([]);
    expect(result.inventory.links[0]?.groupEntities).toEqual([key("s1")]);
    expect(entityOf(result, "a2")?.groupEntities).toBeUndefined();
    expect(
      problemsOf(result, "membership-skipped").map(({ memberKey, groupEntityKey, reason }) => [
        memberKey,
        groupEntityKey,
        reason,
      ]),
    ).toEqual([
      [key("a2"), key("s1"), "member-kind-not-allowed"],
      [cKey("p1"), key("a1"), "group-entity-kind-mismatch"],
      [cKey("p1"), key("ghost"), "group-entity-absent"],
      [key("nothing"), key("s1"), "member-absent"],
      [cKey("p2"), key("a1"), "group-entity-kind-mismatch"],
    ]);
    expect(result.problems).toHaveLength(5);
  });

  it("keys pair relationships, keeps one across Data_Halls, and skips and records the invalid ones (Req 9.32)", () => {
    const result = run({
      entities: [
        host("h1", { pairs: pairs([FIXTURE_KINDS.dependency, ["a-r2"]]) }),
        appliance("a-r2", { region: "r2", zone: "r2a" }),
        segment("s1"),
        vm("v1", { pairs: pairs([FIXTURE_KINDS.dependency, ["a-r2", "ghost", "s1", "i1"]]) }),
        vm("v2", { pairs: pairs([COMPUTE_KINDS.hostingAssociation, ["a-r2"]]) }),
        vm("v3", { pairs: pairs([COMPUTE_KINDS.hostingAssociation, ["h1"]]) }),
      ],
      components: [port("p1", "h1"), iface("i1", "v1")],
    });

    expect(entityOf(result, "v1")?.pairAssociations).toEqual({
      [FIXTURE_KINDS.dependency]: [key("a-r2")],
    });
    expect(entityOf(result, "v2")?.pairAssociations).toBeUndefined();
    expect(entityOf(result, "v3")?.pairAssociations).toEqual({
      [COMPUTE_KINDS.hostingAssociation]: [key("h1")],
    });
    expect(entityOf(result, "h1")?.pairAssociations).toBeUndefined();
    expect(
      problemsOf(result, "pair-association-skipped").map(({ associationKind, keys, reason }) => [
        associationKind,
        keys,
        reason,
      ]),
    ).toEqual([
      [FIXTURE_KINDS.dependency, [key("h1"), key("a-r2")], "holder-kind-not-allowed"],
      [FIXTURE_KINDS.dependency, [key("v1"), key("ghost")], "other-end-absent"],
      [FIXTURE_KINDS.dependency, [key("v1"), cKey("i1")], "other-end-kind-not-allowed"],
      [FIXTURE_KINDS.dependency, [key("v1"), key("s1")], "other-end-kind-not-allowed"],
      [COMPUTE_KINDS.hostingAssociation, [key("v2"), key("a-r2")], "other-end-kind-not-allowed"],
    ]);
    expect(result.problems).toHaveLength(5);
  });

  it("records a pair relationship whose other end normalization left out as other-end-absent", () => {
    const capabilitySet = allFeatures(registry).filter(
      (feature) => feature !== COMPUTE_FEATURES.hosts,
    );
    const result = run(
      { entities: [host("h1"), vm("v1", { pairs: pairs([FIXTURE_KINDS.dependency, ["h1"]]) })] },
      { capabilitySet },
    );

    expect(entityOf(result, "h1")).toBeUndefined();
    expect(problemsOf(result, "pair-association-skipped")).toEqual([
      expect.objectContaining({ keys: [key("v1"), key("h1")], reason: "other-end-absent" }),
    ]);
  });

  it("skips every Hosting_Association of a VM that names more than one Host (Req 9.32; design choice 14)", () => {
    const result = run({
      entities: [
        host("h1"),
        host("h2"),
        vm("v1", { pairs: pairs([COMPUTE_KINDS.hostingAssociation, ["h2", "h1"]]) }),
        vm("v2", { pairs: pairs([COMPUTE_KINDS.hostingAssociation, ["h1", "h1"]]) }),
      ],
    });

    const hostOf = (id: string) => {
      const found = entityOf(result, id);
      return found !== undefined && isVm(found) ? hostKeyOf(found) : undefined;
    };
    expect(entityOf(result, "v1")?.pairAssociations).toBeUndefined();
    expect(hostOf("v1")).toBeUndefined();
    // One Host named twice is one relationship.
    expect(hostOf("v2")).toBe(key("h1"));
    expect(
      problemsOf(result, "pair-association-skipped").map(({ keys, reason }) => [keys, reason]),
    ).toEqual([
      [[key("v1"), key("h1")], "more-than-one-other-end"],
      [[key("v1"), key("h2")], "more-than-one-other-end"],
    ]);
  });

  it("records the pair relationships of a skipped Component holder as holder-absent", () => {
    const boxes = boxRegistry();
    const result = run(
      {
        entities: [entity(BOX.box, "b1", { zone: "r1a" })],
        components: [
          component(BOX.port, "bp1", "ghost", { pairs: pairs([BOX.peer, ["b1"]]) }),
          component(BOX.port, "bp2", "b1", { pairs: pairs([BOX.peer, ["b1"]]) }),
        ],
      },
      { registry: boxes },
    );

    expect(result.inventory.components).toEqual([
      expect.objectContaining({ key: cKey("bp2"), pairAssociations: { [BOX.peer]: [key("b1")] } }),
    ]);
    expect(result.problems).toEqual([
      expect.objectContaining({ kind: "component-skipped", componentKey: cKey("bp1") }),
      expect.objectContaining({
        kind: "pair-association-skipped",
        associationKind: BOX.peer,
        keys: [cKey("bp1"), key("b1")],
        reason: "holder-absent",
      }),
    ]);
  });

  it("records each incomplete read as an incomplete-data problem apart from the others (design choice 17)", () => {
    const result = run({
      entities: [host("h1")],
      incompleteReads: [
        { kind: FIXTURE_KINDS.resource, region: "r1", problem: "The resource list is truncated." },
        { problem: "The provider refused to list tags." },
      ],
    });

    expect(result.incompleteData).toEqual([
      {
        kind: "incomplete-data",
        connectionId: CONN,
        problem: "The provider refused to list tags.",
      },
      {
        kind: "incomplete-data",
        connectionId: CONN,
        itemKind: FIXTURE_KINDS.resource,
        region: "r1",
        problem: "The resource list is truncated.",
      },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.inventory.entities).toHaveLength(1);
  });
});
