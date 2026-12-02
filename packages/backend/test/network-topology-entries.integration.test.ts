// Integration test of the Network_Extension's Topology_Definition entries (network-topology tasks.md,
// task 7.14; Req 9.1 to 9.6, 10.11). The whole backend runs in-process through `createBackend`
// behind the access gate (`test/support/signed-in-backend.ts`) with the Compute_Extension and the
// Network_Extension, one small seeded simulated Cloud_Connection without faults or migrations, and
// a SQLite file in a fresh temporary directory. The adapters run on a fake clock that never moves,
// so the only refreshes after startup are the ones that an apply starts. An Administrator uploads
// and applies each Topology_Definition through the admin routes, as the administration UI does.
//
// - Accepted (Req 9.1, 9.2, 9.4, 9.5, 10.11): a file with a Switch (model and management address),
//   its two Network_Ports (MAC address and speed), a Network_Cable from one of them to a Network_Port
//   of a reported Host, and a membership of that port in a reported Network is valid, and applying
//   it adds the Switch in a Network_Rack, its ports on its rear, the cable, and the membership.
// - Rejected at upload (Req 9.3, 9.6, 10.11): the same file with a Network_Port entry that gives
//   `linkState` or `administrativeState`, with an entry of the entity kind Network or the
//   Component_Kind Virtual_Interface, or with a MAC address or management address outside its text
//   form, is invalid, with an error at the entry's field whose reason names the rule.
// - Skipped and recorded (hall-model Req 9.16): a Network_Cable entry that names a reported
//   Virtual_Interface passes the upload, because the Virtual_Interface exists, and the
//   Inventory_Service skips it and records it for Administrators.
// - Superseded (administration Req 5.13): a Switch entry with the identifier of a Switch that the
//   Simulated_Adapter reports changes nothing, and the records show the superseded entry.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AdminRecordsResponse,
  type AdminUploadError,
  type AdminUploadResult,
  COMPUTE_KINDS,
  type ConnectionId,
  type DataHallId,
  type DataHallListResponse,
  HALL_DATA_ROUTES,
  isDerivedProviderId,
  type LayoutAndState,
  layoutAndStatePath,
  type ProviderId,
  type RecordedProblem,
  type TopologyDefinitionFile,
} from "@rackwalk/contract";
import { NETWORK_FIELDS, NETWORK_KINDS, networkExtension } from "@rackwalk/extension-network";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_ROUTES } from "../src/administration/routes.js";
import type { Backend, BackendProblem } from "../src/backend.js";
import { componentKey, entityKey, linkKey } from "../src/core/keys.js";
import { computeExtension } from "../src/extensions/compute.js";
import { TEST_ACCESS_CONFIG, TEST_AUDIT_CONFIG } from "./support/access-config.js";
import { fakeAdapterRuntime } from "./support/fake-runtime.js";
import { createSignedInBackend, type SignedInUser } from "./support/signed-in-backend.js";

/** The fake clock's time at startup: 2026-12-01T09:00:00Z. */
const START = Date.UTC(2026, 11, 1, 9, 0, 0);
const LAB = "lab" as ConnectionId;
const MODULES = [computeExtension, networkExtension];

const CONFIG = {
  access: TEST_ACCESS_CONFIG,
  audit: TEST_AUDIT_CONFIG,
  // The longest Refresh_Interval; the fake clock never moves, so no refresh timer fires anyway.
  refreshIntervalSeconds: 300,
  storage: { sqlitePath: "var/rackwalk.sqlite" },
  cloudConnections: [
    {
      id: LAB,
      name: "Lab",
      adapterType: "simulated",
      // The network counts take their declared defaults: 2 leaf Switches per zone, 2 spine
      // Switches, 2 Network_Ports per Host, 1 Virtual_Interface per VM, and 4 Networks per zone.
      simulated: {
        seed: 7_014,
        regionCount: 1,
        availabilityZonesPerRegion: 1,
        hostsPerAvailabilityZone: 2,
        vmsPerAvailabilityZone: 3,
      },
    },
  ],
};

/** The items that the accepted Topology_Definition adds. */
const SWITCH = "topology-switch-1" as ProviderId;
const PORT_1 = "topology-switch-1-port-1" as ProviderId;
const PORT_2 = "topology-switch-1-port-2" as ProviderId;
const CABLE = "topology-cable-1" as ProviderId;
const MAC_1 = "02:00:5e:00:53:01";
const MAC_2 = "02:00:5e:00:53:02";
const MANAGEMENT_ADDRESS = "2001:db8::10";

const TEST_TIMEOUT_MS = 60_000;

// ---------------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------------

let directory: string;
let backend: Backend;
let url: string;
let admin: SignedInUser;
const problems: BackendProblem[] = [];

/** Lets every settled refresh attempt be handled while the fake clock stands still. */
async function flush(): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await new Promise<void>((done) => setImmediate(done));
  }
}

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "rackwalk-network-topology-entries-"));
  const { time, ticker } = fakeAdapterRuntime(START);
  const signedIn = await createSignedInBackend(CONFIG, MODULES, time, {
    baseDirectory: directory,
    timers: time,
    ticker,
    env: {},
    listen: { host: "127.0.0.1", port: 0 },
    onProblem: (problem) => problems.push(problem),
  });
  backend = signedIn.backend;
  ({ url } = await signedIn.start());
  await flush();
  admin = await signedIn.signIn("Administrator");
}, TEST_TIMEOUT_MS);

afterAll(async () => {
  await backend?.stop();
  rmSync(directory, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------
// Requests of the Administrator
// ---------------------------------------------------------------------------------------------

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(`${url}${path}`, { headers: { cookie: admin.cookie } });
  expect(response.status, path).toBe(200);
  return (await response.json()) as T;
}

/** The one Data_Hall of Lab. */
async function labHall(): Promise<{ id: DataHallId; regionName: string }> {
  const list = await getJson<DataHallListResponse>(HALL_DATA_ROUTES.dataHallList);
  const halls = list.dataHalls.filter(({ connectionId }) => connectionId === LAB);
  expect(halls).toHaveLength(1);
  const [hall] = halls;
  if (hall === undefined) throw new Error("expected the Data_Hall of Lab");
  return { id: hall.id, regionName: hall.regionName };
}

function layoutAndState(hall: DataHallId): Promise<LayoutAndState> {
  return getJson<LayoutAndState>(layoutAndStatePath(hall));
}

async function upload(file: unknown): Promise<AdminUploadResult> {
  const response = await fetch(`${url}${ADMIN_ROUTES.topologyUpload}`, {
    method: "POST",
    headers: { ...admin.headers, "content-type": "application/json" },
    body: JSON.stringify(file),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as AdminUploadResult;
}

/** Uploads a Topology_Definition, applies it, and waits for the refresh that the apply starts. */
async function uploadAndApply(file: TopologyDefinitionFile): Promise<void> {
  const result = await upload(file);
  if (!result.valid) {
    throw new Error(`the topology upload was invalid: ${JSON.stringify(result.errors)}`);
  }
  const apply = await fetch(
    `${url}${ADMIN_ROUTES.topologyApply.replace(":token", encodeURIComponent(result.token))}`,
    { method: "POST", headers: admin.headers },
  );
  expect(apply.status, await apply.text()).toBe(204);
  await backend.administration.idle();
}

/** The problems that the Inventory_Service recorded for Lab. */
async function inventoryRecords(): Promise<RecordedProblem[]> {
  const records = await getJson<AdminRecordsResponse>(ADMIN_ROUTES.records);
  const lab = records.byConnection.find(({ connectionId }) => connectionId === LAB);
  return (lab?.records ?? []).flatMap((record) =>
    record.source === "inventory" ? [record.problem] : [],
  );
}

function defined<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`expected ${what}`);
  return value;
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("Feature: network-topology, the Topology_Definition entries through administration", () => {
  let hall: { id: DataHallId; regionName: string };
  /** The reported Data_Hall before any Topology_Definition. */
  let reported: LayoutAndState;
  let host: LayoutAndState["entities"][number];
  let hostPort: LayoutAndState["components"][number];
  let network: LayoutAndState["entities"][number];
  let reportedSwitch: LayoutAndState["entities"][number];
  let virtualInterface: LayoutAndState["components"][number];
  /** A Switch that the Network_Extension derives from a Network, and one of its access ports. */
  let virtualSwitch: LayoutAndState["entities"][number];
  let accessPort: LayoutAndState["components"][number];

  beforeAll(async () => {
    hall = await labHall();
    reported = await layoutAndState(hall.id);
    host = defined(
      reported.entities.find(({ kind }) => kind === COMPUTE_KINDS.host),
      "a reported Host",
    );
    hostPort = defined(
      reported.components.find(
        ({ kind, entityKey: owner }) => kind === NETWORK_KINDS.networkPort && owner === host.key,
      ),
      "a reported Network_Port of the Host",
    );
    network = defined(
      reported.entities.find(({ kind }) => kind === NETWORK_KINDS.network),
      "a reported Network",
    );
    reportedSwitch = defined(
      // A leaf or spine Switch: a derived Virtual_Switch carries `represents` and cannot be named
      // by a Topology_Definition entry (network-topology Req 11.27, design choice 16).
      reported.entities.find(
        ({ kind, fields }) =>
          kind === NETWORK_KINDS.switch && fields[NETWORK_FIELDS.represents] === undefined,
      ),
      "a reported Switch",
    );
    virtualInterface = defined(
      reported.components.find(({ kind }) => kind === NETWORK_KINDS.virtualInterface),
      "a reported Virtual_Interface",
    );
    virtualSwitch = defined(
      reported.entities.find(
        ({ kind, fields, providerId }) =>
          kind === NETWORK_KINDS.switch &&
          fields[NETWORK_FIELDS.represents] !== undefined &&
          isDerivedProviderId(providerId),
      ),
      "a reported Virtual_Switch",
    );
    accessPort = defined(
      reported.components.find(
        ({ kind, entityKey: owner, providerId }) =>
          kind === NETWORK_KINDS.networkPort &&
          owner === virtualSwitch.key &&
          isDerivedProviderId(providerId),
      ),
      "an access port of the Virtual_Switch",
    );
  }, TEST_TIMEOUT_MS);

  /** The accepted Topology_Definition: a Switch, its ports, a cable to a Host's port, a membership. */
  function acceptedFile(): TopologyDefinitionFile {
    return {
      connectionId: LAB,
      regionName: hall.regionName,
      entities: [
        {
          kind: NETWORK_KINDS.switch,
          id: SWITCH,
          name: "Topology leaf",
          region: hall.regionName,
          availabilityZone: defined(host.availabilityZone, "the Host's Availability_Zone"),
          fields: {
            [NETWORK_FIELDS.model]: "leaf-48x25g",
            [NETWORK_FIELDS.managementAddress]: MANAGEMENT_ADDRESS,
          },
        },
      ],
      components: [
        {
          kind: NETWORK_KINDS.networkPort,
          id: PORT_1,
          name: "eth1",
          entityId: SWITCH,
          fields: { [NETWORK_FIELDS.mac]: MAC_1, [NETWORK_FIELDS.speedMbps]: 25_000 },
        },
        {
          kind: NETWORK_KINDS.networkPort,
          id: PORT_2,
          name: "eth2",
          entityId: SWITCH,
          fields: { [NETWORK_FIELDS.mac]: MAC_2 },
        },
      ],
      links: [
        {
          kind: NETWORK_KINDS.networkCable,
          id: CABLE,
          componentIds: [PORT_1, hostPort.providerId],
          fields: { [NETWORK_FIELDS.speedMbps]: 25_000 },
        },
      ],
      memberships: [
        {
          associationKind: NETWORK_KINDS.networkMembership,
          memberId: PORT_1,
          groupEntityId: network.providerId,
        },
      ],
    };
  }

  it(
    "Req 9.1, 9.2, 9.4, 9.5, 10.11: accepts a Switch, its Network_Ports, a Network_Cable to a Host's port, and a membership in a reported Network, and adds them",
    async () => {
      await uploadAndApply(acceptedFile());
      const state = await layoutAndState(hall.id);
      const switchKey = entityKey(LAB, SWITCH);

      expect(state.entities.find(({ key }) => key === switchKey)).toMatchObject({
        kind: NETWORK_KINDS.switch,
        name: "Topology leaf",
        availabilityZone: host.availabilityZone,
        fields: {
          [NETWORK_FIELDS.model]: "leaf-48x25g",
          [NETWORK_FIELDS.managementAddress]: MANAGEMENT_ADDRESS,
        },
      });
      // The Switch_Equipment stands in a Network_Rack of a Row of its Availability_Zone.
      const holding = state.dataHall.rows.flatMap((row) =>
        row.racks
          .filter((rack) => rack.placements.some(({ entityKey: at }) => at === switchKey))
          .map((rack) => ({ zone: row.availabilityZone, rackKind: rack.rackKind })),
      );
      expect(holding).toEqual([
        { zone: host.availabilityZone, rackKind: NETWORK_KINDS.networkRack },
      ]);

      const port1 = state.components.find(({ key }) => key === componentKey(LAB, PORT_1));
      expect(port1).toMatchObject({
        kind: NETWORK_KINDS.networkPort,
        entityKey: switchKey,
        panelFace: "rear",
        fields: { [NETWORK_FIELDS.mac]: MAC_1, [NETWORK_FIELDS.speedMbps]: 25_000 },
      });
      expect(port1?.groupEntities).toEqual([network.key]);
      expect(state.components.find(({ key }) => key === componentKey(LAB, PORT_2))).toMatchObject({
        kind: NETWORK_KINDS.networkPort,
        entityKey: switchKey,
        fields: { [NETWORK_FIELDS.mac]: MAC_2 },
      });
      expect(state.links.find(({ key }) => key === linkKey(LAB, CABLE))).toMatchObject({
        kind: NETWORK_KINDS.networkCable,
        endpoints: [componentKey(LAB, PORT_1), hostPort.key],
        fields: { [NETWORK_FIELDS.speedMbps]: 25_000 },
      });
      // Nothing was skipped or superseded.
      const skippedOrSuperseded = (await inventoryRecords()).filter(({ kind }) =>
        [
          "component-skipped",
          "link-skipped",
          "membership-skipped",
          "topology-entry-superseded",
        ].includes(kind),
      );
      expect(skippedOrSuperseded).toEqual([]);
      expect(problems).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  type Variant = (file: TopologyDefinitionFile) => void;

  /** Puts `fields` on the first Network_Port entry of the file. */
  const portFields =
    (fields: Record<string, string | number>): Variant =>
    (file) => {
      const port = defined(file.components[0], "a Network_Port entry");
      port.fields = { ...port.fields, ...fields };
    };

  /** Puts `fields` on the Switch entry of the file. */
  const switchFields =
    (fields: Record<string, string>): Variant =>
    (file) => {
      const entry = defined(file.entities[0], "a Switch entry");
      entry.fields = { ...entry.fields, ...fields };
    };

  const rejected: [string, Variant, AdminUploadError["path"], string][] = [
    [
      "Req 9.3: a Network_Port entry that gives linkState",
      portFields({ [NETWORK_FIELDS.linkState]: "Up" }),
      ["components", 0, "fields"],
      `"${NETWORK_FIELDS.linkState}"`,
    ],
    [
      "Req 9.3: a Network_Port entry that gives administrativeState",
      portFields({ [NETWORK_FIELDS.administrativeState]: "Up" }),
      ["components", 0, "fields"],
      `"${NETWORK_FIELDS.administrativeState}"`,
    ],
    [
      "Req 9.6: an entry of the entity kind Network",
      (file) => {
        file.entities.push({
          kind: NETWORK_KINDS.network,
          id: "topology-network-1" as ProviderId,
          name: "Topology network",
          region: file.regionName,
          fields: { [NETWORK_FIELDS.vlanId]: 120 },
        });
      },
      ["entities", 1, "kind"],
      "no enabled Extension_Declaration lists as a Topology_Definition entry",
    ],
    [
      "Req 9.6: an entry of the Component_Kind Virtual_Interface",
      (file) => {
        file.components.push({
          kind: NETWORK_KINDS.virtualInterface,
          id: "topology-vif-1" as ProviderId,
          name: "eth9",
          entityId: defined(
            reported.entities.find(({ kind }) => kind === COMPUTE_KINDS.vm),
            "a reported VM",
          ).providerId,
          fields: { [NETWORK_FIELDS.mac]: "02:00:5e:00:53:09" },
        });
      },
      ["components", 2, "kind"],
      "no enabled Extension_Declaration lists as a Topology_Definition entry",
    ],
    [
      "Req 10.11: a MAC address with uppercase digits",
      portFields({ [NETWORK_FIELDS.mac]: "02:00:5E:00:53:01" }),
      ["components", 0, "fields", NETWORK_FIELDS.mac],
      "mac-address",
    ],
    [
      "Req 10.11: a MAC address separated by hyphens",
      portFields({ [NETWORK_FIELDS.mac]: "02-00-5e-00-53-01" }),
      ["components", 0, "fields", NETWORK_FIELDS.mac],
      "mac-address",
    ],
    [
      "Req 10.11: an IPv4 management address with a leading zero",
      switchFields({ [NETWORK_FIELDS.managementAddress]: "192.0.2.010" }),
      ["entities", 0, "fields", NETWORK_FIELDS.managementAddress],
      "ip-address",
    ],
    [
      "Req 10.11: an IPv6 management address outside the text form of RFC 5952",
      switchFields({ [NETWORK_FIELDS.managementAddress]: "2001:DB8:0:0:0:0:0:10" }),
      ["entities", 0, "fields", NETWORK_FIELDS.managementAddress],
      "ip-address",
    ],
    [
      "Req 9.8: a Switch entry that gives represents",
      switchFields({ [NETWORK_FIELDS.represents]: "subnet" }),
      ["entities", 0, "fields"],
      `"${NETWORK_FIELDS.represents}"`,
    ],
    [
      "Req 9.9: an entry of the Link_Kind Virtual_Link",
      (file) => {
        file.links.push({
          kind: NETWORK_KINDS.virtualLink,
          id: "topology-vlink-1" as ProviderId,
          componentIds: [virtualInterface.providerId, PORT_2],
        });
      },
      ["links", 1, "kind"],
      "no enabled Extension_Declaration lists as a Topology_Definition entry",
    ],
    [
      "Req 9.9: a membership of the Association_Kind Network_Representation",
      (file) => {
        file.memberships.push({
          associationKind: NETWORK_KINDS.networkRepresentation,
          memberId: SWITCH,
          groupEntityId: network.providerId,
        });
      },
      ["memberships", 1, "associationKind"],
      "no enabled Extension_Declaration lists as a Topology_Definition entry",
    ],
    [
      "Req 9.7: a Network_Port entry on a Virtual_Switch",
      (file) => {
        file.components.push({
          kind: NETWORK_KINDS.networkPort,
          id: "topology-vswitch-port" as ProviderId,
          name: "eth9",
          entityId: virtualSwitch.providerId,
          fields: { [NETWORK_FIELDS.mac]: "02:00:5e:00:53:09" },
        });
      },
      ["components", 2, "entityId"],
      "a Cloud_Adapter derives",
    ],
    [
      "Req 9.7: a Network_Cable entry to an access port",
      (file) => {
        file.links.push({
          kind: NETWORK_KINDS.networkCable,
          id: "topology-cable-to-access-port" as ProviderId,
          componentIds: [PORT_2, accessPort.providerId],
        });
      },
      ["links", 1, "componentIds", 1],
      "a Cloud_Adapter derives",
    ],
    [
      "Req 9.7: a membership that names a Virtual_Switch",
      (file) => {
        file.memberships.push({
          associationKind: NETWORK_KINDS.networkMembership,
          memberId: virtualSwitch.providerId,
          groupEntityId: network.providerId,
        });
      },
      ["memberships", 1, "memberId"],
      "a Cloud_Adapter derives",
    ],
    [
      "Req 9.7: a Switch entry with the identifier of a Virtual_Switch, rather than superseded",
      (file) => {
        file.entities.push({
          kind: NETWORK_KINDS.switch,
          id: virtualSwitch.providerId,
          name: "Topology copy of a Virtual_Switch",
          region: file.regionName,
          availabilityZone: "none",
          fields: { [NETWORK_FIELDS.model]: "copy" },
        });
      },
      ["entities", 1, "id"],
      "a Cloud_Adapter derives",
    ],
  ];

  it.each(rejected)(
    "%s is rejected at upload",
    async (_name, variant, path, reasonPart) => {
      const file = acceptedFile();
      variant(file);
      const result = await upload(file);
      expect(result.valid).toBe(false);
      if (result.valid) return;
      expect(result.errors).toEqual([{ path, reason: expect.stringContaining(reasonPart) }]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "hall-model Req 9.16: a Network_Cable entry that names a Virtual_Interface is skipped and recorded",
    async () => {
      const file = acceptedFile();
      const vifCable = "topology-cable-to-vif" as ProviderId;
      file.links.push({
        kind: NETWORK_KINDS.networkCable,
        id: vifCable,
        componentIds: [PORT_2, virtualInterface.providerId],
      });
      await uploadAndApply(file);

      const state = await layoutAndState(hall.id);
      expect(state.links.some(({ key }) => key === linkKey(LAB, vifCable))).toBe(false);
      // The rest of the file is in effect.
      expect(state.links.some(({ key }) => key === linkKey(LAB, CABLE))).toBe(true);
      const skipped = (await inventoryRecords()).filter(({ kind }) => kind === "link-skipped");
      expect(skipped).toEqual([
        expect.objectContaining({
          kind: "link-skipped",
          linkKey: linkKey(LAB, vifCable),
          linkKind: NETWORK_KINDS.networkCable,
          endpoints: [componentKey(LAB, PORT_2), virtualInterface.key],
          reason: "component-kind-not-listed",
        }),
      ]);
      expect(problems).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "administration Req 5.13: an entry for a Switch that the provider reports is superseded",
    async () => {
      const file = acceptedFile();
      file.entities.push({
        kind: NETWORK_KINDS.switch,
        id: reportedSwitch.providerId,
        name: "Topology copy of a reported Switch",
        region: hall.regionName,
        availabilityZone: "none",
        fields: { [NETWORK_FIELDS.model]: "copy" },
      });
      await uploadAndApply(file);

      const state = await layoutAndState(hall.id);
      // The reported Switch stays as the provider reports it.
      expect(state.entities.find(({ key }) => key === reportedSwitch.key)).toEqual(reportedSwitch);
      expect(state.entities.some(({ key }) => key === entityKey(LAB, SWITCH))).toBe(true);
      const superseded = (await inventoryRecords()).filter(
        ({ kind }) => kind === "topology-entry-superseded",
      );
      expect(superseded).toEqual([
        expect.objectContaining({
          kind: "topology-entry-superseded",
          dataHall: hall.id,
          entryCategory: "entity",
          key: reportedSwitch.key,
        }),
      ]);
      expect(problems).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );
});
