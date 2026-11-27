// Unit tests of the Health_Aggregator (tasks.md, task 7.3): one Health_State for everything
// (Req 4.1), Equipment from its entity and its counted Components (Req 4.4, 4.5, 4.14), Host health
// apart from its VMs (Req 4.6), Racks, Rows, and Data_Halls from their contents (Req 4.7, 4.16),
// order independence (Req 4.8), reasons (Req 4.11), Links counting toward nothing (Req 4.15), the
// no-data opt-outs (Req 4.21, 4.22), unmatched Health_Signals (Req 4.10), and the Compute_Extension
// alone (Req 9.18). The property tests are separate (tasks 7.5 to 7.12).
import {
  COMPUTE_KINDS,
  type Component,
  type ConfiguredHealthRule,
  type ConnectionId,
  type DataHallId,
  type Entity,
  type EquipmentPlacement,
  type ExtensionModule,
  type FieldValues,
  type HealthEntry,
  type HealthRuleId,
  type HealthSignal,
  type Inventory,
  type KindName,
  type Layout,
  type Link,
  type RackId,
  type RowId,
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
import { buildExtensionRegistry, type ResolvedDeclaration } from "../extensions/registry.js";
import { type ComputeHealthInput, computeHealth, mostSevere } from "./compute-health.js";
import { stalenessThreshold } from "./rules.js";

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const conn = "conn" as ConnectionId;
const REGION = "region-1";
const ZONE = "az-1";
const REFRESH_MS = 30_000;
const NOW = 1_800_000_000_000;
/** A receipt time older than the Staleness_Threshold. */
const STALE = NOW - stalenessThreshold(REFRESH_MS) - 1;

const e = (id: string) => entityKey(conn, id);
const c = (id: string) => componentKey(conn, id);
const l = (id: string) => linkKey(conn, id);
const rackId = (id: string) => id as RackId;
const rowId = (id: string) => id as RowId;
const HALL = "conn:region-1" as DataHallId;

function sig(name: string, value: HealthSignal["value"], at = NOW): HealthSignal {
  return { name, value, reportedAt: at };
}

function entity(
  id: string,
  kind: KindName,
  signals: HealthSignal[],
  options: { fields?: FieldValues; host?: string; zone?: string } = {},
): Entity {
  return {
    key: e(id),
    providerId: id,
    kind,
    name: id,
    region: REGION,
    availabilityZone: options.zone ?? ZONE,
    healthSignals: signals,
    fields: options.fields ?? {},
    ...(options.host === undefined
      ? {}
      : { pairAssociations: { [COMPUTE_KINDS.hostingAssociation]: [e(options.host)] } }),
  };
}

const host = (id: string, status = "ok", at = NOW) =>
  entity(id, COMPUTE_KINDS.host, [sig(STATUS_SIGNAL, status, at)]);
const vm = (id: string, onHost: string | undefined, status = "ok") =>
  entity(id, COMPUTE_KINDS.vm, [sig(STATUS_SIGNAL, status)], {
    fields: { powerState: "Running" },
    ...(onHost === undefined ? {} : { host: onHost }),
  });

function port(id: string, owner: string, linkState = "up", at = NOW): Component {
  return {
    key: c(id),
    providerId: id,
    kind: FIXTURE_KINDS.port,
    name: id,
    entityKey: e(owner),
    panelFace: "rear",
    healthSignals: [sig(FIXTURE_SIGNALS.linkState, linkState, at)],
    fields: {},
    groupEntities: [],
  };
}

function iface(id: string, owner: string, status: string): Component {
  return {
    key: c(id),
    providerId: id,
    kind: FIXTURE_KINDS.interface,
    name: id,
    entityKey: e(owner),
    panelFace: "front",
    healthSignals: [sig(STATUS_SIGNAL, status)],
    fields: {},
    groupEntities: [],
  };
}

function cable(id: string, from: string, to: string, loss: number): Link {
  return {
    key: l(id),
    providerId: id,
    kind: FIXTURE_KINDS.cable,
    endpoints: [c(from), c(to)],
    healthSignals: [sig(FIXTURE_SIGNALS.signalLoss, loss)],
    fields: {},
  };
}

function inventoryOf(
  entities: Entity[],
  components: Component[] = [],
  links: Link[] = [],
): Inventory {
  return {
    connectionId: conn,
    regions: [{ name: REGION }],
    availabilityZones: [{ name: ZONE, region: REGION }],
    entities,
    components,
    links,
  };
}

function placement(id: string, equipmentKind: KindName, firstSlot: number): EquipmentPlacement {
  return { entityKey: e(id), equipmentKind, firstSlot, slotSpan: 1 };
}

interface RackSpec {
  id: string;
  rackKind: KindName;
  placements: EquipmentPlacement[];
}

/** One Data_Hall whose Rows hold the given Racks, in order. */
function layoutOf(rows: RackSpec[][]): Layout {
  return {
    dataHalls: [
      {
        id: HALL,
        connectionId: conn,
        regionName: REGION,
        rows: rows.map((racks, rowIndex) => ({
          id: rowId(`row-${rowIndex + 1}`),
          position: rowIndex + 1,
          availabilityZone: ZONE,
          racks: racks.map((rack, rackIndex) => ({
            id: rackId(rack.id),
            position: rackIndex + 1,
            rackKind: rack.rackKind,
            slotCount: 40,
            placements: rack.placements,
          })),
        })),
      },
    ],
  };
}

function declarationsOf(modules: readonly ExtensionModule[]): readonly ResolvedDeclaration[] {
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
  return result.registry.declarations;
}

const COMPUTE_ONLY = declarationsOf([computeExtension]);
const WITH_FIXTURE = declarationsOf([computeExtension, fixtureExtension]);

function run(
  inventory: Inventory,
  layout: Layout,
  options: Partial<Omit<ComputeHealthInput, "inventory" | "layout">> = {},
) {
  return computeHealth({
    inventory,
    layout,
    configuredRules: [],
    declarations: WITH_FIXTURE,
    now: NOW,
    refreshIntervalMs: REFRESH_MS,
    ...options,
  });
}

const stateOf = (entry: HealthEntry | undefined) => entry?.state;

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("mostSevere", () => {
  it("folds over the Severity_Order", () => {
    expect(mostSevere([])).toBeUndefined();
    expect(mostSevere(["Healthy", "Unknown"])).toBe("Unknown");
    expect(mostSevere(["Unknown", "Degraded", "Healthy"])).toBe("Degraded");
    expect(mostSevere(["Degraded", "Critical", "Unknown"])).toBe("Critical");
  });
});

describe("computeHealth with the Compute_Extension alone (Req 9.18)", () => {
  const inventory = inventoryOf([
    host("host-1"),
    vm("vm-1", "host-1", "fault"),
    vm("vm-2", "host-1", "ok"),
  ]);
  const layout = layoutOf([
    [
      {
        id: "rack-h",
        rackKind: COMPUTE_KINDS.hostRack,
        placements: [placement("host-1", COMPUTE_KINDS.hostServer, 1)],
      },
      {
        id: "rack-v",
        rackKind: COMPUTE_KINDS.vmRack,
        placements: [
          placement("vm-1", COMPUTE_KINDS.vmServer, 1),
          placement("vm-2", COMPUTE_KINDS.vmServer, 2),
        ],
      },
    ],
  ]);
  const result = run(inventory, layout, { declarations: COMPUTE_ONLY });

  it("assigns one Health_State to every item, Server, Rack, Row, and Data_Hall (Req 4.1)", () => {
    expect([...result.items.keys()].sort()).toEqual([e("host-1"), e("vm-1"), e("vm-2")].sort());
    expect([...result.equipment.keys()].sort()).toEqual([e("host-1"), e("vm-1"), e("vm-2")].sort());
    expect([...result.racks.keys()].sort()).toEqual([rackId("rack-h"), rackId("rack-v")]);
    expect([...result.rows.keys()]).toEqual([rowId("row-1")]);
    expect([...result.dataHalls.keys()]).toEqual([HALL]);
  });

  it("gives each Server its entity's state and keeps the Host apart from its VMs (Req 4.5, 4.6)", () => {
    expect(stateOf(result.items.get(e("vm-1")))).toBe("Critical");
    expect(stateOf(result.equipment.get(e("vm-1")))).toBe("Critical");
    expect(stateOf(result.equipment.get(e("vm-2")))).toBe("Healthy");
    expect(stateOf(result.items.get(e("host-1")))).toBe("Healthy");
    expect(stateOf(result.equipment.get(e("host-1")))).toBe("Healthy");
    expect(stateOf(result.racks.get(rackId("rack-h")))).toBe("Healthy");
  });

  it("rates Racks, Rows, and the Data_Hall worst-wins and names the determiner (Req 4.7, 4.11)", () => {
    const rack = result.racks.get(rackId("rack-v"));
    expect(rack?.state).toBe("Critical");
    expect(rack?.reason?.determinedBy).toBe(e("vm-1"));
    expect(rack?.reason?.inputs).toEqual([
      { itemKey: e("vm-1"), signal: STATUS_SIGNAL, value: "fault" },
    ]);
    const row = result.rows.get(rowId("row-1"));
    expect(row?.state).toBe("Critical");
    expect(row?.reason?.determinedBy).toBe(rackId("rack-v"));
    const hall = result.dataHalls.get(HALL);
    expect(hall?.state).toBe("Critical");
    expect(hall?.reason?.determinedBy).toBe(rowId("row-1"));
    // The entity's own reason is the one of its Health_Rule.
    expect(result.items.get(e("vm-1"))?.reason?.rule).toBe("compute-status-fault");
    expect(result.items.get(e("vm-2"))?.reason).toBeUndefined();
  });

  it("does not depend on the order of the Inventory or the Layout (Req 4.8)", () => {
    const reversedInventory: Inventory = {
      ...inventory,
      entities: [...inventory.entities].reverse(),
    };
    const reversedLayout = layoutOf([
      [
        {
          id: "rack-v",
          rackKind: COMPUTE_KINDS.vmRack,
          placements: [
            placement("vm-2", COMPUTE_KINDS.vmServer, 2),
            placement("vm-1", COMPUTE_KINDS.vmServer, 1),
          ],
        },
        {
          id: "rack-h",
          rackKind: COMPUTE_KINDS.hostRack,
          placements: [placement("host-1", COMPUTE_KINDS.hostServer, 1)],
        },
      ],
    ]);
    const reversed = run(reversedInventory, reversedLayout, { declarations: COMPUTE_ONLY });
    const sorted = <K extends string>(map: ReadonlyMap<K, HealthEntry>) =>
      [...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    expect(sorted(reversed.items)).toEqual(sorted(result.items));
    expect(sorted(reversed.equipment)).toEqual(sorted(result.equipment));
    expect(sorted(reversed.racks)).toEqual(sorted(result.racks));
    expect(sorted(reversed.rows)).toEqual(sorted(result.rows));
    expect(sorted(reversed.dataHalls)).toEqual(sorted(result.dataHalls));
  });
});

describe("computeHealth with Components and Links", () => {
  const hostRack = (ids: string[]): RackSpec => ({
    id: "rack-h",
    rackKind: COMPUTE_KINDS.hostRack,
    placements: ids.map((id, index) => placement(id, COMPUTE_KINDS.hostServer, index + 1)),
  });

  it("rates a Host_Server from its Host and its counted Components (Req 4.4, 4.14)", () => {
    const result = run(
      inventoryOf([host("host-1")], [port("port-1", "host-1", "down"), port("port-2", "host-1")]),
      layoutOf([[hostRack(["host-1"])]]),
    );
    expect(stateOf(result.items.get(e("host-1")))).toBe("Healthy");
    expect(stateOf(result.items.get(c("port-1")))).toBe("Critical");
    const server = result.equipment.get(e("host-1"));
    expect(server?.state).toBe("Critical");
    expect(server?.reason?.determinedBy).toBe(c("port-1"));
    expect(result.racks.get(rackId("rack-h"))?.reason?.determinedBy).toBe(e("host-1"));
  });

  it("names the entity before a Component of equal severity", () => {
    const result = run(
      inventoryOf([host("host-1", "fault")], [port("port-1", "host-1", "down")]),
      layoutOf([[hostRack(["host-1"])]]),
    );
    const server = result.equipment.get(e("host-1"));
    expect(server?.state).toBe("Critical");
    expect(server?.reason?.determinedBy).toBe(e("host-1"));
  });

  it("leaves a Component of a kind that does not count out of its Equipment (Req 4.5)", () => {
    const result = run(
      inventoryOf([host("host-1"), vm("vm-1", "host-1")], [iface("iface-1", "vm-1", "fault")]),
      layoutOf([
        [
          {
            id: "rack-v",
            rackKind: COMPUTE_KINDS.vmRack,
            placements: [placement("vm-1", COMPUTE_KINDS.vmServer, 1)],
          },
        ],
      ]),
    );
    expect(stateOf(result.items.get(c("iface-1")))).toBe("Critical");
    expect(stateOf(result.equipment.get(e("vm-1")))).toBe("Healthy");
  });

  it("leaves an opted-out Component without recent signals out of its Equipment (Req 4.21)", () => {
    const result = run(
      inventoryOf([host("host-1")], [port("port-1", "host-1", "up", STALE)]),
      layoutOf([[hostRack(["host-1"])]]),
    );
    const portEntry = result.items.get(c("port-1"));
    expect(portEntry?.state).toBe("Unknown");
    expect(portEntry?.reason).toBeDefined();
    expect(stateOf(result.equipment.get(e("host-1")))).toBe("Healthy");
  });

  it("counts a Link toward no Equipment, Rack, Row, or Data_Hall (Req 4.15)", () => {
    const result = run(
      inventoryOf(
        [host("host-1"), host("host-2")],
        [port("port-1", "host-1"), port("port-2", "host-2")],
        [cable("cable-1", "port-1", "port-2", 30)],
      ),
      layoutOf([[hostRack(["host-1", "host-2"])]]),
    );
    const cableEntry = result.items.get(l("cable-1"));
    expect(cableEntry?.state).toBe("Critical");
    expect(cableEntry?.reason?.rule).toBe(FIXTURE_HEALTH_RULES.cableLossCritical);
    expect(stateOf(result.equipment.get(e("host-1")))).toBe("Healthy");
    expect(stateOf(result.equipment.get(e("host-2")))).toBe("Healthy");
    expect(stateOf(result.racks.get(rackId("rack-h")))).toBe("Healthy");
    expect(stateOf(result.dataHalls.get(HALL))).toBe("Healthy");
  });

  it("gives related signals to the default rules: a cable with a port down (Req 4.17)", () => {
    const result = run(
      inventoryOf(
        [host("host-1"), host("host-2")],
        [port("port-1", "host-1", "down"), port("port-2", "host-2")],
        [cable("cable-1", "port-1", "port-2", 1)],
      ),
      layoutOf([[hostRack(["host-1", "host-2"])]]),
    );
    const cableEntry = result.items.get(l("cable-1"));
    expect(cableEntry?.state).toBe("Critical");
    expect(cableEntry?.reason?.rule).toBe(FIXTURE_HEALTH_RULES.cableEndDown);
    // port-2 takes the signals of port-1 at the other end of its cable (Req 4.18).
    expect(result.items.get(c("port-2"))?.reason?.rule).toBe(FIXTURE_HEALTH_RULES.relatedPortDown);
  });
});

describe("computeHealth of Racks without counted Equipment (Req 4.16, 4.22)", () => {
  const resource = (id: string, status: string, at = NOW) =>
    entity(id, FIXTURE_KINDS.resource, [sig(STATUS_SIGNAL, status, at)]);
  const resourceRack = (ids: string[]): RackSpec => ({
    id: "rack-r",
    rackKind: FIXTURE_KINDS.resourceRack,
    placements: ids.map((id, index) => placement(id, FIXTURE_KINDS.resourceUnit, index + 1)),
  });

  it("leaves opted-out Equipment without recent signals out of its Rack", () => {
    const result = run(
      inventoryOf([resource("res-1", "ok", STALE), resource("res-2", "warning")]),
      layoutOf([[resourceRack(["res-1", "res-2"])]]),
    );
    expect(stateOf(result.items.get(e("res-1")))).toBe("Unknown");
    expect(stateOf(result.equipment.get(e("res-1")))).toBe("Unknown");
    const rack = result.racks.get(rackId("rack-r"));
    expect(rack?.state).toBe("Degraded");
    expect(rack?.reason?.determinedBy).toBe(e("res-2"));
  });

  it("rates a Rack of only opted-out Equipment Healthy", () => {
    const result = run(
      inventoryOf([resource("res-1", "ok", STALE)]),
      layoutOf([[resourceRack(["res-1"])]]),
    );
    expect(stateOf(result.equipment.get(e("res-1")))).toBe("Unknown");
    expect(result.racks.get(rackId("rack-r"))).toEqual({ state: "Healthy" });
    expect(stateOf(result.rows.get(rowId("row-1")))).toBe("Healthy");
    expect(stateOf(result.dataHalls.get(HALL))).toBe("Healthy");
  });

  it("counts Equipment without recent signals whose kind does not opt out", () => {
    const result = run(
      inventoryOf([host("host-1", "ok", STALE)]),
      layoutOf([
        [
          {
            id: "rack-h",
            rackKind: COMPUTE_KINDS.hostRack,
            placements: [placement("host-1", COMPUTE_KINDS.hostServer, 1)],
          },
        ],
      ]),
    );
    expect(stateOf(result.racks.get(rackId("rack-h")))).toBe("Unknown");
  });

  it("rates empty Racks, Rows, and Data_Halls Healthy", () => {
    const emptyRack = run(
      inventoryOf([]),
      layoutOf([[{ id: "rack-e", rackKind: COMPUTE_KINDS.hostRack, placements: [] }], []]),
    );
    expect(emptyRack.racks.get(rackId("rack-e"))).toEqual({ state: "Healthy" });
    expect(emptyRack.rows.get(rowId("row-2"))).toEqual({ state: "Healthy" });
    expect(emptyRack.dataHalls.get(HALL)).toEqual({ state: "Healthy" });
    const emptyHall = run(inventoryOf([]), layoutOf([]));
    expect(emptyHall.dataHalls.get(HALL)).toEqual({ state: "Healthy" });
  });
});

describe("computeHealth of unmatched Health_Signals and configured rules (Req 4.10, 4.12)", () => {
  it("rates an unmatched item Unknown and records its values for Administrators", () => {
    const result = run(inventoryOf([host("host-2", "odd"), host("host-1", "strange")]), {
      dataHalls: [],
    });
    expect(stateOf(result.items.get(e("host-1")))).toBe("Unknown");
    expect(result.unmatched.map((problem) => problem.itemKey)).toEqual([e("host-1"), e("host-2")]);
    expect(result.unmatched[0]).toMatchObject({
      kind: "unmatched-health-signals",
      connectionId: conn,
      itemKind: COMPUTE_KINDS.host,
      values: [{ itemKey: e("host-1"), signal: STATUS_SIGNAL, value: "strange" }],
    });
  });

  it("evaluates configured Health_Rules before the defaults", () => {
    const rule: ConfiguredHealthRule = {
      id: "ops-strange" as HealthRuleId,
      kinds: [COMPUTE_KINDS.host],
      conditions: [{ signal: STATUS_SIGNAL, op: "equals", value: "strange" }],
      result: "Degraded",
    };
    const result = run(
      inventoryOf([host("host-1", "strange")]),
      { dataHalls: [] },
      {
        configuredRules: [rule],
      },
    );
    const entry = result.items.get(e("host-1"));
    expect(entry?.state).toBe("Degraded");
    expect(entry?.reason?.rule).toBe("ops-strange");
    expect(result.unmatched).toEqual([]);
  });
});
