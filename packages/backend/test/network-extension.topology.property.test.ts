// Feature: network-topology, Property 10: Topology_Definitions change no Host, VM, Virtual_Interface,
// Network, or derived item.
// For all reported Inventories, including derived Virtual_Switch items, and Topology_Definitions in
// effect, with the Network_Extension the only enabled Extension beside the Compute_Extension that
// it builds on (hall-model Req 9.4), the Inventory of each Data_Hall holds the same Hosts, VMs,
// Virtual_Interfaces, Networks, Virtual_Switches, Virtual_Links, and Network_Representation
// memberships as with no Topology_Definition in effect.
//
// **Validates: Requirements 9.7**
//
// Each case holds:
// - one reported Inventory from hall-model's `arbRawInventory` over the registry of the Compute and
//   Network modules: Hosts, VMs, Switches, Networks, Network_Ports, Virtual_Interfaces,
//   Network_Cables, and memberships, reported with every feature of the registry or with a subset
//   of them, so that a provider without `network-cabling` (as AWS and Azure) or without
//   `network-interfaces` occurs, and with the memberships of some Virtual_Interfaces left out, so
//   that a file's Network_Membership entry can be the one membership of a Virtual_Interface. Some
//   reported Networks become subnets and virtual networks, and the report then holds the items that
//   `deriveVirtualSwitches` derives from them, as a Cloud_Adapter reports them: Virtual_Switches
//   with their Network_Representation memberships, access and uplink ports, uplink
//   Network_Cables, and Virtual_Links;
// - one or two Topology_Definitions in effect, each for one Data_Hall (a reported Region, or a
//   Region that the provider does not report). Each starts from administration's
//   `arbTopologyDefinitionFileFor` over the same declarations, which gives Switches with their
//   Network_Ports and Network_Cables among them, moved into the Data_Hall, and adds the entries
//   that reach the reported items: Switches that repeat a reported item's provider identifier,
//   Network_Ports of reported Hosts and Switches, of VMs (skipped, hall-model Req 9.15), and of
//   missing entities, Network_Cables between any Network_Ports, Virtual_Interfaces, and missing
//   Components, and Network_Membership entries of Virtual_Interfaces and Network_Ports in reported
//   Networks, in Switches, and in missing Group_Entities. Entries that repeat a reported provider
//   identifier are superseded (administration Req 5.13). No entry names a derived
//   identifier, since the upload rejects such a file (`checkDerivedReferences`, design choice 23).
//   Every MAC address and management address is written in its text form (`canonicalMac`, `canonicalIp`), and every file must pass the
//   Topology_Parser, whose definition becomes the items in effect through `toTopologyItems`, as the
//   DefinitionStore makes them.
//
// The test runs the real Inventory_Service twice over the same report from a Cloud_Adapter that
// returns it: once with no Topology_Definition in effect and once with the case's definitions.
// For each Data_Hall it compares the Hosts, VMs, Networks, and Virtual_Interfaces by key and record,
// and every derived item (the Virtual_Switches with their `groupEntities`, which hold the
// Network_Representation memberships, their ports, and the uplink cables and Virtual_Links).
// A Network_Membership entry may name a Virtual_Interface as its member (Req 9.5), which puts the
// membership in the Virtual_Interface's `groupEntities`; the membership is a relationship of the
// Association_Kind, not part of the Virtual_Interface, so `groupEntities` is compared apart: a
// Virtual_Interface with memberships of its own keeps exactly those, because the provider's
// memberships supersede the file's (administration Req 5.13). Counters at the end show that the
// cases applied Topology_Definition items, superseded some, and added memberships to
// Virtual_Interfaces.
import {
  type AdapterResult,
  type AuthResult,
  type CapabilitySet,
  type CloudAdapter,
  type CloudConnection,
  COMPUTE_KINDS,
  type Component,
  type ConnectionId,
  type DataHallId,
  type Entity,
  type FieldDecl,
  type FieldValues,
  type Inventory,
  type ItemKey,
  isDerivedProviderId,
  type KindName,
  matchesTextForm,
  NETWORK_STATE,
  type ProviderId,
  parseTopologyDefinitionFile,
  printTopologyDefinitionFile,
  type RawInventory,
  type ReadResult,
  type TextForm,
  type TopologyComponentEntry,
  type TopologyDefinitionFile,
  type TopologyEntityEntry,
  type TopologyItem,
  type TopologyLinkEntry,
  type TopologyMembershipEntry,
  toTopologyItems,
} from "@rackwalk/contract";
import {
  canonicalIp,
  canonicalMac,
  deriveVirtualSwitches,
  NETWORK_EXTENSION_NAME,
  NETWORK_FIELDS,
  NETWORK_KINDS,
  networkExtension,
} from "@rackwalk/extension-network";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DEFAULT_ADAPTER_CONSTRUCTORS } from "../src/adapters/factory.js";
import { SIMULATED_CLOUD_SIGN_IN } from "../src/adapters/simulated/simulated-adapter.js";
import { checkDerivedReferences } from "../src/administration/records.js";
import { SecretResolver } from "../src/config/secrets.js";
import { dataHallId } from "../src/core/keys.js";
import { COMPUTE_EXTENSION_NAME, computeExtension } from "../src/extensions/compute.js";
import { buildExtensionRegistry } from "../src/extensions/registry.js";
import { InventoryService } from "../src/inventory/inventory-service.js";
import {
  arbTopologyDefinitionFileFor,
  type DefinitionFileDeclarations,
} from "./support/arb/definition-files.js";
import { arbRawInventory } from "./support/arb/inventory.js";
import { fakeAdapterRuntime } from "./support/fake-runtime.js";

const NUM_RUNS = 100;

// ---------------------------------------------------------------------------------------------
// The enabled Extensions: the Compute_Extension and the Network_Extension
// ---------------------------------------------------------------------------------------------

const built = buildExtensionRegistry({}, [computeExtension, networkExtension]);
if (!built.ok) {
  throw new Error(built.faults.map((fault) => fault.message).join("\n"));
}
const REGISTRY = built.registry;
const DECLARATIONS = REGISTRY.declarations.map(({ declaration }) => declaration);
const FILE_DECLARATIONS: DefinitionFileDeclarations = {
  declarations: DECLARATIONS,
  registry: REGISTRY,
};

/** The text form of each declared field that has one, by kind and field name. */
const TEXT_FORMS_OF = new Map<KindName, ReadonlyMap<string, TextForm>>(
  DECLARATIONS.flatMap((declaration) =>
    [...declaration.entityKinds, ...declaration.componentKinds, ...declaration.linkKinds].map(
      ({ name, fields }): [KindName, ReadonlyMap<string, TextForm>] => [
        name,
        new Map(
          fields.flatMap((field: FieldDecl): [string, TextForm][] =>
            field.textForm === undefined ? [] : [[field.name, field.textForm]],
          ),
        ),
      ],
    ),
  ),
);

// ---------------------------------------------------------------------------------------------
// Canonical addresses
// ---------------------------------------------------------------------------------------------

function defined<T>(value: T | undefined, what: string): T {
  if (value === undefined) {
    throw new Error(`no ${what}`);
  }
  return value;
}

/** A MAC address in the `mac-address` text form. */
const arbMac: fc.Arbitrary<string> = fc
  .uint8Array({ minLength: 6, maxLength: 6 })
  .map((bytes) =>
    defined(
      canonicalMac([...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join(":")),
      "MAC address",
    ),
  );

/** An IPv4 or IPv6 address in the `ip-address` text form. */
const arbIp: fc.Arbitrary<string> = fc
  .oneof(fc.ipV4(), fc.ipV6())
  .map((text) => canonicalIp(text))
  .filter((ip): ip is string => ip !== undefined && matchesTextForm("ip-address", ip));

interface CanonicalValues {
  readonly macs: readonly string[];
  readonly ips: readonly string[];
}

function pickFrom<T>(items: readonly T[], at: number): T | undefined {
  return items.length === 0 ? undefined : items[at % items.length];
}

/** The fields with each text-form value replaced by a value written in its text form. */
function canonicalFields(
  kind: KindName,
  fields: FieldValues | undefined,
  values: CanonicalValues,
  at: number,
): FieldValues | undefined {
  if (fields === undefined) {
    return undefined;
  }
  const forms = TEXT_FORMS_OF.get(kind);
  const out: FieldValues = {};
  for (const [name, value] of Object.entries(fields)) {
    const form = forms?.get(name);
    if (form === undefined) {
      out[name] = value;
      continue;
    }
    const pool = form === "mac-address" ? values.macs : values.ips;
    const canonical = (offset: number) => defined(pickFrom(pool, at + offset), form);
    out[name] = Array.isArray(value) ? value.map((_, offset) => canonical(offset)) : canonical(0);
  }
  return out;
}

/** The entry with `fields` where they are given. */
function withFields<T extends object>(entry: T, fields: FieldValues | undefined): T {
  return fields === undefined || Object.keys(fields).length === 0 ? entry : { ...entry, fields };
}

// ---------------------------------------------------------------------------------------------
// Topology_Definitions over a reported Inventory
// ---------------------------------------------------------------------------------------------

type PortOwner = "reported" | "file" | "vm" | "missing";
type CableEnd = "reported-port" | "file-port" | "interface" | "missing";
type Member = "interface" | "reported-port" | "file-port";
type Group = "network" | "switch" | "missing";

interface FilePlan {
  readonly newRegion: boolean;
  readonly regionPick: number;
  /** Switches, Network_Ports, and Network_Cables among themselves (administration's arbitrary). */
  readonly base: TopologyDefinitionFile;
  readonly values: CanonicalValues;
  readonly switches: readonly {
    readonly reuse: boolean;
    readonly pick: number;
    readonly zonePick: number;
    readonly model: string | undefined;
    readonly address: boolean;
  }[];
  readonly ports: readonly {
    readonly owner: PortOwner;
    readonly ownerPick: number;
    readonly reuse: boolean;
    readonly idPick: number;
    readonly mac: boolean;
    readonly speed: number | undefined;
  }[];
  readonly cables: readonly {
    readonly ends: readonly [CableEnd, CableEnd];
    readonly picks: readonly [number, number];
    readonly reuse: boolean;
    readonly idPick: number;
    readonly speed: number | undefined;
  }[];
  readonly memberships: readonly {
    readonly member: Member;
    readonly group: Group;
    readonly picks: readonly [number, number];
  }[];
}

const arbSpeed = fc.option(fc.constantFrom(100, 1_000, 10_000, 25_000), { nil: undefined });

const arbFilePlan: fc.Arbitrary<FilePlan> = fc.record({
  newRegion: fc.oneof({ arbitrary: fc.constant(false), weight: 4 }, fc.constant(true)),
  regionPick: fc.nat(),
  base: arbTopologyDefinitionFileFor(FILE_DECLARATIONS).map(({ file }) => file),
  values: fc.record({
    macs: fc.array(arbMac, { minLength: 1, maxLength: 4 }),
    ips: fc.array(arbIp, { minLength: 1, maxLength: 4 }),
  }),
  switches: fc.array(
    fc.record({
      reuse: fc.boolean(),
      pick: fc.nat(),
      zonePick: fc.nat(),
      model: fc.option(fc.constantFrom("leaf-48x25g", "spine-32x100g", ""), { nil: undefined }),
      address: fc.boolean(),
    }),
    { maxLength: 3 },
  ),
  ports: fc.array(
    fc.record({
      owner: fc.constantFrom<PortOwner>("reported", "reported", "file", "vm", "missing"),
      ownerPick: fc.nat(),
      reuse: fc.oneof({ arbitrary: fc.constant(false), weight: 3 }, fc.constant(true)),
      idPick: fc.nat(),
      mac: fc.boolean(),
      speed: arbSpeed,
    }),
    { maxLength: 5 },
  ),
  cables: fc.array(
    fc.record({
      ends: fc.tuple(
        fc.constantFrom<CableEnd>("reported-port", "file-port", "interface", "missing"),
        fc.constantFrom<CableEnd>("reported-port", "file-port", "interface", "missing"),
      ),
      picks: fc.tuple(fc.nat(), fc.nat()),
      reuse: fc.oneof({ arbitrary: fc.constant(false), weight: 3 }, fc.constant(true)),
      idPick: fc.nat(),
      speed: arbSpeed,
    }),
    { maxLength: 4 },
  ),
  memberships: fc.array(
    fc.record({
      member: fc.constantFrom<Member>("interface", "interface", "reported-port", "file-port"),
      group: fc.constantFrom<Group>("network", "network", "network", "switch", "missing"),
      picks: fc.tuple(fc.nat(), fc.nat()),
    }),
    { maxLength: 5 },
  ),
});

/** The provider identifiers and Regions of a report that the file entries reach. */
interface ReportedPools {
  readonly regions: readonly string[];
  readonly ids: readonly ProviderId[];
  readonly portOwners: readonly ProviderId[];
  readonly vms: readonly ProviderId[];
  readonly networks: readonly ProviderId[];
  readonly ports: readonly ProviderId[];
  readonly interfaces: readonly ProviderId[];
  readonly zonesOf: (region: string) => readonly string[];
}

/** The identifiers that a file in effect can name: the reported ones that are not derived. */
function notDerived(ids: readonly ProviderId[]): ProviderId[] {
  return ids.filter((id) => !isDerivedProviderId(id));
}

function poolsOf(raw: RawInventory): ReportedPools {
  const entityIds = (kinds: readonly KindName[]) =>
    notDerived(
      raw.entities.filter(({ kind }) => kinds.includes(kind)).map(({ providerId }) => providerId),
    );
  const componentIds = (kind: KindName) =>
    notDerived(raw.components.filter((c) => c.kind === kind).map(({ providerId }) => providerId));
  return {
    regions: [
      ...new Set([...raw.regions.map(({ name }) => name), ...raw.entities.map((e) => e.region)]),
    ],
    ids: notDerived([
      ...raw.entities.map(({ providerId }) => providerId),
      ...raw.fallbackResources.map(({ providerId }) => providerId),
      ...raw.components.map(({ providerId }) => providerId),
      ...raw.links.map(({ providerId }) => providerId),
    ]),
    portOwners: entityIds([COMPUTE_KINDS.host, NETWORK_KINDS.switch]),
    vms: entityIds([COMPUTE_KINDS.vm]),
    networks: entityIds([NETWORK_KINDS.network]),
    ports: componentIds(NETWORK_KINDS.networkPort),
    interfaces: componentIds(NETWORK_KINDS.virtualInterface),
    zonesOf: (region) => [
      "none",
      ...new Set(
        raw.entities.flatMap((e) =>
          e.region === region && e.availabilityZone !== undefined ? [e.availabilityZone] : [],
        ),
      ),
    ],
  };
}

/** A Topology_Definition for one Data_Hall of the Cloud_Connection, from its plan. */
function buildFile(
  connectionId: ConnectionId,
  pools: ReportedPools,
  plan: FilePlan,
  fileIndex: number,
): TopologyDefinitionFile {
  const region =
    plan.newRegion || pools.regions.length === 0
      ? `topology-only-${fileIndex}`
      : defined(pickFrom(pools.regions, plan.regionPick), "Region");
  const { values } = plan;
  const used = new Set<ProviderId>();
  const fresh = (id: ProviderId): boolean => {
    if (used.has(id)) {
      return false;
    }
    used.add(id);
    return true;
  };
  let counter = 0;
  const newId = (what: string): ProviderId =>
    `topology ${fileIndex} ${what} ${counter++}` as ProviderId;
  const idOf = (reuse: boolean, pick: number, what: string): ProviderId =>
    (reuse ? pickFrom(pools.ids, pick) : undefined) ?? newId(what);
  const missing = (what: string): ProviderId => `missing ${fileIndex} ${what}` as ProviderId;

  // Switches: those of administration's arbitrary, moved into the Data_Hall, and those that
  // repeat reported provider identifiers.
  const entities: TopologyEntityEntry[] = [];
  plan.base.entities.forEach(({ fields, ...entry }, at) => {
    if (fresh(entry.id)) {
      entities.push(
        withFields({ ...entry, region }, canonicalFields(entry.kind, fields, values, at)),
      );
    }
  });
  plan.switches.forEach((s, at) => {
    const id = idOf(s.reuse, s.pick, "switch");
    if (!fresh(id)) {
      return;
    }
    const fields: FieldValues = {};
    if (s.model !== undefined) fields[NETWORK_FIELDS.model] = s.model;
    if (s.address)
      fields[NETWORK_FIELDS.managementAddress] = defined(pickFrom(values.ips, at), "IP");
    entities.push(
      withFields(
        {
          kind: NETWORK_KINDS.switch,
          id,
          name: `switch ${at}`,
          region,
          availabilityZone: defined(pickFrom(pools.zonesOf(region), s.zonePick), "zone"),
        },
        fields,
      ),
    );
  });
  const fileSwitches = entities
    .filter(({ kind }) => kind === NETWORK_KINDS.switch)
    .map(({ id }) => id);

  // Network_Ports: those of administration's arbitrary, and those of reported Hosts and Switches,
  // of the file's Switches, of VMs, and of missing entities.
  const components: TopologyComponentEntry[] = [];
  plan.base.components.forEach(({ fields, ...entry }, at) => {
    if (fresh(entry.id)) {
      components.push(withFields(entry, canonicalFields(entry.kind, fields, values, at)));
    }
  });
  plan.ports.forEach((p, at) => {
    const ownerPool =
      p.owner === "reported" ? pools.portOwners : p.owner === "file" ? fileSwitches : pools.vms;
    const entityId =
      p.owner === "missing"
        ? missing(`entity ${at}`)
        : (pickFrom(ownerPool, p.ownerPick) ?? missing(`entity ${at}`));
    const id = idOf(p.reuse, p.idPick, "port");
    if (!fresh(id)) {
      return;
    }
    const fields: FieldValues = {};
    if (p.mac) fields[NETWORK_FIELDS.mac] = defined(pickFrom(values.macs, at), "MAC");
    if (p.speed !== undefined) fields[NETWORK_FIELDS.speedMbps] = p.speed;
    components.push(
      withFields({ kind: NETWORK_KINDS.networkPort, id, name: `port ${at}`, entityId }, fields),
    );
  });
  const filePorts = components
    .filter(({ kind }) => kind === NETWORK_KINDS.networkPort)
    .map(({ id }) => id);

  // Network_Cables: those of administration's arbitrary, and those between any two Network_Ports
  // of the Data_Hall, Virtual_Interfaces, and missing Components.
  const links: TopologyLinkEntry[] = [];
  for (const { fields, ...entry } of plan.base.links) {
    if (fresh(entry.id)) {
      links.push(withFields(entry, fields));
    }
  }
  plan.cables.forEach((c, at) => {
    const end = (which: 0 | 1): ProviderId => {
      const source = c.ends[which];
      const pool =
        source === "reported-port"
          ? pools.ports
          : source === "file-port"
            ? filePorts
            : source === "interface"
              ? pools.interfaces
              : [];
      return pickFrom(pool, c.picks[which]) ?? missing(`component ${at} ${which}`);
    };
    const componentIds: [ProviderId, ProviderId] = [end(0), end(1)];
    if (componentIds[0] === componentIds[1]) {
      return;
    }
    const id = idOf(c.reuse, c.idPick, "cable");
    if (!fresh(id)) {
      return;
    }
    const fields: FieldValues = {};
    if (c.speed !== undefined) fields[NETWORK_FIELDS.speedMbps] = c.speed;
    links.push(withFields({ kind: NETWORK_KINDS.networkCable, id, componentIds }, fields));
  });

  // Network_Membership: Virtual_Interfaces and Network_Ports in reported Networks, in Switches
  // (no Group_Entity of the Association_Kind), and in missing Group_Entities.
  const memberships: TopologyMembershipEntry[] = [...plan.base.memberships];
  const seen = new Set(memberships.map((m) => JSON.stringify([m.memberId, m.groupEntityId])));
  plan.memberships.forEach((m, at) => {
    const memberPool =
      m.member === "interface"
        ? pools.interfaces
        : m.member === "reported-port"
          ? pools.ports
          : filePorts;
    const groupPool =
      m.group === "network" ? pools.networks : m.group === "switch" ? fileSwitches : [];
    const memberId = pickFrom(memberPool, m.picks[0]);
    const groupEntityId = pickFrom(groupPool, m.picks[1]) ?? missing(`group ${at}`);
    if (memberId === undefined) {
      return;
    }
    const key = JSON.stringify([memberId, groupEntityId]);
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    memberships.push({
      associationKind: NETWORK_KINDS.networkMembership,
      memberId,
      groupEntityId,
    });
  });

  return { connectionId, regionName: region, entities, components, links, memberships };
}

interface TopologyCase {
  readonly connectionId: ConnectionId;
  readonly raw: RawInventory;
  readonly capabilitySet: CapabilitySet;
  readonly receivedAt: number;
  /** The Topology_Definitions in effect, one per Data_Hall. */
  readonly files: readonly TopologyDefinitionFile[];
}

const SUBNET = NETWORK_STATE.networkKind.subnet;
const VNET = NETWORK_STATE.networkKind.virtualNetwork;
type NetworkKindPick = typeof SUBNET | typeof VNET | "keep";

/**
 * The report with some Networks made subnets and virtual networks, each subnet in a virtual network
 * where one is reported, and with the items that `deriveVirtualSwitches` derives from them
 * appended, as a Cloud_Adapter reports them (design choice 15).
 */
function withDerivedItems(
  raw: RawInventory,
  kinds: readonly NetworkKindPick[],
  vnetPicks: readonly number[],
): RawInventory {
  const entities = raw.entities.map((entity, at) => {
    const pick = kinds[at % kinds.length];
    if (entity.kind !== NETWORK_KINDS.network || pick === undefined || pick === "keep") {
      return entity;
    }
    return { ...entity, fields: { ...entity.fields, [NETWORK_FIELDS.networkKind]: pick } };
  });
  const networks = entities.filter(({ kind }) => kind === NETWORK_KINDS.network);
  const vnets = networks
    .filter(({ fields }) => fields[NETWORK_FIELDS.networkKind] === VNET)
    .map(({ providerId }) => providerId);
  const virtualNetworkOf = new Map<ProviderId, ProviderId>();
  networks.forEach((network, at) => {
    const vnet = pickFrom(vnets, vnetPicks[at % vnetPicks.length] ?? 0);
    if (network.fields[NETWORK_FIELDS.networkKind] === SUBNET && vnet !== undefined) {
      virtualNetworkOf.set(network.providerId, vnet);
    }
  });
  const derived = deriveVirtualSwitches({
    networks,
    interfaces: raw.components.filter(({ kind }) => kind === NETWORK_KINDS.virtualInterface),
    virtualNetworkOf,
  });
  return {
    ...raw,
    entities: [...entities, ...derived.entities],
    components: [...raw.components, ...derived.components],
    links: [...raw.links, ...derived.links],
  };
}

const arbTopologyCase: fc.Arbitrary<TopologyCase> = arbRawInventory({
  registry: REGISTRY,
  maxConnections: 1,
  topology: false,
}).chain(({ connections }) => {
  const connection = defined(connections[0], "Cloud_Connection");
  const full = [...connection.capabilitySet];
  return fc
    .record({
      capabilitySet: fc.oneof(
        { arbitrary: fc.constant(full), weight: 2 },
        { arbitrary: fc.subarray(full), weight: 1 },
      ),
      plans: fc.array(arbFilePlan, { minLength: 1, maxLength: 2 }),
      ungrouped: fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }),
      networkKinds: fc.array(fc.constantFrom<NetworkKindPick>(SUBNET, SUBNET, VNET, "keep"), {
        minLength: 1,
        maxLength: 8,
      }),
      vnetPicks: fc.array(fc.nat(), { minLength: 1, maxLength: 8 }),
    })
    .map(({ capabilitySet, plans, ungrouped, networkKinds, vnetPicks }): TopologyCase => {
      // Some reported Virtual_Interfaces report no membership, so that a Network_Membership entry
      // of the Topology_Definition is the one membership they have.
      const ungroupedRaw: RawInventory = {
        ...connection.raw,
        components: connection.raw.components.map((component, at) => {
          if (
            component.kind !== NETWORK_KINDS.virtualInterface ||
            !ungrouped[at % ungrouped.length]
          ) {
            return component;
          }
          const { groupEntities: _groups, ...rest } = component;
          return rest;
        }),
      };
      const raw = withDerivedItems(ungroupedRaw, networkKinds, vnetPicks);
      const pools = poolsOf(raw);
      const byRegion = new Map<string, TopologyDefinitionFile>();
      plans.forEach((plan, index) => {
        const file = buildFile(connection.connectionId, pools, plan, index);
        if (!byRegion.has(file.regionName)) {
          byRegion.set(file.regionName, file);
        }
      });
      return {
        connectionId: connection.connectionId,
        raw,
        capabilitySet,
        receivedAt: connection.receivedAt,
        files: [...byRegion.values()],
      };
    });
});

// ---------------------------------------------------------------------------------------------
// The Inventory_Service over a Cloud_Adapter that returns the report
// ---------------------------------------------------------------------------------------------

/** A Cloud_Adapter that authenticates and returns one report at every full read. */
class ReportingAdapter implements CloudAdapter {
  readonly capabilitySet: CapabilitySet;
  readonly cloudSignIn = SIMULATED_CLOUD_SIGN_IN;
  readonly #report: RawInventory;

  constructor(capabilitySet: CapabilitySet, report: RawInventory) {
    this.capabilitySet = capabilitySet;
    this.#report = report;
  }

  authenticate(): Promise<AuthResult> {
    return Promise.resolve({ outcome: "ok" });
  }

  retrieveInventory(): Promise<AdapterResult<RawInventory>> {
    return Promise.resolve({ outcome: "ok", value: structuredClone(this.#report) });
  }

  readOne(key: ItemKey): Promise<AdapterResult<ReadResult>> {
    return Promise.resolve({
      outcome: "ok",
      value: { result: "not-found", key, order: { basis: "sequence", value: 0 } },
    });
  }
}

interface Refreshed {
  readonly inventory: Inventory;
  readonly superseded: readonly TopologyItem[];
}

/** The Inventory of one full read through the Inventory_Service with `topology` in effect. */
async function refreshWith(c: TopologyCase, topology: readonly TopologyItem[]): Promise<Refreshed> {
  const { runtime } = fakeAdapterRuntime(c.receivedAt);
  const service = new InventoryService({
    registry: REGISTRY,
    runtime,
    secrets: new SecretResolver({ env: {} }),
    constructors: {
      ...DEFAULT_ADAPTER_CONSTRUCTORS,
      aws: () => new ReportingAdapter(c.capabilitySet, c.raw),
    },
    topology: (connectionId) => (connectionId === c.connectionId ? topology : []),
  });
  const connection: CloudConnection = {
    id: c.connectionId,
    name: "Topology property",
    adapterType: "aws",
    credentials: {},
    capabilityRemovals: [],
    excludedResourceTypes: [],
  };
  const loaded = await service.load([connection]);
  if (!loaded.ok) {
    throw new Error(`the Cloud_Connection did not load: ${JSON.stringify(loaded.faults)}`);
  }
  const result = await service.tick(c.connectionId);
  if (result.outcome !== "refreshed") {
    throw new Error(`the full read did not refresh: ${JSON.stringify(result)}`);
  }
  return { inventory: result.refresh.inventory, superseded: result.superseded };
}

// ---------------------------------------------------------------------------------------------
// The compared items
// ---------------------------------------------------------------------------------------------

const COMPARED_ENTITY_KINDS: ReadonlySet<KindName> = new Set([
  COMPUTE_KINDS.host,
  COMPUTE_KINDS.vm,
  NETWORK_KINDS.network,
]);

interface HallItems {
  /** The Hosts, VMs, and Networks of each Data_Hall, as `[Data_Hall, key, record]`, by key. */
  readonly entities: [DataHallId, string, Entity][];
  /** The Virtual_Interfaces of each Data_Hall without `groupEntities`, by key. */
  readonly interfaces: [DataHallId, string, Omit<Component, "groupEntities">][];
  /** The `groupEntities` of each Virtual_Interface, by key. */
  readonly interfaceGroups: ReadonlyMap<string, readonly string[]>;
  /**
   * Every derived item, as `[key, record]`, by key: the Virtual_Switches with their
   * `groupEntities` (the Network_Representation memberships), their ports, the uplink
   * Network_Cables, and the Virtual_Links.
   */
  readonly derived: [string, unknown][];
}

function byKey<T extends [DataHallId, string, unknown]>(a: T, b: T): number {
  return a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0;
}

function hallItemsOf(inventory: Inventory): HallItems {
  const regionOf = new Map(inventory.entities.map(({ key, region }) => [key as string, region]));
  const hall = (region: string | undefined) =>
    dataHallId(inventory.connectionId, region ?? "(no entity)");
  const entities = inventory.entities
    .filter(({ kind }) => COMPARED_ENTITY_KINDS.has(kind))
    .map((entity): [DataHallId, string, Entity] => [hall(entity.region), entity.key, entity])
    .sort(byKey);
  const virtualInterfaces = inventory.components.filter(
    ({ kind }) => kind === NETWORK_KINDS.virtualInterface,
  );
  const interfaces = virtualInterfaces
    .map(
      ({
        groupEntities: _groups,
        ...rest
      }): [DataHallId, string, Omit<Component, "groupEntities">] => [
        hall(regionOf.get(rest.entityKey)),
        rest.key,
        rest,
      ],
    )
    .sort(byKey);
  const interfaceGroups = new Map(
    virtualInterfaces.map(({ key, groupEntities }) => [key as string, groupEntities]),
  );
  const derived = [...inventory.entities, ...inventory.components, ...inventory.links]
    .filter(({ providerId }) => isDerivedProviderId(providerId))
    .map((item): [string, unknown] => [item.key, item])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return { entities, interfaces, interfaceGroups, derived };
}

/** The provider identifiers of the entries of the files. */
function entryIds(files: readonly TopologyDefinitionFile[]): Set<string> {
  return new Set(
    files.flatMap((file) => [
      ...file.entities.map(({ id }) => id),
      ...file.components.map(({ id }) => id),
      ...file.links.map(({ id }) => id),
    ]),
  );
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

describe("Feature: network-topology, Property 10: Topology_Definitions change no Host, VM, Virtual_Interface, Network, or derived item", () => {
  it("registers the Compute_Extension and the Network_Extension only", () => {
    expect(REGISTRY.declarations.map(({ declaration }) => declaration.name)).toEqual([
      COMPUTE_EXTENSION_NAME,
      NETWORK_EXTENSION_NAME,
    ]);
  });

  it("keeps the Hosts, VMs, Virtual_Interfaces, Networks, and derived items of each Data_Hall", async () => {
    const seen = {
      compared: 0,
      virtualSwitches: 0,
      virtualLinks: 0,
      applied: 0,
      superseded: 0,
      membershipsAdded: 0,
      memberships: 0,
    };
    await fc.assert(
      fc.asyncProperty(arbTopologyCase, async (c) => {
        // Every Topology_Definition is one that the Topology_Parser accepts (Req 9.1 to 9.6).
        const topology = c.files.flatMap((file) => {
          const parsed = parseTopologyDefinitionFile(
            printTopologyDefinitionFile(file),
            DECLARATIONS,
          );
          expect(parsed).toEqual({ ok: true, definition: file });
          // ... and that names no derived item, which the upload rejects (design choice 23).
          expect(checkDerivedReferences(file)).toEqual([]);
          return parsed.ok ? toTopologyItems(parsed.definition) : [];
        });

        const without = await refreshWith(c, []);
        const withDefinitions = await refreshWith(c, topology);
        const before = hallItemsOf(without.inventory);
        const after = hallItemsOf(withDefinitions.inventory);

        // The same Hosts, VMs, Networks, and Virtual_Interfaces in each Data_Hall.
        expect(after.entities).toEqual(before.entities);
        expect(after.interfaces).toEqual(before.interfaces);
        // The same Virtual_Switches, Network_Representation memberships, and Virtual_Links.
        expect(after.derived).toEqual(before.derived);
        const derivedEntities = without.inventory.entities.filter(({ providerId }) =>
          isDerivedProviderId(providerId),
        );
        if (derivedEntities.length > 0) seen.virtualSwitches += 1;
        if (without.inventory.links.some(({ kind }) => kind === NETWORK_KINDS.virtualLink)) {
          seen.virtualLinks += 1;
        }
        // A Virtual_Interface with memberships of its own keeps exactly those.
        for (const [key, groups] of before.interfaceGroups) {
          const now = after.interfaceGroups.get(key) ?? [];
          if (groups.length > 0) {
            expect(now, `the memberships of ${key}`).toEqual(groups);
          } else if (now.length > 0) {
            seen.membershipsAdded += 1;
          }
        }

        if (before.entities.length + before.interfaces.length > 0) seen.compared += 1;
        // Items that only a Topology_Definition gives entered the Inventory.
        const ids = entryIds(c.files);
        const reportedIds = new Set<string>(poolsOf(c.raw).ids);
        const added = [
          ...withDefinitions.inventory.entities,
          ...withDefinitions.inventory.components,
          ...withDefinitions.inventory.links,
        ].some(({ providerId }) => ids.has(providerId) && !reportedIds.has(providerId));
        if (added) seen.applied += 1;
        if (withDefinitions.superseded.length > 0) seen.superseded += 1;
        if (c.files.some(({ memberships }) => memberships.length > 0)) seen.memberships += 1;
      }),
      { numRuns: NUM_RUNS },
    );
    // The property is not vacuous: the cases hold reported items, apply Topology_Definition items,
    // supersede some, and add memberships to Virtual_Interfaces.
    expect(seen.compared).toBeGreaterThan(NUM_RUNS / 2);
    expect(seen.virtualSwitches).toBeGreaterThan(NUM_RUNS / 4);
    expect(seen.virtualLinks).toBeGreaterThan(NUM_RUNS / 10);
    expect(seen.applied).toBeGreaterThan(NUM_RUNS / 2);
    expect(seen.superseded).toBeGreaterThan(NUM_RUNS / 10);
    expect(seen.memberships).toBeGreaterThan(NUM_RUNS / 4);
    expect(seen.membershipsAdded).toBeGreaterThan(NUM_RUNS / 20);
  });
});
