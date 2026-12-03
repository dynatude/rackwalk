// Arbitraries for the test of network-topology Property 18 (membership Association_Kinds keep to
// their member kinds): displayed states whose group entities have members of several record kinds,
// and declarations with two membership Association_Kinds over one group entity kind, each with
// its own `memberRecordKinds` or none.
import type {
  ComponentKey,
  ConnectionId,
  DataHallId,
  EntityKey,
  ExtensionDeclarationPublic,
  FeatureId,
  KindName,
  LayoutAndState,
  RackId,
  RowId,
  WireComponent,
  WireEntity,
} from "@rackwalk/contract";
import fc from "fast-check";

const kind = (name: string) => name as KindName;
const feature = "network-interfaces" as FeatureId;

export const GROUP_KIND = kind("Network");
export const MEMBER_ENTITY_KINDS = [kind("Switch"), kind("Appliance")] as const;
export const MEMBER_COMPONENT_KINDS = [kind("Network_Port"), kind("Virtual_Interface")] as const;
export const MEMBER_KINDS: readonly KindName[] = [
  ...MEMBER_ENTITY_KINDS,
  ...MEMBER_COMPONENT_KINDS,
];
export const MEMBERSHIP_A = kind("Port_Membership");
export const MEMBERSHIP_B = kind("Interface_Membership");
export const LAYER = "MemberKinds";

/** The case: the declaration, the hall data, and the View_Layers that are on. */
export interface MemberKindsCase {
  decl: ExtensionDeclarationPublic;
  state: LayoutAndState;
  layersOn: ReadonlySet<string>;
}

const arbMemberRecordKinds = fc.option(fc.subarray([...MEMBER_KINDS], { minLength: 1 }), {
  nil: undefined,
  freq: 4,
});

function declaration(
  a: readonly KindName[] | undefined,
  b: readonly KindName[] | undefined,
): ExtensionDeclarationPublic {
  const membership = (name: KindName, members: readonly KindName[] | undefined) => ({
    name,
    membershipGroupEntityKind: GROUP_KIND,
    features: [feature],
    ...(members === undefined ? {} : { memberRecordKinds: [...members] }),
  });
  return {
    name: LAYER,
    entityKinds: [
      { name: GROUP_KIND, fields: [], features: [feature] },
      ...MEMBER_ENTITY_KINDS.map((name) => ({ name, fields: [], features: [feature] })),
    ],
    equipmentKinds: [],
    rackKinds: [],
    componentKinds: MEMBER_COMPONENT_KINDS.map((name) => ({
      name,
      panelFace: "rear" as const,
      countsTowardEquipment: true,
      appearanceId: "port",
      fields: [],
      features: [feature],
    })),
    linkKinds: [],
    associationKinds: [membership(MEMBERSHIP_A, a), membership(MEMBERSHIP_B, b)],
    viewLayer: LAYER,
    operations: [],
  };
}

function entity(key: EntityKey, entityKind: KindName, groups: EntityKey[]): WireEntity {
  return {
    key,
    providerId: key,
    kind: entityKind,
    name: key,
    region: "region-1",
    availabilityZone: "az-1",
    healthSignals: [],
    fields: {},
    groupEntities: groups,
  };
}

/** Members of several kinds, each in a random subset of 1 to 3 Networks plus a missing one. */
export const arbMemberKindsCase: fc.Arbitrary<MemberKindsCase> = fc
  .record({
    a: arbMemberRecordKinds,
    b: arbMemberRecordKinds,
    networkCount: fc.integer({ min: 1, max: 3 }),
    members: fc.array(
      fc.record({
        kindIndex: fc.nat({ max: MEMBER_KINDS.length - 1 }),
        groups: fc.subarray([0, 1, 2, 3]),
      }),
      { minLength: 1, maxLength: 10 },
    ),
    layerOn: fc.boolean(),
  })
  .map(({ a, b, networkCount, members, layerOn }) => {
    // Indices from the Network count up to 3 name group entities that the state does not hold.
    const groupKey = (i: number) => `c1:net-${i}` as EntityKey;
    const networks = Array.from({ length: networkCount }, (_, i) => groupKey(i));
    const owner = "c1:owner" as EntityKey;
    const entities: WireEntity[] = [
      entity(owner, kind("Appliance"), []),
      ...networks.map((key) => entity(key, GROUP_KIND, [])),
    ];
    const components: WireComponent[] = [];
    members.forEach((m, i) => {
      const memberKind = MEMBER_KINDS[m.kindIndex] as KindName;
      const groups = m.groups.map(groupKey);
      if ((MEMBER_ENTITY_KINDS as readonly KindName[]).includes(memberKind)) {
        entities.push(entity(`c1:member-${i}` as EntityKey, memberKind, groups));
      } else {
        components.push({
          key: `c1:member-${i}` as ComponentKey,
          providerId: `member-${i}`,
          kind: memberKind,
          name: `member-${i}`,
          entityKey: owner,
          panelFace: "rear",
          healthSignals: [],
          fields: {},
          groupEntities: groups,
        });
      }
    });
    const state: LayoutAndState = {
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
                id: "rack-1" as RackId,
                position: 1,
                rackKind: kind("Generic_Rack"),
                slotCount: 40,
                placements: [],
              },
            ],
          },
        ],
      },
      entities,
      components,
      links: [],
      associations: [],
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
    return {
      decl: declaration(a, b),
      state,
      layersOn: new Set(layerOn ? [LAYER] : []),
    };
  });
