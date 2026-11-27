// A small hand-built Inventory of the Compute_Extension and the fixture Extension, for the unit
// tests of the State_Sync reducers (tasks.md, task 9.2). Two Data_Halls:
//
// region-1, zone-a
//   Hosts h1, h2; VMs v1 and v2 on h1, v3 on h2; Fixture_Appliance a1.
//   v1 also holds a Fixture_Dependency on a1.
//   Fixture_Ports p1 on h1, p2 on a1, p3 on h2; Fixture_Cable c1 between p1 and p2.
//   Fixture_Interface i1 on v1.
//   Fixture_Segment s1, without Equipment; p1, p3, i1, and c1 are its members.
// region-2, zone-b
//   Host h3; VM v4 on h3, which holds a Fixture_Dependency on a1 in region-1 and on h3.
import {
  COMPUTE_KINDS,
  type Component,
  type ComponentKey,
  type ConnectionId,
  type Entity,
  type EntityKey,
  type Inventory,
  type KindName,
  type Link,
  type LinkKey,
  type PairAssociations,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import { componentKey, entityKey, linkKey } from "../../src/core/keys.js";
import type { ExtensionRegistry } from "../../src/extensions/registry.js";
import { resolveLayoutOptions } from "../../src/layout/options.js";
import { createWorldState, type WorldState } from "../../src/sync/world-state.js";
import { FIXTURE_REGISTRY } from "./arb/inventory.js";
import { FIXTURE_KINDS } from "./fixture-extension.js";

export const CONNECTION = "conn-1" as ConnectionId;
export const NOW = 1_000_000;
export const REFRESH_INTERVAL = 30_000;
export const HOSTING: KindName = COMPUTE_KINDS.hostingAssociation;
export const DEPENDENCY: KindName = FIXTURE_KINDS.dependency;

export const ek = (providerId: string): EntityKey => entityKey(CONNECTION, providerId);
export const ck = (providerId: string): ComponentKey => componentKey(CONNECTION, providerId);
export const lk = (providerId: string): LinkKey => linkKey(CONNECTION, providerId);

const ZONE_OF_REGION: Record<string, string> = { "region-1": "zone-a", "region-2": "zone-b" };

export function entity(
  kind: KindName,
  providerId: string,
  options: { region?: string; pairs?: PairAssociations; groups?: EntityKey[]; zone?: string } = {},
): Entity {
  const region = options.region ?? "region-1";
  const result: Entity = {
    key: ek(providerId),
    providerId,
    kind,
    name: providerId,
    region,
    healthSignals: [{ name: STATUS_SIGNAL, value: "ok", reportedAt: NOW }],
    fields:
      kind === COMPUTE_KINDS.vm
        ? {
            powerState: "Running",
            vcpuCount: 2,
            memoryBytes: 1024,
            ipAddresses: [],
            lastPowerChange: 0,
          }
        : {},
  };
  const zone = options.zone ?? ZONE_OF_REGION[region];
  if (kind !== FIXTURE_KINDS.segment && zone !== undefined) {
    result.availabilityZone = zone;
  }
  if (options.pairs !== undefined) {
    result.pairAssociations = options.pairs;
  }
  if (options.groups !== undefined) {
    result.groupEntities = options.groups;
  }
  return result;
}

export const host = (id: string, region?: string): Entity =>
  entity(COMPUTE_KINDS.host, id, region === undefined ? {} : { region });

export function vm(
  id: string,
  hostId: string | undefined,
  options: { region?: string; dependsOn?: string[] } = {},
): Entity {
  const pairs: PairAssociations = {};
  if (hostId !== undefined) {
    pairs[HOSTING] = [ek(hostId)];
  }
  if (options.dependsOn !== undefined) {
    pairs[DEPENDENCY] = options.dependsOn.map(ek);
  }
  return entity(COMPUTE_KINDS.vm, id, {
    ...(options.region === undefined ? {} : { region: options.region }),
    ...(Object.keys(pairs).length > 0 ? { pairs } : {}),
  });
}

export function component(
  kind: KindName,
  providerId: string,
  entityId: string,
  groups: string[] = [],
): Component {
  return {
    key: ck(providerId),
    providerId,
    kind,
    name: providerId,
    entityKey: ek(entityId),
    panelFace: kind === FIXTURE_KINDS.port ? "rear" : "front",
    healthSignals: [{ name: STATUS_SIGNAL, value: "ok", reportedAt: NOW }],
    fields: {},
    groupEntities: groups.map(ek),
  };
}

export function cable(providerId: string, from: string, to: string, groups: string[] = []): Link {
  return {
    key: lk(providerId),
    providerId,
    kind: FIXTURE_KINDS.cable,
    endpoints: [ck(from), ck(to)],
    healthSignals: [],
    fields: {},
    ...(groups.length > 0 ? { groupEntities: groups.map(ek) } : {}),
  };
}

/** The Inventory of the items, with the Regions and Availability_Zones of its entities. */
export function inventoryOf(
  entities: readonly Entity[],
  components: readonly Component[] = [],
  links: readonly Link[] = [],
): Inventory {
  const regions = [...new Set(entities.map(({ region }) => region))].sort();
  const zones = new Map<string, { name: string; region: string }>();
  for (const { region, availabilityZone } of entities) {
    if (availabilityZone !== undefined && availabilityZone !== "none") {
      zones.set(`${region}/${availabilityZone}`, { name: availabilityZone, region });
    }
  }
  return {
    connectionId: CONNECTION,
    regions: regions.map((name) => ({ name })),
    availabilityZones: [...zones.values()],
    entities: [...entities],
    components: [...components],
    links: [...links],
  };
}

/** The entities of the hall in the file header. */
export function hallEntities(): Entity[] {
  return [
    host("h1"),
    host("h2"),
    vm("v1", "h1", { dependsOn: ["a1"] }),
    vm("v2", "h1"),
    vm("v3", "h2"),
    entity(FIXTURE_KINDS.appliance, "a1"),
    entity(FIXTURE_KINDS.segment, "s1"),
    host("h3", "region-2"),
    vm("v4", "h3", { region: "region-2", dependsOn: ["a1", "h3"] }),
  ];
}

/** The Components of the hall in the file header. */
export function hallComponents(): Component[] {
  return [
    component(FIXTURE_KINDS.port, "p1", "h1", ["s1"]),
    component(FIXTURE_KINDS.port, "p2", "a1"),
    component(FIXTURE_KINDS.port, "p3", "h2", ["s1"]),
    component(FIXTURE_KINDS.interface, "i1", "v1", ["s1"]),
  ];
}

/** The Links of the hall in the file header. */
export function hallLinks(): Link[] {
  return [cable("c1", "p1", "p2", ["s1"])];
}

/** The Inventory of the hall in the file header. */
export function hallInventory(): Inventory {
  return inventoryOf(hallEntities(), hallComponents(), hallLinks());
}

/** The WorldState of the Cloud_Connection before its first full refresh. */
export function worldOf(registry: ExtensionRegistry = FIXTURE_REGISTRY): WorldState {
  return createWorldState({
    connectionId: CONNECTION,
    settings: {
      registry,
      layoutOptions: resolveLayoutOptions({ registry, config: {}, layoutDefinition: null }),
      layoutDefinition: null,
      configuredRules: [],
    },
    capabilitySet: [],
    refreshInterval: REFRESH_INTERVAL,
  });
}
