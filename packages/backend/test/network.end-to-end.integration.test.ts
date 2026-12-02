// End-to-end integration test of the Network_Extension on the Simulated_Adapter (network-topology
// tasks.md, task 7.13; Req 2.3, 2.4, 3.1, 3.2, 4.1, 4.4, 4.9, 10.8, 10.9, 10.10).
//
// The whole backend runs in-process through `createBackend` with the compiled Extension modules
// (`EXTENSION_MODULES`: the Compute_Extension, the Generic_Extension, and the Network_Extension,
// which are enabled by default) and one seeded simulated Cloud_Connection of one Region with two
// Availability_Zones. The network counts are set explicitly: 2 leaf Switches per zone, 2 spine
// Switches, 2 Network_Ports per Host, 1 Virtual_Interface per VM (so each interface carries all of
// its VM's IP addresses), and 3 Networks per zone. The Generic_Extension keeps its default counts,
// so the Rows also hold Generic_Racks and Storage_Racks, the other Rack_Kinds that stand last.
//
// After the first refresh, an Administrator signed in through the sign-in routes fetches over real
// HTTP the Data_Hall list, the Layout and state of the Data_Hall, and searches for a MAC address,
// an IP address, a management address, and a VLAN identifier. Task 15.8 adds the Virtual_Switches
// of the default subnets and virtual network: their placement, rear ports, `groupEntities`, the
// displayed `represents` field, and a search for a subnet's name.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  COMPUTE_KINDS,
  type ConnectionId,
  type DataHallListResponse,
  type EntityKey,
  type FieldDeclPublic,
  HALL_DATA_ROUTES,
  type KindName,
  type LayoutAndState,
  layoutAndStatePath,
  NETWORK_STATE,
  type Rack,
  type Row,
  SEARCH_QUERY_PARAMETER,
  type SearchResponse,
  type WireComponent,
  type WireEntity,
} from "@rackwalk/contract";
import { GENERIC_KINDS } from "@rackwalk/extension-generic";
import {
  NETWORK_COUNTS,
  NETWORK_EXTENSION_NAME,
  NETWORK_FIELDS,
  NETWORK_KINDS,
} from "@rackwalk/extension-network";
import { afterAll, describe, expect, it } from "vitest";
import type { BackendProblem } from "../src/backend.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
import { TEST_ACCESS_CONFIG, TEST_AUDIT_CONFIG } from "./support/access-config.js";
import { fakeAdapterRuntime } from "./support/fake-runtime.js";
import { createSignedInBackend } from "./support/signed-in-backend.js";

/** The fake clock's time at startup: 2026-11-25T09:00:00Z. */
const START = Date.UTC(2026, 10, 25, 9, 0, 0);

const LAB = "network-lab" as ConnectionId;

const ZONES = 2;
const HOSTS_PER_ZONE = 2;
const VMS_PER_ZONE = 3;
const LEAVES_PER_ZONE = 2;
const SPINES = 2;
const PORTS_PER_HOST = 2;
const INTERFACES_PER_VM = 1;
const NETWORKS_PER_ZONE = 3;

const CONFIG = {
  access: TEST_ACCESS_CONFIG,
  audit: TEST_AUDIT_CONFIG,
  storage: { sqlitePath: "var/rackwalk.sqlite" },
  cloudConnections: [
    {
      id: LAB,
      name: "Network lab",
      adapterType: "simulated",
      simulated: {
        seed: 713_013,
        regionCount: 1,
        availabilityZonesPerRegion: ZONES,
        hostsPerAvailabilityZone: HOSTS_PER_ZONE,
        vmsPerAvailabilityZone: VMS_PER_ZONE,
        extensionCounts: {
          [NETWORK_EXTENSION_NAME]: {
            [NETWORK_COUNTS.leafSwitchesPerZone]: LEAVES_PER_ZONE,
            [NETWORK_COUNTS.spineSwitchesPerDataHall]: SPINES,
            [NETWORK_COUNTS.networkPortsPerHost]: PORTS_PER_HOST,
            [NETWORK_COUNTS.virtualInterfacesPerVm]: INTERFACES_PER_VM,
            [NETWORK_COUNTS.networksPerZone]: NETWORKS_PER_ZONE,
          },
        },
      },
    },
  ],
};

const HOST_PORTS = ZONES * HOSTS_PER_ZONE * PORTS_PER_HOST;
/** One leaf port per Host port, and one port at each end of every leaf-to-spine uplink. */
const SWITCH_PORTS = HOST_PORTS + 2 * ZONES * LEAVES_PER_ZONE * SPINES;
const INTERFACES = ZONES * VMS_PER_ZONE * INTERFACES_PER_VM;

const directories: string[] = [];

afterAll(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** Lets every settled refresh attempt be handled while the fake clock stands still. */
async function flush(): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

async function getJson<T>(url: string, cookie: string): Promise<T> {
  const response = await fetch(url, { headers: { cookie } });
  expect(response.status, url).toBe(200);
  return (await response.json()) as T;
}

/** The names of the fields that carry the given mark, sorted. */
function marked(fields: readonly FieldDeclPublic[], mark: "forDisplay" | "searchField"): string[] {
  return fields
    .filter((field) => field[mark] === true)
    .map((field) => field.name)
    .sort();
}

function first<T>(items: readonly T[], what: string): T {
  const item = items[0];
  if (item === undefined) {
    throw new Error(`The hall data holds no ${what}`);
  }
  return item;
}

interface Placed {
  readonly row: Row;
  readonly rack: Rack;
  readonly equipmentKind: KindName;
  readonly slotSpan: number;
}

describe("the Network_Extension end to end on the Simulated_Adapter", () => {
  it("places Switches, puts ports and interfaces on the rear, carries memberships, and finds addresses", async () => {
    const directory = mkdtempSync(join(tmpdir(), "rackwalk-network-e2e-"));
    directories.push(directory);
    const { time, ticker } = fakeAdapterRuntime(START);
    const problems: BackendProblem[] = [];
    const signedIn = await createSignedInBackend(CONFIG, EXTENSION_MODULES, time, {
      baseDirectory: directory,
      timers: time,
      ticker,
      env: {},
      listen: { host: "127.0.0.1", port: 0 },
      onProblem: (problem) => problems.push(problem),
    });
    const { backend } = signedIn;
    try {
      const { url } = await backend.start();
      await flush();
      const { cookie } = await signedIn.signIn("Administrator");

      const list = await getJson<DataHallListResponse>(
        `${url}${HALL_DATA_ROUTES.dataHallList}`,
        cookie,
      );

      // The public declaration parts: Switch_Equipment of height 1 (Req 2.3), the Network_Rack
      // (Req 2.4), the rear Panel_Face of both Component_Kinds (Req 4.1, 4.4), the display marks
      // (Req 10.8, 10.9), and the search marks (Req 10.10).
      const network = list.extensions.find(
        (extension) => extension.name === NETWORK_EXTENSION_NAME,
      );
      expect(network).toBeDefined();
      const switchEquipmentKind = network?.equipmentKinds.find(
        (kind) => kind.name === NETWORK_KINDS.switchEquipment,
      );
      expect(switchEquipmentKind?.height).toBe(1);
      expect(network?.rackKinds.map((kind) => kind.name)).toEqual([NETWORK_KINDS.networkRack]);
      const portKind = network?.componentKinds.find((k) => k.name === NETWORK_KINDS.networkPort);
      const interfaceKind = network?.componentKinds.find(
        (k) => k.name === NETWORK_KINDS.virtualInterface,
      );
      const switchKind = network?.entityKinds.find((k) => k.name === NETWORK_KINDS.switch);
      const networkKind = network?.entityKinds.find((k) => k.name === NETWORK_KINDS.network);
      expect(portKind?.panelFace).toBe("rear");
      expect(interfaceKind?.panelFace).toBe("rear");
      expect(marked(portKind?.fields ?? [], "forDisplay")).toEqual(
        [NETWORK_FIELDS.linkState, NETWORK_FIELDS.speedMbps].sort(),
      );
      expect(marked(interfaceKind?.fields ?? [], "forDisplay")).toEqual(
        [NETWORK_FIELDS.connectionState, NETWORK_FIELDS.ipAddresses].sort(),
      );
      expect(marked(portKind?.fields ?? [], "searchField")).toEqual([NETWORK_FIELDS.mac]);
      expect(marked(interfaceKind?.fields ?? [], "searchField")).toEqual(
        [NETWORK_FIELDS.ipAddresses, NETWORK_FIELDS.mac].sort(),
      );
      expect(marked(switchKind?.fields ?? [], "searchField")).toEqual([
        NETWORK_FIELDS.managementAddress,
      ]);
      expect(marked(networkKind?.fields ?? [], "searchField")).toEqual([NETWORK_FIELDS.vlanId]);

      const summaries = list.dataHalls.filter((hall) => hall.connectionId === LAB);
      expect(summaries).toHaveLength(1);
      const summary = first(summaries, "Data_Hall");
      const hall = await getJson<LayoutAndState>(`${url}${layoutAndStatePath(summary.id)}`, cookie);

      const entities = new Map<EntityKey, WireEntity>(hall.entities.map((e) => [e.key, e]));
      const placed = new Map<EntityKey, Placed>();
      for (const row of hall.dataHall.rows) {
        const racks = [...row.racks].sort((a, b) => a.position - b.position);
        // Req 3.1: the Network_Racks stand last. The Generic_Racks also stand last, and Rack_Kinds
        // that stand last follow each other in the alphabetical order of their names (hall-model
        // Req 3.34), so Generic_Rack comes before Network_Rack, and only the Storage_Racks, which
        // also stand last, follow a Network_Rack.
        const kinds = racks.map((rack) => rack.rackKind);
        const firstNetwork = kinds.indexOf(NETWORK_KINDS.networkRack);
        if (firstNetwork >= 0) {
          const after = kinds.slice(firstNetwork);
          const firstStorage = after.indexOf(GENERIC_KINDS.storageRack);
          const networkRun = firstStorage < 0 ? after : after.slice(0, firstStorage);
          const storageRun = firstStorage < 0 ? [] : after.slice(firstStorage);
          expect(
            networkRun.every((kind) => kind === NETWORK_KINDS.networkRack) &&
              storageRun.every((kind) => kind === GENERIC_KINDS.storageRack),
            `Rack_Kinds of Row ${row.id}: ${kinds.join(", ")}`,
          ).toBe(true);
        }
        for (const rack of racks) {
          if (rack.rackKind === NETWORK_KINDS.networkRack) {
            // Req 2.4: 40 Rack_Slots where nothing else sets the Network_Slots_Per_Rack.
            expect(rack.slotCount).toBe(40);
          }
          for (const placement of rack.placements) {
            placed.set(placement.entityKey, {
              row,
              rack,
              equipmentKind: placement.equipmentKind,
              slotSpan: placement.slotSpan,
            });
          }
        }
      }

      // Req 2.3, 3.2 with hall-model Req 3.26 and 3.28: each Switch is Switch_Equipment of height 1
      // in a Network_Rack; a leaf Switch stands in a Row of its zone, a spine Switch in a Row that
      // holds no Availability_Zone.
      // The Virtual_Switches, which carry `represents`, are checked further below (task 15.8).
      const allSwitches = hall.entities.filter((e) => e.kind === NETWORK_KINDS.switch);
      const switches = allSwitches.filter((s) => s.fields[NETWORK_FIELDS.represents] === undefined);
      const virtualSwitches = allSwitches.filter(
        (s) => s.fields[NETWORK_FIELDS.represents] !== undefined,
      );
      const leaves = switches.filter((s) => s.availabilityZone !== "none");
      const spines = switches.filter((s) => s.availabilityZone === "none");
      expect(leaves).toHaveLength(ZONES * LEAVES_PER_ZONE);
      expect(spines).toHaveLength(SPINES);
      expect(new Set(leaves.map((s) => s.availabilityZone)).size).toBe(ZONES);
      for (const entity of switches) {
        const at = placed.get(entity.key);
        expect(at, entity.name).toBeDefined();
        expect(at?.equipmentKind).toBe(NETWORK_KINDS.switchEquipment);
        expect(at?.slotSpan).toBe(1);
        expect(at?.rack.rackKind).toBe(NETWORK_KINDS.networkRack);
        expect(at?.row.availabilityZone, entity.name).toBe(
          entity.availabilityZone === "none" ? null : entity.availabilityZone,
        );
      }
      // A Network_Rack holds Switch_Equipment only (Req 2.4).
      for (const at of placed.values()) {
        expect(at.rack.rackKind === NETWORK_KINDS.networkRack).toBe(
          at.equipmentKind === NETWORK_KINDS.switchEquipment,
        );
      }

      // Req 4.1, 4.4, 10.8, 10.9: Network_Ports on the rear of Host_Servers and Switch_Equipment,
      // Virtual_Interfaces on the rear of VM_Servers, each with the values of the displayed fields.
      const ports = hall.components.filter((c) => c.kind === NETWORK_KINDS.networkPort);
      const interfaces = hall.components.filter((c) => c.kind === NETWORK_KINDS.virtualInterface);
      const ownerKind = (component: WireComponent) => entities.get(component.entityKey)?.kind;
      const physicalSwitchKeys = new Set(switches.map((s) => s.key));
      const virtualSwitchKeys = new Set(virtualSwitches.map((s) => s.key));
      const hostPorts = ports.filter((port) => ownerKind(port) === COMPUTE_KINDS.host);
      const switchPorts = ports.filter((port) => physicalSwitchKeys.has(port.entityKey));
      const virtualPorts = ports.filter((port) => virtualSwitchKeys.has(port.entityKey));
      expect(hostPorts).toHaveLength(HOST_PORTS);
      expect(switchPorts).toHaveLength(SWITCH_PORTS);
      expect(interfaces).toHaveLength(INTERFACES);
      for (const port of [...hostPorts, ...switchPorts]) {
        expect(port.panelFace, port.name).toBe("rear");
        expect([COMPUTE_KINDS.hostServer, NETWORK_KINDS.switchEquipment]).toContain(
          placed.get(port.entityKey)?.equipmentKind,
        );
        expect(typeof port.fields[NETWORK_FIELDS.speedMbps]).toBe("number");
        expect(port.fields[NETWORK_FIELDS.linkState]).toBe(NETWORK_STATE.linkState.up);
      }
      for (const vif of interfaces) {
        expect(vif.panelFace, vif.name).toBe("rear");
        expect(placed.get(vif.entityKey)?.equipmentKind).toBe(COMPUTE_KINDS.vmServer);
        expect(vif.fields[NETWORK_FIELDS.connectionState]).toBe(
          NETWORK_STATE.connectionState.connected,
        );
        expect(Array.isArray(vif.fields[NETWORK_FIELDS.ipAddresses])).toBe(true);
      }

      // Req 4.9 with hall-model Req 9.21: the hall data carries each member's Networks. Every Host
      // port and every Virtual_Interface belongs to one Network of the Data_Hall, the leaf port
      // cabled to a Host port to the same Network, an uplink port to none, and every Network has a
      // member.
      // Since task 15.1 the Networks also hold subnets and virtual networks, each represented by
      // its Virtual_Switch; the VLANs keep the earlier counts.
      const allNetworks = hall.entities.filter((e) => e.kind === NETWORK_KINDS.network);
      const isVirtualKind = (n: WireEntity) =>
        n.fields[NETWORK_FIELDS.networkKind] === NETWORK_STATE.networkKind.subnet ||
        n.fields[NETWORK_FIELDS.networkKind] === NETWORK_STATE.networkKind.virtualNetwork;
      const networks = allNetworks.filter((n) => !isVirtualKind(n));
      const virtualNetworks = allNetworks.filter(isVirtualKind);
      const networkKeys = new Set(allNetworks.map((n) => n.key));
      const vlanKeys = new Set(networks.map((n) => n.key));
      expect(networks.length).toBeGreaterThan(0);
      expect(networks.length).toBeLessThanOrEqual(ZONES * NETWORKS_PER_ZONE);
      const members = new Map<EntityKey, number>();
      for (const member of [...ports, ...interfaces, ...virtualSwitches]) {
        for (const key of member.groupEntities ?? []) {
          expect(networkKeys.has(key), `${member.name} names ${key}`).toBe(true);
          members.set(key, (members.get(key) ?? 0) + 1);
        }
      }
      for (const component of [...hostPorts, ...interfaces]) {
        expect(
          component.groupEntities.filter((key) => vlanKeys.has(key)),
          component.name,
        ).toHaveLength(1);
      }
      expect(hostPorts.every((p) => p.groupEntities.every((key) => vlanKeys.has(key)))).toBe(true);
      for (const key of networkKeys) {
        expect(members.get(key) ?? 0, key).toBeGreaterThan(0);
      }
      const byKey = new Map(hall.components.map((c) => [c.key, c]));
      const virtualPortKeys = new Set(virtualPorts.map((p) => p.key));
      const cables = hall.links.filter(
        (link) =>
          link.kind === NETWORK_KINDS.networkCable &&
          !link.endpoints.some((key) => virtualPortKeys.has(key)),
      );
      expect(cables).toHaveLength(HOST_PORTS + ZONES * LEAVES_PER_ZONE * SPINES);
      for (const cable of cables) {
        const [a, b] = cable.endpoints.map((key) => byKey.get(key));
        expect(a && b, cable.providerId).toBeTruthy();
        if (a === undefined || b === undefined) continue;
        const hostEnd = [a, b].find((end) => ownerKind(end) === COMPUTE_KINDS.host);
        if (hostEnd === undefined) {
          expect(a.groupEntities).toEqual([]);
          expect(b.groupEntities).toEqual([]);
        } else {
          const leafEnd = hostEnd === a ? b : a;
          expect(ownerKind(leafEnd)).toBe(NETWORK_KINDS.switch);
          expect(leafEnd.groupEntities).toEqual(hostEnd.groupEntities);
        }
      }

      // Req 10.10: the search fields find the port, the interface, the Switch, and the Network.
      const search = (term: string) =>
        getJson<SearchResponse>(
          `${url}${HALL_DATA_ROUTES.search}?${SEARCH_QUERY_PARAMETER}=${encodeURIComponent(term)}`,
          cookie,
        );

      const port = first(hostPorts, "Host Network_Port");
      const mac = String(port.fields[NETWORK_FIELDS.mac]);
      const byMac = await search(mac);
      const portRecord = byMac.results.find((r) => r.key === port.key);
      expect(portRecord?.category).toBe("component");
      expect(portRecord?.kind).toBe(NETWORK_KINDS.networkPort);
      expect(portRecord?.searchFields[NETWORK_FIELDS.mac]).toBe(mac);
      expect(portRecord?.category === "component" ? portRecord.panelFace : undefined).toBe("rear");

      const vif = first(
        interfaces.filter((v) => {
          const addresses = v.fields[NETWORK_FIELDS.ipAddresses];
          return Array.isArray(addresses) && addresses.length > 0;
        }),
        "Virtual_Interface with an IP address",
      );
      const ipAddresses = vif.fields[NETWORK_FIELDS.ipAddresses] as string[];
      const ip = first(ipAddresses, "IP address");
      const byIp = await search(ip);
      const vifRecord = byIp.results.find((r) => r.key === vif.key);
      expect(vifRecord?.category).toBe("component");
      expect(vifRecord?.kind).toBe(NETWORK_KINDS.virtualInterface);
      expect(vifRecord?.searchFields[NETWORK_FIELDS.ipAddresses]).toEqual(ipAddresses);

      const spine = first(spines, "spine Switch");
      const managementAddress = String(spine.fields[NETWORK_FIELDS.managementAddress]);
      const byManagement = await search(managementAddress);
      const switchRecord = byManagement.results.find((r) => r.key === spine.key);
      expect(switchRecord?.category).toBe("entity");
      expect(switchRecord?.kind).toBe(NETWORK_KINDS.switch);
      expect(switchRecord?.searchFields[NETWORK_FIELDS.managementAddress]).toBe(managementAddress);
      expect(switchRecord?.category === "entity" ? switchRecord.rack : undefined).toBe(
        placed.get(spine.key)?.rack.id,
      );

      const vlanNetwork = first(networks, "Network");
      const vlanId = vlanNetwork.fields[NETWORK_FIELDS.vlanId];
      expect(typeof vlanId).toBe("number");
      const byVlan = await search(String(vlanId));
      const networkRecord = byVlan.results.find((r) => r.key === vlanNetwork.key);
      expect(networkRecord?.category).toBe("entity");
      expect(networkRecord?.kind).toBe(NETWORK_KINDS.network);
      expect(networkRecord?.searchFields[NETWORK_FIELDS.vlanId]).toBe(vlanId);

      // Task 15.8: one Virtual_Switch per subnet and virtual network (Req 2.9), each the
      // Switch_Equipment of a Network_Rack; a subnet's in a Row of the subnet's zone, a virtual
      // network's in a Row without an Availability_Zone (Req 3.2); its groupEntities name its
      // Network (Req 4.15), and its Network_Ports are on the rear (Req 4.1).
      expect(virtualSwitches).toHaveLength(virtualNetworks.length);
      expect(virtualNetworks.length).toBeGreaterThan(0);
      const networkByKey = new Map(allNetworks.map((n) => [n.key, n]));
      for (const vswitch of virtualSwitches) {
        expect(vswitch.groupEntities ?? [], vswitch.name).toHaveLength(1);
        const represented = networkByKey.get((vswitch.groupEntities ?? [])[0] as EntityKey);
        expect(represented, vswitch.name).toBeDefined();
        if (represented === undefined) continue;
        expect(vswitch.name).toBe(represented.name);
        const kind = represented.fields[NETWORK_FIELDS.networkKind];
        expect(vswitch.fields[NETWORK_FIELDS.represents]).toBe(kind);
        const at = placed.get(vswitch.key);
        expect(at?.equipmentKind, vswitch.name).toBe(NETWORK_KINDS.switchEquipment);
        expect(at?.rack.rackKind).toBe(NETWORK_KINDS.networkRack);
        expect(at?.row.availabilityZone ?? null, vswitch.name).toBe(
          kind === NETWORK_STATE.networkKind.subnet ? represented.availabilityZone : null,
        );
      }
      expect(virtualPorts.length).toBeGreaterThan(0);
      for (const vport of virtualPorts) {
        expect(vport.panelFace, vport.name).toBe("rear");
      }
      // `represents` is a displayed field of the Switch kind (Req 10.16).
      expect(marked(switchKind?.fields ?? [], "forDisplay")).toContain(NETWORK_FIELDS.represents);

      // A search for a subnet's name gives the Network and its Virtual_Switch (Req 10.10).
      const subnet = first(
        virtualNetworks.filter(
          (n) => n.fields[NETWORK_FIELDS.networkKind] === NETWORK_STATE.networkKind.subnet,
        ),
        "subnet",
      );
      const subnetSwitch = virtualSwitches.find((s) => s.groupEntities?.includes(subnet.key));
      const bySubnet = await search(subnet.name);
      const named = bySubnet.results.filter(
        (r) => r.key === subnet.key || r.key === subnetSwitch?.key,
      );
      expect(named.map((r) => [r.category, r.kind]).sort()).toEqual(
        [
          ["entity", NETWORK_KINDS.network],
          ["entity", NETWORK_KINDS.switch],
        ].sort(),
      );

      expect(problems).toEqual([]);
    } finally {
      await backend.stop();
    }
  });
});
