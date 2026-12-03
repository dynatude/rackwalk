import {
  type AssociationRel,
  COMPUTE_KINDS,
  type ComponentKey,
  type ConnectionId,
  type DataHallId,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type FeatureId,
  type ItemKey,
  type KindName,
  type LayoutAndState,
  type Link,
  type LinkKey,
  type RackId,
  type RowId,
  type WireComponent,
  type WireEntity,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { COMPUTE_PUBLIC_DECLARATION } from "../../test/support/arb/declarations.js";
import { type DisplayedState, fromLayoutAndState } from "../state/displayed-state.js";
import { type AssociationResult, resolveAssociations, type Selection } from "./associations.js";

const kind = (name: string) => name as KindName;
const feature = "network-interfaces" as FeatureId;

const host = "c1:host-1" as EntityKey;
const vm1 = "c1:vm-1" as EntityKey;
const vm2 = "c1:vm-2" as EntityKey;
const vm3 = "c1:vm-3" as EntityKey;
const sw = "c1:switch-1" as EntityKey;
const net = "c1:net-1" as EntityKey;
const tag = "c1:tag-1" as EntityKey;
const hostPort = "c1:host-1-eth0" as ComponentKey;
const swPort1 = "c1:switch-1-p1" as ComponentKey;
const swPort2 = "c1:switch-1-p2" as ComponentKey;
const nic1 = "c1:vm-1-nic0" as ComponentKey;
const nic2 = "c1:vm-2-nic0" as ComponentKey;
const cable = "c1:cable-1" as LinkKey;
const loop = "c1:cable-2" as LinkKey;

const NETWORK = "Network";
const TAGS = "Tags";
const membership = kind("Network_Membership");
const tagging = kind("Tag_Membership");
const cableKind = kind("Network_Cable");

const NETWORK_DECLARATION: ExtensionDeclarationPublic = {
  name: NETWORK,
  entityKinds: [
    { name: kind("Switch"), fields: [], features: [feature] },
    { name: kind("Network"), fields: [], features: [feature] },
  ],
  equipmentKinds: [{ name: kind("Switch_Equipment"), height: 1, appearanceId: "switch" }],
  rackKinds: [{ name: kind("Network_Rack"), overviewAppearanceId: "network-rack" }],
  componentKinds: [
    {
      name: kind("Network_Port"),
      panelFace: "rear",
      countsTowardEquipment: true,
      appearanceId: "port",
      fields: [],
      features: [feature],
    },
    {
      name: kind("Virtual_Interface"),
      panelFace: "rear",
      countsTowardEquipment: true,
      appearanceId: "nic",
      fields: [],
      features: [feature],
    },
  ],
  linkKinds: [
    {
      name: cableKind,
      route: "overhead-trays",
      appearanceId: "cable",
      fields: [],
      features: [feature],
    },
  ],
  associationKinds: [
    { name: membership, membershipGroupEntityKind: kind("Network"), features: [feature] },
  ],
  viewLayer: "Network",
  operations: [],
};

/** An Extension without a View_Layer whose membership kind always counts. */
const TAGS_DECLARATION: ExtensionDeclarationPublic = {
  name: TAGS,
  entityKinds: [{ name: kind("Tag"), fields: [], features: [feature] }],
  equipmentKinds: [],
  rackKinds: [],
  componentKinds: [],
  linkKinds: [],
  associationKinds: [
    { name: tagging, membershipGroupEntityKind: kind("Tag"), features: [feature] },
  ],
  operations: [],
};

const DECLS = [COMPUTE_PUBLIC_DECLARATION, NETWORK_DECLARATION, TAGS_DECLARATION];
const ALL_ON: ReadonlySet<string> = new Set([NETWORK]);
const ALL_OFF: ReadonlySet<string> = new Set();

function entity(key: EntityKey, entityKind: string, extra: Partial<WireEntity> = {}): WireEntity {
  return {
    key,
    providerId: key,
    kind: kind(entityKind),
    name: key,
    region: "region-1",
    availabilityZone: "az-1",
    healthSignals: [],
    fields: {},
    ...extra,
  };
}

function component(
  key: ComponentKey,
  componentKind: string,
  entityKey: EntityKey,
  groupEntities: EntityKey[] = [],
): WireComponent {
  return {
    key,
    providerId: key,
    kind: kind(componentKind),
    name: key,
    entityKey,
    panelFace: "rear",
    healthSignals: [],
    fields: {},
    groupEntities,
  };
}

function link(key: LinkKey, a: ComponentKey, b: ComponentKey): Link {
  return {
    key,
    providerId: key,
    kind: cableKind,
    endpoints: [a, b],
    healthSignals: [],
    fields: {},
  };
}

const hosting = (v: EntityKey, h: EntityKey): AssociationRel => ({
  associationKind: COMPUTE_KINDS.hostingAssociation,
  keys: [v, h],
});

interface HallOptions {
  entities?: WireEntity[];
  components?: WireComponent[];
  links?: Link[];
  associations?: AssociationRel[];
}

/**
 * A Data_Hall with a Host running two VMs, a VM without a Host, a Switch cabled to the Host, the
 * two VMs' interfaces in one Network, and the Host and the Switch sharing a Tag.
 */
function hall(options: HallOptions = {}): DisplayedState {
  const placement = (entityKey: EntityKey, equipmentKind: string, firstSlot: number) => ({
    entityKey,
    equipmentKind: kind(equipmentKind),
    firstSlot,
    slotSpan: 1,
  });
  const response: LayoutAndState = {
    racksPerRow: 20,
    dataHall: {
      id: "c1:region-1" as DataHallId,
      connectionId: "c1" as ConnectionId,
      regionName: "region-1",
      rows: [
        {
          id: "row-1" as RowId,
          position: 1,
          availabilityZone: "az-1",
          racks: [
            {
              id: "rack-h1" as RackId,
              position: 1,
              rackKind: COMPUTE_KINDS.hostRack,
              slotCount: 20,
              placements: [placement(host, COMPUTE_KINDS.hostServer, 1)],
            },
            {
              id: "rack-v1" as RackId,
              position: 2,
              rackKind: COMPUTE_KINDS.vmRack,
              slotCount: 40,
              placements: [
                placement(vm1, COMPUTE_KINDS.vmServer, 1),
                placement(vm2, COMPUTE_KINDS.vmServer, 2),
                placement(vm3, COMPUTE_KINDS.vmServer, 3),
              ],
            },
            {
              id: "rack-n1" as RackId,
              position: 3,
              rackKind: kind("Network_Rack"),
              slotCount: 40,
              placements: [placement(sw, "Switch_Equipment", 1)],
            },
          ],
        },
      ],
    },
    entities: options.entities ?? [
      entity(host, COMPUTE_KINDS.host, { groupEntities: [tag] }),
      entity(vm1, COMPUTE_KINDS.vm),
      entity(vm2, COMPUTE_KINDS.vm),
      entity(vm3, COMPUTE_KINDS.vm),
      entity(sw, "Switch", { groupEntities: [tag] }),
      entity(net, "Network"),
      entity(tag, "Tag"),
    ],
    components: options.components ?? [
      component(hostPort, "Network_Port", host),
      component(swPort1, "Network_Port", sw),
      component(swPort2, "Network_Port", sw),
      component(nic1, "Virtual_Interface", vm1, [net]),
      component(nic2, "Virtual_Interface", vm2, [net]),
    ],
    links: options.links ?? [link(cable, hostPort, swPort1)],
    associations: options.associations ?? [hosting(vm1, host), hosting(vm2, host)],
    health: { dataHall: { state: "Healthy" }, rows: {}, racks: {}, equipment: {}, items: {} },
    capabilitySet: [],
    operations: [],
    connectionStatus: {
      lastSuccessfulRefresh: 1_000,
      refreshInterval: 30_000,
      readRequestsFailing: false,
      unavailable: false,
    },
  };
  return fromLayoutAndState(response);
}

const item = (key: ItemKey): Selection => ({ kind: "item", key });

/** The groups as `kind: members`, for compact comparison. */
function summary(result: AssociationResult): Record<string, string[]> {
  return Object.fromEntries(
    result.groups.map((g) => [`${g.category}:${g.kind}`, g.members.map(String)]),
  );
}

describe("resolveAssociations", () => {
  it("relates nothing to an empty selection", () => {
    const result = resolveAssociations(hall(), { kind: "none" }, ALL_ON, DECLS);
    expect(result.groups).toEqual([]);
    expect(result.highlighted.size).toBe(0);
  });

  it("relates a Host_Server to its VMs, its cabled Switch, and its Tag (criteria 2, 20, 21)", () => {
    const result = resolveAssociations(hall(), item(host), ALL_ON, DECLS);
    expect(summary(result)).toEqual({
      [`association:${COMPUTE_KINDS.hostingAssociation}`]: [vm1, vm2],
      [`link:${cableKind}`]: [sw, swPort1],
      [`association:${tagging}`]: [sw],
    });
    // Declaration order: Compute, then Network (association kinds before link kinds), then Tags.
    expect(result.groups.map((g) => g.kind)).toEqual([
      COMPUTE_KINDS.hostingAssociation,
      cableKind,
      tagging,
    ]);
    expect([...result.highlighted].sort()).toEqual([sw, swPort1, vm1, vm2].sort());
  });

  it("keeps the Hosting_Association and kinds without a View_Layer while every View_Layer is off (design choice 28, Req 10.18)", () => {
    const result = resolveAssociations(hall(), item(host), ALL_OFF, DECLS);
    expect(summary(result)).toEqual({
      [`association:${COMPUTE_KINDS.hostingAssociation}`]: [vm1, vm2],
      [`association:${tagging}`]: [sw],
    });
  });

  it("relates a VM_Server to its Host_Server, and a VM without a Host to nothing (criterion 3)", () => {
    expect(summary(resolveAssociations(hall(), item(vm1), ALL_ON, DECLS))).toEqual({
      [`association:${COMPUTE_KINDS.hostingAssociation}`]: [host],
    });
    expect(resolveAssociations(hall(), item(vm3), ALL_ON, DECLS).groups).toEqual([]);
  });

  it("relates a Component to the other Component of its Links only (criterion 22)", () => {
    expect(summary(resolveAssociations(hall(), item(hostPort), ALL_ON, DECLS))).toEqual({
      [`link:${cableKind}`]: [swPort1],
    });
    expect(resolveAssociations(hall(), item(hostPort), ALL_OFF, DECLS).groups).toEqual([]);
  });

  it("relates a Link to its two Components and their Equipment (criterion 23)", () => {
    expect(summary(resolveAssociations(hall(), item(cable), ALL_ON, DECLS))).toEqual({
      [`link:${cableKind}`]: [host, hostPort, swPort1, sw].sort(),
    });
    expect(resolveAssociations(hall(), item(cable), ALL_OFF, DECLS).groups).toEqual([]);
  });

  it("relates a member to the other members of its group entities while the View_Layer is on (criterion 20)", () => {
    expect(summary(resolveAssociations(hall(), item(nic1), ALL_ON, DECLS))).toEqual({
      [`association:${membership}`]: [nic2],
    });
    expect(resolveAssociations(hall(), item(nic1), ALL_OFF, DECLS).groups).toEqual([]);
  });

  it("highlights the members of a Selected_Group_Entity (criteria 27, 34)", () => {
    const group: Selection = { kind: "group", key: net };
    const result = resolveAssociations(hall(), group, ALL_ON, DECLS);
    expect(summary(result)).toEqual({ [`association:${membership}`]: [nic1, nic2] });
    expect(resolveAssociations(hall(), group, ALL_OFF, DECLS).groups).toEqual([]);
    expect(
      summary(resolveAssociations(hall(), { kind: "group", key: tag }, ALL_OFF, DECLS)),
    ).toEqual({ [`association:${tagging}`]: [host, sw] });
  });

  it("leaves out a relationship with an unresolved end", () => {
    const missingVm = "c1:vm-9" as EntityKey;
    const missingPort = "c1:switch-9-p1" as ComponentKey;
    const state = hall({
      associations: [hosting(vm1, host), hosting(missingVm, host)],
      links: [link(cable, hostPort, missingPort)],
    });
    expect(summary(resolveAssociations(state, item(host), ALL_ON, DECLS))).toEqual({
      [`association:${COMPUTE_KINDS.hostingAssociation}`]: [vm1],
      [`association:${tagging}`]: [sw],
    });
    expect(resolveAssociations(state, item(cable), ALL_ON, DECLS).groups).toEqual([]);
  });

  it("relates nothing through a group entity whose record the state does not hold", () => {
    const state = hall({
      entities: [
        entity(host, COMPUTE_KINDS.host),
        entity(vm1, COMPUTE_KINDS.vm),
        entity(vm2, COMPUTE_KINDS.vm),
        entity(vm3, COMPUTE_KINDS.vm),
        entity(sw, "Switch"),
      ],
    });
    expect(resolveAssociations(state, item(nic1), ALL_ON, DECLS).groups).toEqual([]);
    expect(resolveAssociations(state, { kind: "group", key: net }, ALL_ON, DECLS).groups).toEqual(
      [],
    );
  });

  it("never highlights the Selected_Item itself", () => {
    const state = hall({
      components: [
        component(hostPort, "Network_Port", host),
        component(swPort1, "Network_Port", sw),
        component(swPort2, "Network_Port", sw),
      ],
      links: [link(loop, swPort1, swPort2)],
    });
    // Both ends on the selected Switch: its Components are related, its Equipment is not.
    expect(summary(resolveAssociations(state, item(sw), ALL_ON, DECLS))).toEqual({
      [`link:${cableKind}`]: [swPort1, swPort2],
      [`association:${tagging}`]: [host],
    });
  });

  it("relates nothing to a selection whose subject the state does not hold", () => {
    const result = resolveAssociations(hall(), item("c1:gone" as EntityKey), ALL_ON, DECLS);
    expect(result.groups).toEqual([]);
  });
});

describe("resolveAssociations: membership member kinds (network-topology Req 4.15; design choice 20)", () => {
  const representation = kind("Network_Representation");
  /** The network declaration with Network_Membership and Network_Representation, as the registry projects them. */
  const MEMBER_KINDS_DECLS = [
    COMPUTE_PUBLIC_DECLARATION,
    {
      ...NETWORK_DECLARATION,
      associationKinds: [
        {
          name: membership,
          membershipGroupEntityKind: kind("Network"),
          memberRecordKinds: [kind("Network_Port"), kind("Virtual_Interface")],
          features: [feature],
        },
        {
          name: representation,
          membershipGroupEntityKind: kind("Network"),
          memberRecordKinds: [kind("Switch")],
          features: [feature],
        },
      ],
    },
  ];
  /** A subnet holding two VMs' Virtual_Interfaces and represented by a Virtual_Switch. */
  const subnetHall = () =>
    hall({
      entities: [
        entity(host, COMPUTE_KINDS.host),
        entity(vm1, COMPUTE_KINDS.vm),
        entity(vm2, COMPUTE_KINDS.vm),
        entity(vm3, COMPUTE_KINDS.vm),
        entity(sw, "Switch", { groupEntities: [net] }),
        entity(net, "Network"),
      ],
    });

  it("lists a subnet's Virtual_Interfaces under Network_Membership and its Virtual_Switch under Network_Representation", () => {
    const result = resolveAssociations(
      subnetHall(),
      { kind: "group", key: net },
      ALL_ON,
      MEMBER_KINDS_DECLS,
    );
    expect(summary(result)).toEqual({
      [`association:${membership}`]: [nic1, nic2],
      [`association:${representation}`]: [sw],
    });
  });

  it("lists no Virtual_Switch under Network_Membership for a selected Virtual_Interface", () => {
    const groups = summary(
      resolveAssociations(subnetHall(), item(nic1), ALL_ON, MEMBER_KINDS_DECLS),
    );
    expect(groups[`association:${membership}`]).toEqual([nic2]);
    expect(groups[`association:${representation}`]).toBeUndefined();
    expect(Object.values(groups).flat()).not.toContain(sw);
  });
});
