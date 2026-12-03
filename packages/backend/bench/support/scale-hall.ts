// The in-process Data_Hall at the scale target that the benchmarks run against (hall-view
// tasks.md, task 19.3; design.md, design choice 26). The Requirement 7 benchmark
// (`bench/hall-data.perf.ts`) and the client benchmark (`bench/client/`) both use it, so both
// measure the same Data_Hall.
//
// The Data_Hall. The whole backend runs in-process through `createBackend`, with the
// Compute_Extension and the fixture Extension (`test/support/fixture-extension.ts`) enabled, real
// time, real timers, a SQLite file in a temporary directory, and the server on an ephemeral port of
// 127.0.0.1. One seeded simulated Cloud_Connection with one Region of 4 Availability_Zones gives
// one Data_Hall at the scale target of the hall-model Introduction (`SCALE_TARGET`), through the
// counts `FIXTURE_SCALE_COUNTS`. Migration_Rate and Fault_Rate are 0 and the simulation ticker
// never ticks, so nothing changes but what a benchmark sends. The Refresh_Interval is 300 seconds,
// the longest allowed, so no full refresh or interval recompute falls inside a measurement once the
// first refresh is applied.
//
// Access. Every hall data route and the State_Sync socket sit behind the access gate since
// access-and-audit, so the backend is created through `createSignedInBackend`
// (`test/support/signed-in-backend.ts`), with the fake Identity_Provider and an in-memory audit
// output, and a benchmark signs its Users in through the sign-in routes (`signIn`). The free port
// is chosen before the backend is created, and `server.publicUrl` names it, so the origin that a
// browser sends on the socket upgrade is the one that the gate expects. The Session limits are
// the longest allowed, because no benchmark sends activity reports. `startScaleHall` signs in one
// Administrator (`user`).
//
// The client. With `serveClient`, the Backend_Configuration names the built Rackwalk_Client
// (`packages/client/dist/app`, `CLIENT_ASSETS_DIR`) as `server.clientAssetsDir`, so the server
// serves it at `/` as in production. The fixture kinds have no client appearances, so they draw in
// the plain fallback appearances (design choice 26). `startScaleHall` checks that the client is
// built, since a missing directory is no startup fault and would only leave `/` a 404.
//
// The probe. A probe around the Simulated_Adapter (`probingConstructor`) records the full reads and
// delivers Change_Events through the adapter's Change_Event subscription, as a provider would.
// `ScaleChanges` builds them from the values that the Simulated_Adapter reported in the full read:
// each round gives new values of 1,000 distinct Hall_Items with one changed Health_Signal each (400
// VMs to fault, 250 Fixture_Ports to a 100% error rate, 200 Fixture_Interfaces and 100
// Fixture_Resources to warning, and 50 Fixture_Cables to a 10 dB loss), and each round takes other
// Hall_Items. The State_Sync groups a round into one update (hall-model Req 8.11), the 1,000-change
// update of hall-view Requirement 8, criterion 3. The probe keeps the Simulated_Adapter's read of
// the Activity_Values from the Inventory_Service (`AdapterProbe.readActivity`), so no activity
// timer reads on its own, and the Requirement 7 benchmark makes its one full read itself.
//
// The profiles (generic-resources design choice 16). Everything above describes the `fixture`
// profile, the default. The `generic` profile enables the Compute_Extension and the
// Generic_Extension instead, since the fixture Extension declares a fallback kind too and at most
// one may be enabled (hall-model Req 9.30): one Region of 4 Availability_Zones with 500 Hosts and
// 5,000 VMs each, and the Generic counts 4,500 per zone, 2,000 without a zone, and 0 percent
// without a status, so 20,000 resources, split by type (design choice 30) into 12,000
// Generic_Resources in at least 302 Generic_Racks and 8,000 Storage_Resources in at least 200
// Storage_Racks. Its rounds turn 500 VMs to fault and 250 Generic_Resources and 250
// Storage_Resources to warning, with strides of 40, 48, and 32. The `network` profile
// (network-topology design choice 14) enables the Compute_Extension and the Network_Extension: the
// same Region of 4 Availability_Zones with 500 Hosts and 5,000 VMs each, and the network counts
// of network-topology Requirement 11, criterion 21 (100 leaf Switches per zone, 16 spine
// Switches, 8 Network_Ports per Host, 4 Virtual_Interfaces per VM, and 1,000 Networks per zone),
// so 416 Switches, 44,800 Network_Ports, 80,000 Virtual_Interfaces, 22,400 Network_Cables, and
// 4,000 Networks. Its rounds turn 500 Virtual_Interfaces to `connectionState` Disconnected and
// 500 Network_Ports to `linkState` Down, each in the declared field and the Health_Signal of the
// same name, since the Simulated_Adapter reports both with the same value. The `all` profile
// (hall-polish Requirement 27, criterion 1; decisions item 47) enables the Compute_Extension, the
// Network_Extension, and the Generic_Extension in one Data_Hall: one Region of 5
// Availability_Zones with 400 Hosts and 4,000 VMs each, 97 leaf Switches per zone and 15 spine
// Switches, 8 Network_Ports per Host, 4 Virtual_Interfaces per VM, 800 Networks per zone, and the
// Generic counts 3,600 per zone and 2,000 without a zone, with the Simulated Activity_Interval at
// its default of 60 seconds. So 500 Switches, 46,550 Network_Ports, 80,000 Virtual_Interfaces,
// 23,275 Network_Cables, 4,000 Networks, and 20,000 resources, split by type into 12,000
// Generic_Resources in at least 300 Generic_Racks and 8,000 Storage_Resources in at least 200
// Storage_Racks, below the network scale of Assumption 7 where `ALL_SCALE` says why. Its Rows
// therefore hold five Availability_Zones, and the 2,000 resources without a zone fill Rows without
// one, so the Data_Hall has five Zone_Blocks and the Regional_Block (hall-polish task 46.4). It
// leaves VM_Slots_Per_Rack at its default of 30 (hall-polish Requirement 40, criterion 5; task
// 66.2), so its 20,000 VMs fill at least 670 VM_Racks (134 per zone, about 667 in all), and the
// scale hall checks that every VM_Rack has 30 Rack_Slots; `rackCountsOf` gives the Racks of each
// Rack_Kind that the benchmarks report. Its rounds
// turn 250 VMs to fault, 250 Network_Ports to `linkState` Down, 250 Virtual_Interfaces to
// `connectionState` Disconnected, and 250 Generic_Resources to warning. The `virtual-switch`
// profile (network-topology design choice 24; Requirement 11, criterion 29) enables the
// Compute_Extension and the Network_Extension with the `network` profile's Hosts, VMs, Switches,
// ports, and interfaces, but 1 Network per zone, 16 virtual networks, and 995 subnets per zone, so
// 4,412 Switches (3,996 Virtual_Switches), 132,760 Network_Ports, 80,000 Virtual_Interfaces,
// 26,380 Network_Cables, 80,000 Virtual_Links, 4,000 Networks, and 275,996 memberships (272,000
// Network_Membership and 3,996 Network_Representation). Its rounds turn 500 Virtual_Interfaces to
// `connectionState` Disconnected and their 500 access ports to `linkState` and
// `administrativeState` Down, which is what 500 disconnects cause. The `network` and `all`
// profiles set the virtual network and subnet counts to 0 to keep their totals. A profile gives the
// module list, the count of Availability_Zones, the `extensions` section, the Simulated_Adapter counts, the counts that a benchmark
// checks before it measures (`ScaleExpectation`), the line of its own counts that the benchmarks
// report (`scaleCountsLine`), and the change mix of a round. Both benchmarks read the profile from
// `RACKWALK_BENCH_PROFILE` (`benchProfile`).
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { type AddressInfo, createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import {
  ACTIVITY_INTERVAL_RANGES,
  type ActivityRead,
  type AdapterResult,
  type ChangeEvent,
  type ChangeEventSink,
  type CloudAdapter,
  COMPUTE_KINDS,
  CORE_SETTING_RANGES,
  type ConnectionId,
  type DataHallId,
  type ExtensionModule,
  type FieldValue,
  NETWORK_STATE,
  type ProviderOrder,
  type RawComponent,
  type RawEntity,
  type RawFallbackResource,
  type RawHealthSignal,
  type RawInventory,
  type RawItem,
  type RawLink,
  type Role,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import {
  GENERIC_COUNTS,
  GENERIC_EXTENSION_NAME,
  GENERIC_KINDS,
  genericExtension,
  PROVIDER_TYPES,
} from "@rackwalk/extension-generic";
import {
  accessPortProviderId,
  NETWORK_COUNTS,
  NETWORK_EXTENSION_NAME,
  NETWORK_FIELDS,
  NETWORK_KINDS,
  NETWORK_SIGNALS,
  networkExtension,
} from "@rackwalk/extension-network";
import {
  type AdapterConstructor,
  simulatedAdapterConstructor,
} from "../../src/adapters/factory.js";
import type { Backend, BackendAddress, BackendProblem } from "../../src/backend.js";
import { computeExtension } from "../../src/extensions/compute.js";
import { keyOfRawItem } from "../../src/inventory/normalize.js";
import { hallContentsOf } from "../../src/sync/diff.js";
import type { WorldState } from "../../src/sync/world-state.js";
import { TEST_ACCESS_CONFIG, TEST_AUDIT_CONFIG } from "../../test/support/access-config.js";
import { FakeTicker } from "../../test/support/fake-runtime.js";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_KINDS,
  FIXTURE_RESOURCE_TYPES,
  FIXTURE_SCALE_COUNTS,
  FIXTURE_SIGNALS,
  fixtureExtension,
  SCALE_TARGET,
} from "../../test/support/fixture-extension.js";
import { createSignedInBackend, type SignedInUser } from "../../test/support/signed-in-backend.js";

// ---------------------------------------------------------------------------------------------
// The setup
// ---------------------------------------------------------------------------------------------

export const CONNECTION = "scale" as ConnectionId;
/** The loopback address that the scale hall listens on. */
const HOST = "127.0.0.1";
const ZONES = 4;
const REFRESH_INTERVAL_SECONDS = 300;

/** The changed Hall_Items of one round (hall-view Requirement 8, criterion 3). */
export const CHANGED_ITEMS = 1_000;

/** How long a benchmark waits for the first full refresh and for each update to arrive. */
export const WAIT_LIMIT_MS = 20 * 60_000;
const POLL_MS = 5;

/** The built Rackwalk_Client (`npm run build --workspace=@rackwalk/client`), absolute. */
export const CLIENT_ASSETS_DIR = fileURLToPath(
  new URL("../../../client/dist/app", import.meta.url),
);

// ---------------------------------------------------------------------------------------------
// The profiles
// ---------------------------------------------------------------------------------------------

/** What the scale hall enables and generates (file header, "The profiles"). */
export type ScaleHallProfile = "fixture" | "generic" | "network" | "all" | "virtual-switch";

export const SCALE_HALL_PROFILES: readonly ScaleHallProfile[] = [
  "fixture",
  "generic",
  "network",
  "all",
  "virtual-switch",
];

/** The environment variable from which both benchmarks read the profile. */
export const BENCH_PROFILE_VARIABLE = "RACKWALK_BENCH_PROFILE";

/** The profile that `RACKWALK_BENCH_PROFILE` names; `fixture` where it is unset or empty. */
export function benchProfile(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ScaleHallProfile {
  const value = (env[BENCH_PROFILE_VARIABLE] ?? "").trim().toLowerCase();
  if (value === "") {
    return "fixture";
  }
  const profile = SCALE_HALL_PROFILES.find((name) => name === value);
  if (profile === undefined) {
    throw new Error(
      `${BENCH_PROFILE_VARIABLE} is "${value}"; expected one of ${SCALE_HALL_PROFILES.join(", ")}`,
    );
  }
  return profile;
}

/** The counts of one Data_Hall in the served state. */
export interface HallScale {
  readonly hosts: number;
  readonly vms: number;
  readonly extensionEquipment: number;
  readonly entitiesWithoutEquipment: number;
  readonly components: number;
  readonly links: number;
  readonly memberships: number;
  readonly genericResources: number;
  readonly genericRacks: number;
  readonly storageResources: number;
  readonly storageRacks: number;
  readonly switches: number;
  /** The Switches that report `represents`: the Virtual_Switches (network-topology Req 14). */
  readonly virtualSwitches: number;
  readonly networkRacks: number;
  readonly hostRacks: number;
  readonly vmRacks: number;
  /**
   * The Rack_Slot count of every VM_Rack: 0 without VM_Racks, -1 where two VM_Racks differ
   * (hall-polish Requirement 40, criterion 5).
   */
  readonly vmRackSlots: number;
  readonly networkPorts: number;
  readonly virtualInterfaces: number;
  readonly networkCables: number;
  readonly virtualLinks: number;
  readonly networks: number;
  readonly racks: number;
  readonly rows: number;
}

/** The counts that a benchmark checks before it measures: exact values and lower bounds. */
export interface ScaleExpectation {
  readonly exact: Partial<Record<keyof HallScale, number>>;
  readonly atLeast: Partial<Record<keyof HallScale, number>>;
}

/** The Generic counts of the `generic` profile (generic-resources design choice 16). */
const GENERIC_SCALE_COUNTS = {
  [GENERIC_COUNTS.resourcesPerAvailabilityZone]: 4_500,
  [GENERIC_COUNTS.resourcesPerDataHallWithoutZone]: 2_000,
  [GENERIC_COUNTS.percentWithoutStatus]: 0,
} as const;

/**
 * 4,500 × 4 zones + 2,000 without a zone, split by type (design choice 30): 3 of the 5 provider
 * types in turn are no Storage_Type, so 2,700 per zone and 1,200 without a zone.
 */
const GENERIC_SCALE_RESOURCES = 12_000;
/** `disk` and `storage bucket`: 1,800 per zone and 800 without a zone. */
const GENERIC_SCALE_STORAGE_RESOURCES = 8_000;
/** 68 per zone for 2,700 at 40 Rack_Slots, and 30 for the 1,200 without a zone. */
const GENERIC_SCALE_MIN_RACKS = 302;
/** 45 per zone for 1,800 at 40 Rack_Slots, and 20 for the 800 without a zone. */
const GENERIC_SCALE_MIN_STORAGE_RACKS = 200;

/**
 * The network counts of the `network` profile (network-topology design choice 14; Requirement 11,
 * criterion 21).
 */
const NETWORK_SCALE_COUNTS = {
  [NETWORK_COUNTS.leafSwitchesPerZone]: 100,
  [NETWORK_COUNTS.spineSwitchesPerDataHall]: 16,
  [NETWORK_COUNTS.networkPortsPerHost]: 8,
  [NETWORK_COUNTS.virtualInterfacesPerVm]: 4,
  [NETWORK_COUNTS.networksPerZone]: 1_000,
  // No subnets or virtual networks, so the totals stay those of criterion 21 (design choice 24).
  [NETWORK_COUNTS.virtualNetworksPerDataHall]: 0,
  [NETWORK_COUNTS.subnetsPerZone]: 0,
} as const;

/** What the `network` profile generates (network-topology Requirement 11, criterion 21). */
const NETWORK_SCALE = {
  /** 100 leaf Switches × 4 zones + 16 spine Switches. */
  switches: 416,
  /** 8 per Host and its leaf end (2 × 16,000), and both ends of 400 × 16 uplinks (2 × 6,400). */
  networkPorts: 44_800,
  /** 4 × 20,000 VMs. */
  virtualInterfaces: 80_000,
  /** 16,000 Host cables and 6,400 leaf-to-spine cables. */
  networkCables: 22_400,
  /** 1,000 × 4 zones. */
  networks: 4_000,
} as const;

/** The Availability_Zones of the `all` profile's one Region (hall-polish decisions item 47). */
const ALL_ZONES = 5;

/**
 * The Simulated_Adapter counts of the `all` profile (hall-polish Requirement 27, criterion 1;
 * decisions item 47): the network counts closest to Assumption 7 within the Network_Extension's
 * ranges, and the Generic counts of 20,000 Generic_Resources over 5 zones.
 */
const ALL_EXTENSION_COUNTS = {
  [NETWORK_EXTENSION_NAME]: {
    [NETWORK_COUNTS.leafSwitchesPerZone]: 97,
    [NETWORK_COUNTS.spineSwitchesPerDataHall]: 15,
    [NETWORK_COUNTS.networkPortsPerHost]: 8,
    [NETWORK_COUNTS.virtualInterfacesPerVm]: 4,
    [NETWORK_COUNTS.networksPerZone]: 800,
    [NETWORK_COUNTS.virtualNetworksPerDataHall]: 0,
    [NETWORK_COUNTS.subnetsPerZone]: 0,
  },
  [GENERIC_EXTENSION_NAME]: {
    [GENERIC_COUNTS.resourcesPerAvailabilityZone]: 3_600,
    [GENERIC_COUNTS.resourcesPerDataHallWithoutZone]: 2_000,
    [GENERIC_COUNTS.percentWithoutStatus]: 0,
  },
} as const;

/**
 * What the `all` profile generates (hall-polish decisions item 47).
 *
 * The shortfall against Assumption 7. The Switches, Virtual_Interfaces, Networks, Hosts, VMs, and
 * Generic_Resources meet the scale target. The Network_Ports fall 3,450 short of 50,000 and the
 * Network_Cables 1,725 short of 25,000, because the simulation builds a leaf-and-spine fabric:
 * each Host port is cabled to a leaf Switch (two Network_Ports per cable) and each leaf Switch to
 * each spine Switch (two more per cable), so Network_Ports = 2 × 8 × 2,000 + 2 × leaves × spines.
 * The Network_Extension caps `networkPortsPerHost` at 8 and `spineSwitchesPerDataHall` at 16, and
 * `leafSwitchesPerZone` is the same in every zone. Within 500 Switches over 5 zones, 97 leaf
 * Switches per zone and 15 spine Switches give 500 Switches exactly, and no split within the
 * ranges reaches 50,000 Network_Ports (user decision, 2026-12-02).
 */
const ALL_SCALE = {
  hosts: SCALE_TARGET.hosts,
  vms: SCALE_TARGET.vms,
  /** 97 leaf Switches × 5 zones + 15 spine Switches. */
  switches: 500,
  /** 8 per Host and its leaf end (2 × 16,000), and both ends of 485 × 15 uplinks (2 × 7,275). */
  networkPorts: 46_550,
  /** 4 × 20,000 VMs. */
  virtualInterfaces: 80_000,
  /** 16,000 Host cables and 7,275 leaf-to-spine cables. */
  networkCables: 23_275,
  /** 800 × 5 zones. */
  networks: 4_000,
  /**
   * 3,600 × 5 zones + 2,000 without a zone, split by type (generic-resources design choice 30):
   * 3 of the 5 provider types in turn are no Storage_Type, so 2,160 per zone and 1,200 without a
   * zone.
   */
  genericResources: 12_000,
  /** `disk` and `storage bucket`: 1,440 per zone and 800 without a zone. */
  storageResources: 8_000,
} as const;

/**
 * VM_Slots_Per_Rack of the `all` profile (hall-polish Requirement 40, criterion 5; task 66.2). The
 * profile's Backend_Configuration sets no `vmSlotsPerRack`, so the default of 30 is in effect, and
 * the scale hall checks that every VM_Rack has that many Rack_Slots before anything is measured.
 */
const ALL_VM_SLOTS_PER_RACK = CORE_SETTING_RANGES.vmSlotsPerRack.default;
/** 4,000 VMs per zone in VM_Racks of 30 Rack_Slots: 134 per zone (about 667 for 20,000 VMs). */
const ALL_MIN_VM_RACKS =
  ALL_ZONES * Math.ceil(SCALE_TARGET.vms / ALL_ZONES / ALL_VM_SLOTS_PER_RACK);
/** 400 Hosts per zone in Host_Racks of 20 Rack_Slots: 20 per zone. */
const ALL_MIN_HOST_RACKS =
  ALL_ZONES *
  Math.ceil(SCALE_TARGET.hosts / ALL_ZONES / CORE_SETTING_RANGES.hostSlotsPerRack.default);
/** 54 per zone for 2,160 at 40 Rack_Slots, and 30 for the 1,200 without a zone. */
const ALL_MIN_GENERIC_RACKS = 300;
/** 36 per zone for 1,440 at 40 Rack_Slots, and 20 for the 800 without a zone. */
const ALL_MIN_STORAGE_RACKS = 200;

/**
 * The network counts of the `virtual-switch` profile (network-topology design choice 24;
 * Requirement 11, criterion 29).
 */
const VIRTUAL_SWITCH_SCALE_COUNTS = {
  [NETWORK_COUNTS.leafSwitchesPerZone]: 100,
  [NETWORK_COUNTS.spineSwitchesPerDataHall]: 16,
  [NETWORK_COUNTS.networkPortsPerHost]: 8,
  [NETWORK_COUNTS.virtualInterfacesPerVm]: 4,
  [NETWORK_COUNTS.networksPerZone]: 1,
  [NETWORK_COUNTS.virtualNetworksPerDataHall]: 16,
  [NETWORK_COUNTS.subnetsPerZone]: 995,
} as const;

/** What the `virtual-switch` profile generates (design choice 24; Requirement 11, criterion 29). */
const VIRTUAL_SWITCH_SCALE = {
  hosts: SCALE_TARGET.hosts,
  vms: SCALE_TARGET.vms,
  /** 416 physical Switches and 3,996 Virtual_Switches. */
  switches: 4_412,
  /** One for each of the 16 virtual networks and the 995 × 4 = 3,980 subnets. */
  virtualSwitches: 3_996,
  /** 44,800 physical, 80,000 access ports, and 2 × 3,980 uplink ports. */
  networkPorts: 132_760,
  /** 4 × 20,000 VMs. */
  virtualInterfaces: 80_000,
  /** 22,400 physical and 3,980 subnet-to-virtual-network uplinks. */
  networkCables: 26_380,
  /** One for each Virtual_Interface. */
  virtualLinks: 80_000,
  /** 4 VLANs, 16 virtual networks, and 3,980 subnets. */
  networks: 4_000,
  /**
   * 272,000 Network_Membership (each Virtual_Interface in its VLAN, its subnet, and its virtual
   * network, and 16,000 Host ports and 16,000 leaf-switch ports in a VLAN) and 3,996
   * Network_Representation memberships.
   */
  memberships: 272_000 + 3_996,
} as const;

/** One value that a change sets: the Health_Signal and, where `field` is given, that field too. */
interface SignalChange {
  readonly signal: string;
  readonly value: FieldValue;
  readonly field?: string;
}

/**
 * One part of a round: `count` items of the candidates, spread evenly (`spread`), each with every
 * change applied. Two groups whose candidate lists have the same length take the items at the same
 * positions, which the `virtual-switch` profile uses to change each Virtual_Interface together with
 * its access port.
 */
interface ChangeGroup {
  readonly count: number;
  readonly candidates: readonly RawItem[];
  readonly changes: readonly SignalChange[];
}

interface ProfileSetup {
  readonly modules: readonly ExtensionModule[];
  /** The Availability_Zones of the one Region, over which the Hosts and VMs are spread evenly. */
  readonly zones: number;
  /** The Simulated Activity_Interval in seconds; absent leaves the setting out of the section. */
  readonly activityIntervalSeconds?: number;
  readonly extensions: Readonly<Record<string, { readonly enabled: boolean }>>;
  readonly extensionCounts: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly expected: ScaleExpectation;
  /** The profile's own counts of the scale, as the benchmarks report them. */
  readonly countsLine: (scale: HallScale) => string;
  /** The change mix of a round, from the full read; the counts add up to CHANGED_ITEMS. */
  readonly groups: (raw: RawInventory) => readonly ChangeGroup[];
}

/** A Virtual_Interface to Disconnected, in the declared field and the Health_Signal. */
const DISCONNECTED: SignalChange = {
  signal: NETWORK_SIGNALS.connectionState,
  field: NETWORK_FIELDS.connectionState,
  value: NETWORK_STATE.connectionState.disconnected,
};
/** A Network_Port's `linkState` to Down, in the declared field and the Health_Signal. */
const LINK_DOWN: SignalChange = {
  signal: NETWORK_SIGNALS.linkState,
  field: NETWORK_FIELDS.linkState,
  value: NETWORK_STATE.linkState.down,
};
/** A Network_Port's `administrativeState` to Down, in the declared field and the Health_Signal. */
const ADMIN_DOWN: SignalChange = {
  signal: NETWORK_SIGNALS.administrativeState,
  field: NETWORK_FIELDS.administrativeState,
  value: NETWORK_STATE.administrativeState.down,
};

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const formatCount = (value: number): string => integer.format(value);

const vmsOf = (raw: RawInventory): RawEntity[] =>
  raw.entities.filter(({ kind }) => kind === COMPUTE_KINDS.vm);

const asEntities = (items: readonly RawEntity[]): RawItem[] =>
  items.map((item) => ({ ...item, category: "entity" }));
const asComponents = (items: readonly RawComponent[]): RawItem[] =>
  items.map((item) => ({ ...item, category: "component" }));
const asResources = (items: readonly RawFallbackResource[]): RawItem[] =>
  items.map((item) => ({ ...item, category: "fallback-resource" }));
const asLinks = (items: readonly RawLink[]): RawItem[] =>
  items.map((item) => ({ ...item, category: "link" }));

/** Each profile's setup (file header, "The profiles"). */
const PROFILES: Readonly<Record<ScaleHallProfile, ProfileSetup>> = {
  fixture: {
    modules: [computeExtension, fixtureExtension],
    zones: ZONES,
    extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } },
    extensionCounts: { [FIXTURE_EXTENSION_NAME]: FIXTURE_SCALE_COUNTS },
    expected: { exact: { ...SCALE_TARGET }, atLeast: {} },
    countsLine: (scale) =>
      `${formatCount(scale.components)} Components, ${formatCount(scale.links)} Links, ` +
      `${formatCount(scale.memberships)} memberships`,
    groups: (raw) => {
      const resourceTypes = new Set<string>(FIXTURE_RESOURCE_TYPES);
      const components = (kind: string) => raw.components.filter((item) => item.kind === kind);
      return [
        {
          count: 400,
          candidates: asEntities(vmsOf(raw)),
          changes: [{ signal: STATUS_SIGNAL, value: "fault" }],
        },
        {
          count: 250,
          candidates: asComponents(components(FIXTURE_KINDS.port)),
          changes: [{ signal: FIXTURE_SIGNALS.errorRate, value: 100 }],
        },
        {
          count: 200,
          candidates: asComponents(components(FIXTURE_KINDS.interface)),
          changes: [{ signal: FIXTURE_SIGNALS.status, value: "warning" }],
        },
        {
          count: 100,
          candidates: asResources(
            raw.fallbackResources.filter(({ providerType }) => resourceTypes.has(providerType)),
          ),
          changes: [{ signal: FIXTURE_SIGNALS.status, value: "warning" }],
        },
        {
          count: 50,
          candidates: asLinks(raw.links.filter(({ kind }) => kind === FIXTURE_KINDS.cable)),
          changes: [{ signal: FIXTURE_SIGNALS.signalLoss, value: 10 }],
        },
      ];
    },
  },
  generic: {
    modules: [computeExtension, genericExtension],
    zones: ZONES,
    extensions: { [GENERIC_EXTENSION_NAME]: { enabled: true } },
    extensionCounts: { [GENERIC_EXTENSION_NAME]: GENERIC_SCALE_COUNTS },
    expected: {
      exact: {
        hosts: SCALE_TARGET.hosts,
        vms: SCALE_TARGET.vms,
        genericResources: GENERIC_SCALE_RESOURCES,
        storageResources: GENERIC_SCALE_STORAGE_RESOURCES,
      },
      atLeast: {
        genericRacks: GENERIC_SCALE_MIN_RACKS,
        storageRacks: GENERIC_SCALE_MIN_STORAGE_RACKS,
      },
    },
    countsLine: (scale) =>
      `${formatCount(scale.genericResources)} Generic_Resources in ` +
      `${formatCount(scale.genericRacks)} Generic_Racks, ` +
      `${formatCount(scale.storageResources)} Storage_Resources in ` +
      `${formatCount(scale.storageRacks)} Storage_Racks`,
    groups: (raw) => {
      const resourceTypes = new Set<string>(PROVIDER_TYPES);
      return [
        {
          count: 500,
          candidates: asEntities(vmsOf(raw)),
          changes: [{ signal: STATUS_SIGNAL, value: "fault" }],
        },
        {
          count: 250,
          candidates: asResources(
            raw.fallbackResources.filter(({ providerType }) => resourceTypes.has(providerType)),
          ),
          changes: [{ signal: STATUS_SIGNAL, value: "warning" }],
        },
        {
          count: 250,
          candidates: asEntities(
            raw.entities.filter(({ kind }) => kind === GENERIC_KINDS.storageResource),
          ),
          changes: [{ signal: STATUS_SIGNAL, value: "warning" }],
        },
      ];
    },
  },
  network: {
    modules: [computeExtension, networkExtension],
    zones: ZONES,
    extensions: { [NETWORK_EXTENSION_NAME]: { enabled: true } },
    extensionCounts: { [NETWORK_EXTENSION_NAME]: NETWORK_SCALE_COUNTS },
    expected: {
      exact: { hosts: SCALE_TARGET.hosts, vms: SCALE_TARGET.vms, ...NETWORK_SCALE },
      atLeast: {},
    },
    countsLine: (scale) =>
      `${formatCount(scale.switches)} Switches in ${formatCount(scale.networkRacks)} Network_Racks, ` +
      `${formatCount(scale.networkPorts)} Network_Ports, ` +
      `${formatCount(scale.virtualInterfaces)} Virtual_Interfaces, ` +
      `${formatCount(scale.networkCables)} Network_Cables, ${formatCount(scale.networks)} Networks, ` +
      `${formatCount(scale.memberships)} Network memberships`,
    groups: (raw) => {
      const components = (kind: string) => raw.components.filter((item) => item.kind === kind);
      return [
        {
          count: 500,
          candidates: asComponents(components(NETWORK_KINDS.virtualInterface)),
          changes: [DISCONNECTED],
        },
        {
          count: 500,
          candidates: asComponents(components(NETWORK_KINDS.networkPort)),
          changes: [LINK_DOWN],
        },
      ];
    },
  },
  all: {
    modules: [computeExtension, networkExtension, genericExtension],
    zones: ALL_ZONES,
    activityIntervalSeconds: ACTIVITY_INTERVAL_RANGES.simulated.default,
    extensions: {
      [NETWORK_EXTENSION_NAME]: { enabled: true },
      [GENERIC_EXTENSION_NAME]: { enabled: true },
    },
    extensionCounts: ALL_EXTENSION_COUNTS,
    expected: {
      exact: { ...ALL_SCALE, vmRackSlots: ALL_VM_SLOTS_PER_RACK },
      atLeast: {
        hostRacks: ALL_MIN_HOST_RACKS,
        vmRacks: ALL_MIN_VM_RACKS,
        genericRacks: ALL_MIN_GENERIC_RACKS,
        storageRacks: ALL_MIN_STORAGE_RACKS,
      },
    },
    countsLine: (scale) =>
      `${formatCount(scale.hosts)} Hosts in ${formatCount(scale.hostRacks)} Host_Racks, ` +
      `${formatCount(scale.vms)} VMs in ${formatCount(scale.vmRacks)} VM_Racks of ` +
      `${formatCount(scale.vmRackSlots)} Rack_Slots, ` +
      `${formatCount(scale.switches)} Switches in ${formatCount(scale.networkRacks)} Network_Racks, ` +
      `${formatCount(scale.networkPorts)} Network_Ports, ` +
      `${formatCount(scale.virtualInterfaces)} Virtual_Interfaces, ` +
      `${formatCount(scale.networkCables)} Network_Cables, ${formatCount(scale.networks)} Networks, ` +
      `${formatCount(scale.memberships)} Network memberships, ` +
      `${formatCount(scale.genericResources)} Generic_Resources in ` +
      `${formatCount(scale.genericRacks)} Generic_Racks, ` +
      `${formatCount(scale.storageResources)} Storage_Resources in ` +
      `${formatCount(scale.storageRacks)} Storage_Racks`,
    groups: (raw) => {
      const components = (kind: string) => raw.components.filter((item) => item.kind === kind);
      const resourceTypes = new Set<string>(PROVIDER_TYPES);
      return [
        {
          count: 250,
          candidates: asEntities(vmsOf(raw)),
          changes: [{ signal: STATUS_SIGNAL, value: "fault" }],
        },
        {
          count: 250,
          candidates: asComponents(components(NETWORK_KINDS.networkPort)),
          changes: [LINK_DOWN],
        },
        {
          count: 250,
          candidates: asComponents(components(NETWORK_KINDS.virtualInterface)),
          changes: [DISCONNECTED],
        },
        {
          count: 250,
          candidates: asResources(
            raw.fallbackResources.filter(({ providerType }) => resourceTypes.has(providerType)),
          ),
          changes: [{ signal: STATUS_SIGNAL, value: "warning" }],
        },
      ];
    },
  },
  "virtual-switch": {
    modules: [computeExtension, networkExtension],
    zones: ZONES,
    extensions: { [NETWORK_EXTENSION_NAME]: { enabled: true } },
    extensionCounts: { [NETWORK_EXTENSION_NAME]: VIRTUAL_SWITCH_SCALE_COUNTS },
    expected: { exact: { ...VIRTUAL_SWITCH_SCALE }, atLeast: {} },
    countsLine: (scale) =>
      `${formatCount(scale.switches)} Switches (${formatCount(scale.virtualSwitches)} Virtual_Switches) ` +
      `in ${formatCount(scale.networkRacks)} Network_Racks, ` +
      `${formatCount(scale.networkPorts)} Network_Ports, ` +
      `${formatCount(scale.virtualInterfaces)} Virtual_Interfaces, ` +
      `${formatCount(scale.networkCables)} Network_Cables, ` +
      `${formatCount(scale.virtualLinks)} Virtual_Links, ${formatCount(scale.networks)} Networks, ` +
      `${formatCount(scale.memberships)} Network memberships`,
    groups: (raw) => {
      // Each Virtual_Interface with an access port, and that access port at the same position, so
      // that the two groups change the same 500 interfaces and their ports (design choice 24).
      const ports = new Map<string, RawComponent>();
      for (const component of raw.components) {
        if (component.kind === NETWORK_KINDS.networkPort) {
          ports.set(component.providerId, component);
        }
      }
      const interfaces: RawComponent[] = [];
      const accessPorts: RawComponent[] = [];
      for (const component of raw.components) {
        if (component.kind !== NETWORK_KINDS.virtualInterface) continue;
        const port = ports.get(accessPortProviderId(component.providerId));
        if (port === undefined) continue;
        interfaces.push(component);
        accessPorts.push(port);
      }
      return [
        { count: 500, candidates: asComponents(interfaces), changes: [DISCONNECTED] },
        { count: 500, candidates: asComponents(accessPorts), changes: [LINK_DOWN, ADMIN_DOWN] },
      ];
    },
  },
};

/** The Extension modules that the profile enables, in the order `createBackend` takes them. */
export function scaleHallModules(
  profile: ScaleHallProfile = "fixture",
): readonly ExtensionModule[] {
  return PROFILES[profile].modules;
}

/** The counts that a benchmark checks in the served state of the profile before it measures. */
export function scaleExpectation(profile: ScaleHallProfile = "fixture"): ScaleExpectation {
  return PROFILES[profile].expected;
}

/** The profile's own counts of the scale, as one line of the benchmarks' reports. */
export function scaleCountsLine(scale: HallScale, profile: ScaleHallProfile = "fixture"): string {
  return PROFILES[profile].countsLine(scale);
}

/** The counts of the Data_Hall in the WorldState. */
export function scaleOf(state: WorldState, id: DataHallId): HallScale {
  const contents = hallContentsOf(state, id);
  if (contents === undefined) {
    throw new Error(`expected the Data_Hall ${id}`);
  }
  let hosts = 0;
  let vms = 0;
  let genericResources = 0;
  let storageResources = 0;
  let switches = 0;
  let virtualSwitches = 0;
  let networks = 0;
  let memberships = 0;
  for (const entity of contents.entities.values()) {
    if (entity.kind === COMPUTE_KINDS.host) {
      hosts += 1;
    } else if (entity.kind === COMPUTE_KINDS.vm) {
      vms += 1;
    } else if (entity.kind === GENERIC_KINDS.resource) {
      genericResources += 1;
    } else if (entity.kind === GENERIC_KINDS.storageResource) {
      storageResources += 1;
    } else if (entity.kind === NETWORK_KINDS.switch) {
      switches += 1;
      if (entity.fields[NETWORK_FIELDS.represents] !== undefined) {
        virtualSwitches += 1;
      }
    } else if (entity.kind === NETWORK_KINDS.network) {
      networks += 1;
    }
    memberships += entity.groupEntities?.length ?? 0;
  }
  let networkPorts = 0;
  let virtualInterfaces = 0;
  for (const component of contents.components.values()) {
    if (component.kind === NETWORK_KINDS.networkPort) {
      networkPorts += 1;
    } else if (component.kind === NETWORK_KINDS.virtualInterface) {
      virtualInterfaces += 1;
    }
    memberships += component.groupEntities?.length ?? 0;
  }
  let networkCables = 0;
  let virtualLinks = 0;
  for (const link of contents.links.values()) {
    if (link.kind === NETWORK_KINDS.networkCable) {
      networkCables += 1;
    } else if (link.kind === NETWORK_KINDS.virtualLink) {
      virtualLinks += 1;
    }
    memberships += link.groupEntities?.length ?? 0;
  }
  let genericRacks = 0;
  let storageRacks = 0;
  let networkRacks = 0;
  let hostRacks = 0;
  let vmRacks = 0;
  let vmRackSlots = 0;
  for (const rack of contents.racks.values()) {
    if (rack.rackKind === COMPUTE_KINDS.hostRack) {
      hostRacks += 1;
    } else if (rack.rackKind === COMPUTE_KINDS.vmRack) {
      vmRacks += 1;
      vmRackSlots = vmRacks === 1 || vmRackSlots === rack.slotCount ? rack.slotCount : -1;
    } else if (rack.rackKind === GENERIC_KINDS.rack) {
      genericRacks += 1;
    } else if (rack.rackKind === GENERIC_KINDS.storageRack) {
      storageRacks += 1;
    } else if (rack.rackKind === NETWORK_KINDS.networkRack) {
      networkRacks += 1;
    }
  }
  return {
    hosts,
    vms,
    extensionEquipment: contents.placements.size - hosts - vms,
    entitiesWithoutEquipment: contents.entities.size - contents.placements.size,
    components: contents.components.size,
    links: contents.links.size,
    memberships,
    genericResources,
    genericRacks,
    storageResources,
    storageRacks,
    switches,
    virtualSwitches,
    networkRacks,
    hostRacks,
    vmRacks,
    vmRackSlots,
    networkPorts,
    virtualInterfaces,
    networkCables,
    virtualLinks,
    networks,
    racks: contents.racks.size,
    rows: contents.rows.size,
  };
}

/** The Racks of one Rack_Kind in the Data_Hall, with their distinct Rack_Slot counts ascending. */
export interface RackKindCount {
  readonly rackKind: string;
  readonly racks: number;
  readonly slotCounts: readonly number[];
}

/**
 * The Racks of each Rack_Kind of the Data_Hall in the WorldState, by Rack_Kind name in code-unit
 * order, which the benchmarks report with the frame rates (hall-polish Requirement 40, criterion 5).
 */
export function rackCountsOf(state: WorldState, id: DataHallId): RackKindCount[] {
  const contents = hallContentsOf(state, id);
  if (contents === undefined) {
    throw new Error(`expected the Data_Hall ${id}`);
  }
  const byKind = new Map<string, { racks: number; slotCounts: Set<number> }>();
  for (const rack of contents.racks.values()) {
    const entry = byKind.get(rack.rackKind) ?? { racks: 0, slotCounts: new Set<number>() };
    entry.racks += 1;
    entry.slotCounts.add(rack.slotCount);
    byKind.set(rack.rackKind, entry);
  }
  return [...byKind.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([rackKind, { racks, slotCounts }]) => ({
      rackKind,
      racks,
      slotCounts: [...slotCounts].sort((a, b) => a - b),
    }));
}

/** The Rack counts of each Rack_Kind as one line of a report. */
export function rackCountsLine(counts: readonly RackKindCount[]): string {
  return counts
    .map(
      ({ rackKind, racks, slotCounts }) =>
        `${formatCount(racks)} ${rackKind} (${slotCounts.join(" or ")} Rack_Slots)`,
    )
    .join(", ");
}

/** Where the scale differs from the expectation, one line each; empty where it meets it. */
export function scaleMismatches(scale: HallScale, expected: ScaleExpectation): string[] {
  const mismatches: string[] = [];
  for (const [name, value] of Object.entries(expected.exact)) {
    const actual = scale[name as keyof HallScale];
    if (actual !== value) {
      mismatches.push(`${name}: expected ${value}, found ${actual}`);
    }
  }
  for (const [name, value] of Object.entries(expected.atLeast)) {
    const actual = scale[name as keyof HallScale];
    if (value !== undefined && actual < value) {
      mismatches.push(`${name}: expected at least ${value}, found ${actual}`);
    }
  }
  return mismatches;
}

// ---------------------------------------------------------------------------------------------
// The Backend_Configuration
// ---------------------------------------------------------------------------------------------

/**
 * The Backend_Configuration of the scale hall for the profile (`fixture` by default); with
 * `clientAssetsDir`, it serves that client, and `publicUrl` is the origin that the access gate
 * expects of state-changing requests and socket upgrades (access-and-audit design choice 4).
 */
export function scaleHallConfig(
  options: {
    readonly clientAssetsDir?: string;
    readonly publicUrl?: string;
    readonly profile?: ScaleHallProfile;
  } = {},
) {
  const setup = PROFILES[options.profile ?? "fixture"];
  return {
    // The sections that every startup needs since access-and-audit; plain HTTP, the fake
    // Identity_Provider, and the in-memory audit output come from `createSignedInBackend`. The
    // longest Session limits keep the benchmark's Sessions open through a long run, since nothing
    // in a benchmark sends activity reports.
    access: {
      ...TEST_ACCESS_CONFIG,
      sessionIdleTimeoutMinutes: CORE_SETTING_RANGES.sessionIdleTimeout.max,
      sessionMaxLifetimeHours: CORE_SETTING_RANGES.sessionMaxLifetime.max,
    },
    audit: TEST_AUDIT_CONFIG,
    refreshIntervalSeconds: REFRESH_INTERVAL_SECONDS,
    server: {
      ...(options.publicUrl !== undefined ? { publicUrl: options.publicUrl } : {}),
      ...(options.clientAssetsDir !== undefined
        ? { clientAssetsDir: options.clientAssetsDir }
        : {}),
    },
    extensions: setup.extensions,
    cloudConnections: [
      {
        id: CONNECTION,
        name: "Scale target",
        adapterType: "simulated",
        simulated: {
          seed: 170_301,
          regionCount: 1,
          availabilityZonesPerRegion: setup.zones,
          hostsPerAvailabilityZone: SCALE_TARGET.hosts / setup.zones,
          vmsPerAvailabilityZone: SCALE_TARGET.vms / setup.zones,
          migrationRate: 0,
          faultRate: 0,
          extensionCounts: setup.extensionCounts,
          ...(setup.activityIntervalSeconds === undefined
            ? {}
            : { activityIntervalSeconds: setup.activityIntervalSeconds }),
        },
      },
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// The probe around the Simulated_Adapter
// ---------------------------------------------------------------------------------------------

/** What the probe sees of the Simulated_Adapter, and how a benchmark sends Change_Events. */
export class AdapterProbe {
  /** The last successful full read, from which the benchmarks build their Change_Events. */
  raw: RawInventory | undefined;
  /** When the backend received that read (`performance.now()`). */
  rawAt: number | undefined;
  /**
   * The Simulated_Adapter's read of the Activity_Values (hall-polish Req 26.5), where its
   * Capability_Set includes an activity feature. The probe keeps it from the Inventory_Service, so
   * no activity timer reads on its own and nothing changes but what a benchmark sends; a benchmark
   * calls it to make one read at a time of its choosing.
   */
  readActivity: (() => Promise<AdapterResult<ActivityRead>>) | undefined;
  readonly #sinks = new Set<ChangeEventSink>();

  subscribe(sink: ChangeEventSink): () => void {
    this.#sinks.add(sink);
    return () => {
      this.#sinks.delete(sink);
    };
  }

  /** Hands each Change_Event, in order, to every subscriber, as the provider's delivery would. */
  deliver(events: readonly ChangeEvent[]): void {
    const sinks = [...this.#sinks];
    for (const event of events) {
      for (const sink of sinks) {
        sink(event);
      }
    }
  }

  get subscribers(): number {
    return this.#sinks.size;
  }
}

/**
 * The Simulated_Adapter's constructor, with the probe around the adapter: the full reads pass
 * through and are recorded, and the Change_Event subscription also receives what the probe
 * delivers. Everything else is the Simulated_Adapter's own.
 */
export function probingConstructor(probe: AdapterProbe): AdapterConstructor {
  return (connection, context) => {
    const inner = simulatedAdapterConstructor(connection, context);
    const subscribe = inner.subscribeChangeEvents;
    const readActivity = inner.readActivity;
    probe.readActivity = readActivity === undefined ? undefined : () => readActivity.call(inner);
    const adapter: CloudAdapter = {
      capabilitySet: inner.capabilitySet,
      cloudSignIn: inner.cloudSignIn,
      authenticate: () => inner.authenticate(),
      retrieveInventory: async () => {
        const result = await inner.retrieveInventory();
        if (result.outcome === "ok") {
          probe.raw = result.value;
          probe.rawAt = performance.now();
        }
        return result;
      },
      readOne: (key) => inner.readOne(key),
      ...(subscribe === undefined
        ? {}
        : {
            subscribeChangeEvents: (sink: ChangeEventSink) => {
              const own = subscribe(sink);
              const probed = probe.subscribe(sink);
              return () => {
                probed();
                own();
              };
            },
          }),
    };
    return adapter;
  };
}

// ---------------------------------------------------------------------------------------------
// The Change_Events
// ---------------------------------------------------------------------------------------------

/** `count` items spread evenly over the list, offset by the round, so rounds take other items. */
function spread<T>(items: readonly T[], count: number, round: number): T[] {
  const stride = Math.floor(items.length / count);
  if (stride <= round) {
    throw new RangeError(
      `${items.length} candidates are too few for ${count} items in round ${round}`,
    );
  }
  return Array.from({ length: count }, (_, index) => {
    const item = items[index * stride + round];
    if (item === undefined) {
      throw new RangeError(`no candidate at ${index * stride + round}`);
    }
    return item;
  });
}

/** The Health_Signals with one signal set to the value. */
function withSignal(
  signals: readonly RawHealthSignal[],
  name: string,
  value: FieldValue,
): RawHealthSignal[] {
  return [...signals.filter((signal) => signal.name !== name), { name, value }];
}

/**
 * The Change_Events built from one full read, in increasing provider order from that read's order,
 * so that the State_Sync applies each of them.
 */
export class ScaleChanges {
  /** The reported VMs, from which `singleVmFault` takes the last. */
  readonly vms: readonly RawEntity[];
  /** The profile's change mix of a round, from the full read. */
  readonly groups: readonly ChangeGroup[];
  readonly #raw: RawInventory;
  #order: number;

  constructor(raw: RawInventory, profile: ScaleHallProfile = "fixture") {
    this.#raw = raw;
    this.vms = vmsOf(raw);
    this.groups = PROFILES[profile].groups(raw);
    const total = this.groups.reduce((sum, { count }) => sum + count, 0);
    if (total !== CHANGED_ITEMS) {
      throw new Error(`the ${profile} change mix holds ${total} items, not ${CHANGED_ITEMS}`);
    }
    this.#order = raw.order.value;
  }

  nextOrder(): ProviderOrder {
    this.#order += 1;
    return { ...this.#raw.order, value: this.#order };
  }

  /** One Change_Event that turns the last VM to fault. */
  singleVmFault(): ChangeEvent {
    const lastVm = this.vms[this.vms.length - 1];
    if (lastVm === undefined) {
      throw new Error("expected VMs among the candidates");
    }
    return {
      key: keyOfRawItem(CONNECTION, { ...lastVm, category: "entity" }),
      order: this.nextOrder(),
      change: "values",
      item: {
        ...lastVm,
        healthSignals: withSignal(lastVm.healthSignals, STATUS_SIGNAL, "fault"),
        category: "entity",
      },
    };
  }

  /** The CHANGED_ITEMS Change_Events of one round, each giving new values of one distinct item. */
  round(round: number): ChangeEvent[] {
    const items: RawItem[] = this.groups.flatMap(({ count, candidates, changes }) =>
      spread(candidates, count, round).map((item): RawItem => {
        let healthSignals = item.healthSignals;
        const fields = { ...item.fields };
        for (const { signal, value, field } of changes) {
          healthSignals = withSignal(healthSignals, signal, value);
          if (field !== undefined) fields[field] = value;
        }
        return { ...item, healthSignals, fields };
      }),
    );
    return items.map((item) => ({
      key: keyOfRawItem(CONNECTION, item),
      order: this.nextOrder(),
      change: "values",
      item,
    }));
  }
}

// ---------------------------------------------------------------------------------------------
// Waiting
// ---------------------------------------------------------------------------------------------

/** Waits until the condition holds, polling; throws after `limitMs`. */
export async function waitFor(
  condition: () => boolean,
  limitMs: number,
  what: string,
): Promise<void> {
  const deadline = performance.now() + limitMs;
  while (!condition()) {
    if (performance.now() > deadline) {
      throw new Error(`timed out after ${limitMs} ms waiting for ${what}`);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, POLL_MS));
  }
}

/**
 * A free TCP port of the loopback address, found by listening on port 0 and closing again. Another
 * process could take the port in between; the backend's start then fails with a ListenError.
 */
async function freePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, HOST, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error === undefined ? resolve() : reject(error))),
  );
  return port;
}

/** Waits until the first full refresh of the scale Cloud_Connection is applied. */
export function waitForFirstRefresh(backend: Backend): Promise<void> {
  return waitFor(
    () => backend.sync.state(CONNECTION)?.connectionStatus.lastSuccessfulRefresh != null,
    WAIT_LIMIT_MS,
    "the first full refresh",
  );
}

// ---------------------------------------------------------------------------------------------
// The scale hall
// ---------------------------------------------------------------------------------------------

/** The created backend of the scale hall, not yet started. */
export interface ScaleHall {
  /** The profile that the scale hall was created with. */
  readonly profile: ScaleHallProfile;
  readonly backend: Backend;
  readonly probe: AdapterProbe;
  /**
   * Signs a new User of `role` in through the sign-in routes and the fake Identity_Provider
   * (`test/support/signed-in-backend.ts`); the backend must have started. Every hall data request
   * and State_Sync socket of a benchmark sends the returned `cookie`, and every socket the
   * returned `origin`.
   */
  signIn(role: Role): Promise<SignedInUser>;
  /** Every problem that a backend component reported. */
  readonly problems: BackendProblem[];
  /** The temporary directory of the SQLite file. */
  readonly directory: string;
  /** Stops the backend and removes the temporary directory; idempotent. */
  dispose(): Promise<void>;
}

export interface ScaleHallOptions {
  /** Serve the built Rackwalk_Client at `/` from CLIENT_ASSETS_DIR. */
  readonly serveClient?: boolean;
  /** What the scale hall enables and generates; `fixture` by default. */
  readonly profile?: ScaleHallProfile;
}

/**
 * Creates the backend of the scale hall without starting it (the Simulated_Adapter generates the
 * world here), so that a benchmark can instrument it before `backend.start()`.
 */
export async function createScaleHall(options: ScaleHallOptions = {}): Promise<ScaleHall> {
  const directory = mkdtempSync(join(tmpdir(), "rackwalk-bench-"));
  const probe = new AdapterProbe();
  const problems: BackendProblem[] = [];
  try {
    // The port is chosen before the backend is created, so that `server.publicUrl` names the
    // origin that a browser sends in its `Origin` header (access-and-audit design choice 4).
    const port = await freePort();
    const profile = options.profile ?? "fixture";
    const signedIn = await createSignedInBackend(
      scaleHallConfig({
        publicUrl: `http://${HOST}:${port}`,
        profile,
        ...(options.serveClient === true ? { clientAssetsDir: CLIENT_ASSETS_DIR } : {}),
      }),
      PROFILES[profile].modules,
      { now: () => Date.now() },
      {
        baseDirectory: directory,
        sqlitePath: join(directory, "rackwalk.sqlite"),
        listen: { host: HOST, port },
        ticker: new FakeTicker(),
        env: {},
        adapterConstructors: { simulated: probingConstructor(probe) },
        onProblem: (problem) => problems.push(problem),
      },
    );
    const { backend } = signedIn;
    let disposed: Promise<void> | undefined;
    return {
      profile,
      backend,
      probe,
      signIn: (role) => signedIn.signIn(role),
      problems,
      directory,
      dispose: () => {
        disposed ??= backend.stop().finally(() => {
          rmSync(directory, { recursive: true, force: true });
        });
        return disposed;
      },
    };
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

/** The started scale hall with its first full refresh applied. */
export interface StartedScaleHall extends ScaleHall {
  readonly address: BackendAddress;
  /** An Administrator signed in after the start, whose Session cookie a browser context carries. */
  readonly user: SignedInUser;
  /** The one Data_Hall of the scale hall. */
  readonly hallId: DataHallId;
  /** The counts of the Data_Hall after the first full refresh, checked against the profile's. */
  readonly scale: HallScale;
  /** The Racks of each Rack_Kind of the Data_Hall after the first full refresh (`rackCountsOf`). */
  readonly rackCounts: readonly RackKindCount[];
  /** The Change_Events built from the first full read. */
  readonly changes: ScaleChanges;
  /**
   * Delivers the CHANGED_ITEMS Change_Events of one round through the probe at once, as the
   * Requirement 7 benchmark does, and gives them with the time just before the first was handed to
   * the State_Sync (`performance.now()`). Each round changes other Hall_Items.
   */
  deliverChangedItems(round: number): {
    readonly events: readonly ChangeEvent[];
    readonly deliveredAt: number;
  };
}

/**
 * Creates and starts the scale hall, serving the built client unless `serveClient` is false, and
 * waits for the first full refresh. Throws, with nothing left running, where the client is not
 * built, the backend does not start, the scale hall does not hold exactly one Data_Hall, or the
 * Data_Hall does not hold the profile's counts (`scaleExpectation`).
 */
export async function startScaleHall(
  options: ScaleHallOptions & { readonly onProgress?: (step: string) => void } = {},
): Promise<StartedScaleHall> {
  const serveClient = options.serveClient ?? true;
  if (serveClient && !existsSync(join(CLIENT_ASSETS_DIR, "index.html"))) {
    throw new Error(
      `the built client is missing at ${CLIENT_ASSETS_DIR}; run \`npm run build --workspace=@rackwalk/client\` first`,
    );
  }
  const progress = options.onProgress ?? (() => {});
  progress("creating the backend (the Simulated_Adapter generates the world)");
  const profile = options.profile ?? "fixture";
  const hall = await createScaleHall({ serveClient, profile });
  try {
    progress("starting the backend; waiting for the first full refresh");
    const address = await hall.backend.start();
    await waitForFirstRefresh(hall.backend);
    const raw = hall.probe.raw;
    if (raw === undefined) {
      throw new Error("expected the probe to record the full read");
    }
    const dataHalls = hall.backend.hallData.dataHallList().dataHalls;
    const hallId = dataHalls[0]?.id;
    if (dataHalls.length !== 1 || hallId === undefined) {
      throw new Error(`expected one Data_Hall, found ${dataHalls.length}`);
    }
    const state = hall.backend.sync.state(CONNECTION);
    if (state === undefined) {
      throw new Error("expected the WorldState of the scale Cloud_Connection");
    }
    const scale = scaleOf(state, hallId);
    const mismatches = scaleMismatches(scale, scaleExpectation(profile));
    if (mismatches.length > 0) {
      throw new Error(
        `the ${profile} scale hall does not hold the profile's counts: ${mismatches.join("; ")}`,
      );
    }
    const rackCounts = rackCountsOf(state, hallId);
    const changes = new ScaleChanges(raw, profile);
    const user = await hall.signIn("Administrator");
    progress(
      `the ${profile} scale hall ${hallId} (${scale.racks} Racks: ${rackCountsLine(rackCounts)}; ${scaleCountsLine(scale, profile)}) is served at ${address.url}`,
    );
    return {
      ...hall,
      address,
      user,
      hallId,
      scale,
      rackCounts,
      changes,
      deliverChangedItems: (round) => {
        const events = changes.round(round);
        const deliveredAt = performance.now();
        hall.probe.deliver(events);
        return { events, deliveredAt };
      },
    };
  } catch (error) {
    await hall.dispose();
    throw error;
  }
}
