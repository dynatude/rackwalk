// Unit tests of the State_Sync diff (design.md, "State_Sync" and Data Models, "Wire contract";
// Req 5.6, 5.7, 8.8, 8.9, 8.14, 8.21). The states are built directly through `recompute`, as a
// full refresh leaves them, so the tests do not depend on the reducers.
import {
  type AssociationRel,
  COMPUTE_KINDS,
  type ConnectionId,
  type CriticalEquipmentPart,
  type DataHallListPart,
  type Entity,
  type EntityKey,
  type HallChange,
  type HallPart,
  type Inventory,
  type PairAssociations,
  STATUS_SIGNAL,
  type StateSyncUpdate,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import { placementsIn } from "../../test/support/arb/layout.js";
import { FIXTURE_KINDS } from "../../test/support/fixture-extension.js";
import { dataHallId, entityKey } from "../core/keys.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { diff } from "./diff.js";
import { buildReverseIndex, createWorldState, recompute, type WorldState } from "./world-state.js";

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const CONNECTION = "conn-1" as ConnectionId;
const NOW = 1_000_000;
const REFRESH_INTERVAL = 30_000;
const HOSTING = COMPUTE_KINDS.hostingAssociation;
const DEPENDENCY = FIXTURE_KINDS.dependency;
const HALL_1 = dataHallId(CONNECTION, "region-1");
const HALL_2 = dataHallId(CONNECTION, "region-2");

const key = (providerId: string): EntityKey => entityKey(CONNECTION, providerId);

interface EntityOptions {
  region?: string;
  status?: string;
  pairs?: PairAssociations;
  reportedAt?: number;
}

function entity(kind: Entity["kind"], providerId: string, options: EntityOptions = {}): Entity {
  const result: Entity = {
    key: key(providerId),
    providerId,
    kind,
    name: `name-${providerId}`,
    region: options.region ?? "region-1",
    availabilityZone: "zone-a",
    healthSignals: [
      { name: STATUS_SIGNAL, value: options.status ?? "ok", reportedAt: options.reportedAt ?? NOW },
    ],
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
  if (options.pairs !== undefined) {
    result.pairAssociations = options.pairs;
  }
  return result;
}

const host = (id: string, options: EntityOptions = {}): Entity =>
  entity(COMPUTE_KINDS.host, id, options);

function vm(id: string, hostId?: string, options: EntityOptions = {}): Entity {
  return entity(COMPUTE_KINDS.vm, id, {
    ...options,
    ...(hostId === undefined ? {} : { pairs: { [HOSTING]: [key(hostId)] } }),
  });
}

function inventoryOf(entities: readonly Entity[]): Inventory {
  const regions = [...new Set(entities.map(({ region }) => region))].sort();
  return {
    connectionId: CONNECTION,
    regions: regions.map((name) => ({ name })),
    availabilityZones: regions.map((region) => ({ name: "zone-a", region })),
    entities: [...entities],
    components: [],
    links: [],
  };
}

function emptyWorld(connectionName = "Lab"): WorldState {
  const registry = FIXTURE_REGISTRY;
  return createWorldState({
    connectionId: CONNECTION,
    connectionName,
    settings: {
      registry,
      layoutOptions: resolveLayoutOptions({ registry, config: {}, layoutDefinition: null }),
      layoutDefinitions: [],
      configuredRules: [],
    },
    capabilitySet: [],
    refreshInterval: REFRESH_INTERVAL,
  });
}

/** The state after a full refresh that reported the entities, as `applyRefresh` leaves it. */
function refreshed(state: WorldState, entities: readonly Entity[]): WorldState {
  const inventory = inventoryOf(entities);
  return recompute(
    { ...state, inventory, reverseIndex: buildReverseIndex(inventory), fullRefreshApplied: true },
    NOW,
  );
}

function listPart(update: StateSyncUpdate): DataHallListPart | undefined {
  return update.parts.find((part): part is DataHallListPart => part.kind === "data-hall-list");
}

function hallPartOf(update: StateSyncUpdate, id: string): HallPart | undefined {
  return update.parts.find(
    (part): part is HallPart => part.kind === "hall" && part.dataHall === id,
  );
}

function criticalParts(update: StateSyncUpdate): CriticalEquipmentPart[] {
  return update.parts.filter(
    (part): part is CriticalEquipmentPart => part.kind === "critical-equipment",
  );
}

function kindsOf(part: HallPart | undefined): HallChange["change"][] {
  return part?.changes.map(({ change }) => change) ?? [];
}

const rel = (associationKind: string, holder: string, otherEnd: string): AssociationRel => ({
  associationKind: associationKind as AssociationRel["associationKind"],
  keys: [key(holder), key(otherEnd)],
});

function rackOf(state: WorldState, entity: EntityKey): string | undefined {
  return placementsIn(state.layout).find(({ placement }) => placement.entityKey === entity)?.rack
    .id;
}

// ---------------------------------------------------------------------------------------------
// The Data_Hall list and the contents of each Data_Hall
// ---------------------------------------------------------------------------------------------

describe("diff: the Data_Hall list and the hall contents", () => {
  it("adds a new Data_Hall to the list and sends everything in it (Req 8.8, 8.9)", () => {
    const start = emptyWorld();
    const next = refreshed(start, [host("h1"), vm("v1", "h1")]);
    const update = diff(start, next);

    expect(update.connectionId).toBe(CONNECTION);
    expect(listPart(update)).toEqual({
      kind: "data-hall-list",
      added: [
        {
          id: HALL_1,
          regionName: "region-1",
          connectionId: CONNECTION,
          connectionName: "Lab",
          health: "Healthy",
        },
      ],
      removed: [],
      changed: [],
    });
    const part = hallPartOf(update, HALL_1);
    const kinds = kindsOf(part);
    for (const kind of [
      "row",
      "rack",
      "entity",
      "placement",
      "data-hall-health",
      "row-health",
      "rack-health",
      "equipment-health",
      "item-health",
      "connection-status",
      "capability-set",
      "racks-per-row",
    ] as const) {
      expect(kinds).toContain(kind);
    }
    // A new Data_Hall's part ends with the Racks_Per_Row in effect, here the default (Req 8.8).
    expect(part?.changes.at(-1)).toEqual({ change: "racks-per-row", racksPerRow: 20 });
    expect(kinds.indexOf("capability-set")).toBeLessThan(kinds.indexOf("racks-per-row"));
    // Additions come in the order Rows, Racks, entities, placements (HallChange).
    expect(kinds.indexOf("row")).toBeLessThan(kinds.indexOf("rack"));
    expect(kinds.indexOf("rack")).toBeLessThan(kinds.indexOf("entity"));
    expect(kinds.indexOf("entity")).toBeLessThan(kinds.indexOf("placement"));
    // The wire records leave out `pairAssociations`; the relationship travels as a pair.
    const vmChange = part?.changes.find(
      (change) => change.change === "entity" && change.entity.key === key("v1"),
    );
    expect(vmChange).toHaveProperty("entity.name", "name-v1");
    expect(vmChange).not.toHaveProperty("entity.pairAssociations");
    expect(part?.associations).toEqual({ added: [rel(HOSTING, "v1", "h1")], removed: [] });
  });

  it("sends nothing when nothing changed, also when only receipt stamps changed", () => {
    const first = refreshed(emptyWorld(), [host("h1"), vm("v1", "h1")]);
    expect(diff(first, first).parts).toEqual([]);
    const restamped = refreshed(first, [
      host("h1", { reportedAt: NOW + 5 }),
      vm("v1", "h1", { reportedAt: NOW + 5 }),
    ]);
    expect(diff(first, restamped).parts).toEqual([]);
  });

  it("sends a changed entity whole and a changed Health_State with its reason (Req 8.8)", () => {
    const first = refreshed(emptyWorld(), [vm("v1"), vm("v2")]);
    const second = refreshed(first, [vm("v1", undefined, { status: "warning" }), vm("v2")]);
    const part = hallPartOf(diff(first, second), HALL_1);
    const entityChanges = part?.changes.filter((change) => change.change === "entity");
    expect(entityChanges).toHaveLength(1);
    expect(part?.changes).toContainEqual({
      change: "item-health",
      key: key("v1"),
      health: second.health.items.get(key("v1")),
    });
    expect(second.health.items.get(key("v1"))?.reason).toBeDefined();
    expect(kindsOf(part)).not.toContain("connection-status");
  });

  it("removes an entity with its placement, placement first, and its relationships (Req 5.7)", () => {
    const first = refreshed(emptyWorld(), [host("h1"), vm("v1", "h1"), vm("v2", "h1")]);
    const second = refreshed(first, [host("h1"), vm("v2", "h1")]);
    const part = hallPartOf(diff(first, second), HALL_1);
    expect(part?.changes).toContainEqual({ change: "placement-removed", entityKey: key("v1") });
    expect(part?.changes).toContainEqual({ change: "entity-removed", key: key("v1") });
    const kinds = kindsOf(part);
    expect(kinds.indexOf("placement-removed")).toBeLessThan(kinds.indexOf("entity-removed"));
    expect(part?.associations).toEqual({ added: [], removed: [rel(HOSTING, "v1", "h1")] });
  });

  it("removes a Data_Hall from the list and everything in it from its part (Req 8.9)", () => {
    const first = refreshed(emptyWorld(), [vm("v1"), vm("v2", undefined, { region: "region-2" })]);
    const second = refreshed(first, [vm("v1")]);
    const update = diff(first, second);
    expect(listPart(update)).toEqual({
      kind: "data-hall-list",
      added: [],
      removed: [HALL_2],
      changed: [],
    });
    const kinds = kindsOf(hallPartOf(update, HALL_2));
    expect(kinds).toEqual(
      expect.arrayContaining([
        "placement-removed",
        "entity-removed",
        "rack-removed",
        "row-removed",
      ]),
    );
    expect(kinds.every((kind) => kind.endsWith("-removed"))).toBe(true);
    expect(hallPartOf(update, HALL_1)).toBeUndefined();
  });

  it("sends a renamed Cloud_Connection and a changed Data_Hall Health_State in the list (Req 8.9)", () => {
    const first = refreshed(emptyWorld("Lab"), [vm("v1")]);
    const renamed = { ...first, connectionName: "Lab West" };
    expect(listPart(diff(first, renamed))?.changed).toEqual([
      expect.objectContaining({ id: HALL_1, connectionName: "Lab West", health: "Healthy" }),
    ]);
    const degraded = refreshed(first, [vm("v1", undefined, { status: "warning" })]);
    expect(listPart(diff(first, degraded))?.changed).toEqual([
      expect.objectContaining({ id: HALL_1, health: "Degraded" }),
    ]);
  });

  it("sends a changed Cloud_Connection_Status in the part of every Data_Hall (Req 8.8)", () => {
    const first = refreshed(emptyWorld(), [vm("v1"), vm("v2", undefined, { region: "region-2" })]);
    const failing = {
      ...first,
      connectionStatus: { ...first.connectionStatus, readRequestsFailing: true },
    };
    const update = diff(first, failing);
    for (const id of [HALL_1, HALL_2]) {
      expect(hallPartOf(update, id)?.changes).toEqual([
        { change: "connection-status", status: failing.connectionStatus },
      ]);
    }
  });

  it("refuses two states of different Cloud_Connections", () => {
    const other = { ...emptyWorld(), connectionId: "conn-2" as ConnectionId };
    expect(() => diff(emptyWorld(), other)).toThrow(RangeError);
  });
});

// ---------------------------------------------------------------------------------------------
// Equipment that turns Critical
// ---------------------------------------------------------------------------------------------

describe("diff: Equipment that turns Critical (Req 8.14)", () => {
  it("sends each change to Critical with the Equipment_Kind, name, Data_Hall, Rack, and reason", () => {
    const first = refreshed(emptyWorld(), [host("h1"), vm("v1", "h1"), vm("v2", "h1")]);
    const second = refreshed(first, [
      host("h1"),
      vm("v1", "h1", { status: "fault" }),
      vm("v2", "h1"),
    ]);
    const reason = second.health.equipment.get(key("v1"))?.reason;
    expect(reason).toBeDefined();
    expect(criticalParts(diff(first, second))).toEqual([
      {
        kind: "critical-equipment",
        dataHall: HALL_1,
        equipmentKind: COMPUTE_KINDS.vmServer,
        entityName: "name-v1",
        rack: rackOf(second, key("v1")),
        reason,
      },
    ]);
  });

  it("sends nothing for Equipment that stays Critical or recovers", () => {
    const faulty = refreshed(emptyWorld(), [host("h1", { status: "fault" })]);
    const stillFaulty = refreshed(faulty, [host("h1", { status: "fault", reportedAt: NOW + 1 })]);
    expect(criticalParts(diff(faulty, stillFaulty))).toEqual([]);
    const recovered = refreshed(faulty, [host("h1")]);
    const update = diff(faulty, recovered);
    expect(criticalParts(update)).toEqual([]);
    expect(hallPartOf(update, HALL_1)?.changes).toContainEqual({
      change: "equipment-health",
      entityKey: key("h1"),
      health: { state: "Healthy" },
    });
  });

  it("counts Equipment that appears already Critical as a change to Critical", () => {
    const first = refreshed(emptyWorld(), [host("h1")]);
    const second = refreshed(first, [host("h1"), host("h2", { status: "fault" })]);
    expect(criticalParts(diff(first, second)).map(({ entityName }) => entityName)).toEqual([
      "name-h2",
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// Pair relationships
// ---------------------------------------------------------------------------------------------

describe("diff: pair relationships (Req 5.6, 8.21)", () => {
  it("sends a migration as a removal and an addition, without an entity change", () => {
    const first = refreshed(emptyWorld(), [host("h1"), host("h2"), vm("v1", "h1")]);
    const second = refreshed(first, [host("h1"), host("h2"), vm("v1", "h2")]);
    const part = hallPartOf(diff(first, second), HALL_1);
    expect(part?.associations).toEqual({
      added: [rel(HOSTING, "v1", "h2")],
      removed: [rel(HOSTING, "v1", "h1")],
    });
    expect(kindsOf(part)).not.toContain("entity");
  });

  it("sends a relationship across Data_Halls in the parts of both Data_Halls", () => {
    const appliance = (pairs?: PairAssociations): Entity =>
      entity(FIXTURE_KINDS.appliance, "a1", {
        region: "region-2",
        ...(pairs === undefined ? {} : { pairs }),
      });
    const first = refreshed(emptyWorld(), [host("h1"), appliance()]);
    const second = refreshed(first, [host("h1"), appliance({ [DEPENDENCY]: [key("h1")] })]);
    const update = diff(first, second);
    const expected = { added: [rel(DEPENDENCY, "a1", "h1")], removed: [] };
    // The Data_Hall of the holder, and the Data_Hall of the other end through the reverse index.
    expect(hallPartOf(update, HALL_2)?.associations).toEqual(expected);
    expect(hallPartOf(update, HALL_1)?.associations).toEqual(expected);

    const third = refreshed(second, [host("h1"), appliance()]);
    const removal = diff(second, third);
    const removed = { added: [], removed: [rel(DEPENDENCY, "a1", "h1")] };
    expect(hallPartOf(removal, HALL_2)?.associations).toEqual(removed);
    expect(hallPartOf(removal, HALL_1)?.associations).toEqual(removed);
  });

  it("withholds a relationship while the state does not hold one of its ends", () => {
    const first = refreshed(emptyWorld(), [vm("v1", "h9")]);
    expect(hallPartOf(diff(emptyWorld(), first), HALL_1)?.associations.added).toEqual([]);

    const arrived = refreshed(first, [vm("v1", "h9"), host("h9")]);
    expect(hallPartOf(diff(first, arrived), HALL_1)?.associations).toEqual({
      added: [rel(HOSTING, "v1", "h9")],
      removed: [],
    });

    // The other end goes while the holder still names it: the relationship goes with it.
    const gone = refreshed(arrived, [vm("v1", "h9")]);
    const part = hallPartOf(diff(arrived, gone), HALL_1);
    expect(part?.associations).toEqual({ added: [], removed: [rel(HOSTING, "v1", "h9")] });
    expect(part?.changes).toContainEqual({ change: "entity-removed", key: key("h9") });
  });

  it("withholds a relationship across Data_Halls until the other end arrives", () => {
    const holder = entity(FIXTURE_KINDS.appliance, "a1", {
      region: "region-2",
      pairs: { [DEPENDENCY]: [key("h1")] },
    });
    const first = refreshed(emptyWorld(), [holder, vm("v1")]);
    const second = refreshed(first, [holder, vm("v1"), host("h1")]);
    const update = diff(first, second);
    expect(hallPartOf(update, HALL_1)?.associations.added).toEqual([rel(DEPENDENCY, "a1", "h1")]);
    expect(hallPartOf(update, HALL_2)?.associations.added).toEqual([rel(DEPENDENCY, "a1", "h1")]);
  });
});
