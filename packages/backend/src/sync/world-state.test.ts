// Unit tests of the WorldState (tasks.md, task 9.1; design.md, "State_Sync", design choices 5, 14,
// and 15; Req 3.12, 3.35, 4.1, 5.7, 8.7, 8.21): the reverse index and `recompute`.
import {
  COMPUTE_KINDS,
  type ComponentKey,
  type ConnectionId,
  type Entity,
  type EntityKey,
  type Inventory,
  type ItemKey,
  type KindName,
  type PairAssociations,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { COMPUTE_REGISTRY } from "../../test/support/arb/inventory.js";
import { placementsIn } from "../../test/support/arb/layout.js";
import { FIXTURE_KINDS } from "../../test/support/fixture-extension.js";
import { entityKey } from "../core/keys.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import { resolveLayoutOptions } from "../layout/options.js";
import {
  buildReverseIndex,
  createWorldState,
  EMPTY_REVERSE_INDEX,
  holdersNaming,
  recompute,
  recordedProblems,
  relationshipsNaming,
  updateReverseIndex,
  vmsOfHost,
  type WorldState,
} from "./world-state.js";

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const CONNECTION = "conn-1" as ConnectionId;
const NOW = 1_000_000;
const REFRESH_INTERVAL = 30_000;
const HOSTING = COMPUTE_KINDS.hostingAssociation;
const DEPENDENCY = FIXTURE_KINDS.dependency;

const key = (providerId: string): EntityKey => entityKey(CONNECTION, providerId);

function entity(
  kind: KindName,
  providerId: string,
  options: { region?: string; zone?: string; status?: string; pairs?: PairAssociations } = {},
): Entity {
  const result: Entity = {
    key: key(providerId),
    providerId,
    kind,
    name: providerId,
    region: options.region ?? "region-1",
    availabilityZone: options.zone ?? "zone-a",
    healthSignals: [{ name: STATUS_SIGNAL, value: options.status ?? "ok", reportedAt: NOW }],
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

const host = (id: string, zone = "zone-a"): Entity => entity(COMPUTE_KINDS.host, id, { zone });

function vm(id: string, hostId?: string, options: { zone?: string; status?: string } = {}): Entity {
  return entity(COMPUTE_KINDS.vm, id, {
    ...options,
    ...(hostId === undefined ? {} : { pairs: { [HOSTING]: [key(hostId)] } }),
  });
}

function inventoryOf(entities: readonly Entity[]): Inventory {
  const regions = [...new Set(entities.map(({ region }) => region))];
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
    components: [],
    links: [],
  };
}

function worldOf(registry: ExtensionRegistry = COMPUTE_REGISTRY): WorldState {
  return createWorldState({
    connectionId: CONNECTION,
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

/** The state after a full refresh that reported the entities, as `applyRefresh` will leave it. */
function refreshed(
  state: WorldState,
  entities: readonly Entity[],
  hostsAbsent = false,
): WorldState {
  const inventory = inventoryOf(entities);
  return recompute(
    {
      ...state,
      inventory,
      reverseIndex: buildReverseIndex(inventory),
      fullRefreshApplied: true,
      hostsAbsent,
    },
    NOW,
  );
}

/** Each placed entity with its Rack and first Rack_Slot. */
function slotsOf(state: WorldState): Map<EntityKey, string> {
  return new Map(
    placementsIn(state.layout).map(({ rack, placement }) => [
      placement.entityKey,
      `${rack.id}#${placement.firstSlot}`,
    ]),
  );
}

function rackKindsOf(state: WorldState): KindName[] {
  return state.layout.dataHalls.flatMap((hall) =>
    hall.rows.flatMap((row) => row.racks.map((rack) => rack.rackKind)),
  );
}

// ---------------------------------------------------------------------------------------------
// createWorldState
// ---------------------------------------------------------------------------------------------

describe("createWorldState", () => {
  it("holds nothing before the first full refresh (Req 8.7)", () => {
    const state = worldOf();
    expect(state.inventory.entities).toEqual([]);
    expect(state.layout).toEqual({ dataHalls: [] });
    expect(state.health.items.size).toBe(0);
    expect(state.lastApplied.size).toBe(0);
    expect(state.hostsAbsent).toBe(false);
    expect(state.reverseIndex.size).toBe(0);
    expect(state.connectionStatus).toEqual({
      lastSuccessfulRefresh: null,
      refreshInterval: REFRESH_INTERVAL,
      readRequestsFailing: false,
      unavailable: false,
      lastActivityRead: null,
      activityIntervalSeconds: 0,
    });
    expect(recordedProblems(state)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// The reverse index
// ---------------------------------------------------------------------------------------------

describe("reverse index", () => {
  it("maps each Host to the VMs that it runs (design choice 14)", () => {
    const index = buildReverseIndex(
      inventoryOf([host("h1"), host("h2"), vm("v2", "h1"), vm("v1", "h1"), vm("v3")]),
    );
    expect(vmsOfHost(index, key("h1"))).toEqual([key("v1"), key("v2")]);
    expect(vmsOfHost(index, key("h2"))).toEqual([]);
    expect(holdersNaming(index, key("v1"))).toEqual([]);
  });

  it("follows a migration without changing the index it started from", () => {
    const before = buildReverseIndex(inventoryOf([host("h1"), host("h2"), vm("v1", "h1")]));
    const after = updateReverseIndex(before, [
      { holder: key("v1"), before: { [HOSTING]: [key("h1")] }, after: { [HOSTING]: [key("h2")] } },
    ]);
    expect(vmsOfHost(after, key("h1"))).toEqual([]);
    expect(vmsOfHost(after, key("h2"))).toEqual([key("v1")]);
    expect(after.has(key("h1"))).toBe(false);
    expect(vmsOfHost(before, key("h1"))).toEqual([key("v1")]);
    expect(vmsOfHost(before, key("h2"))).toEqual([]);
  });

  it("finds every holder that names a removed key, and drops a removed holder (Req 5.7)", () => {
    const component = "conn-1:port-1" as ComponentKey;
    const index = buildReverseIndex({
      ...inventoryOf([
        host("h1"),
        vm("v1", "h1"),
        entity(FIXTURE_KINDS.appliance, "a1", { pairs: { [DEPENDENCY]: [key("h1")] } }),
      ]),
    });
    expect(holdersNaming(index, key("h1"))).toEqual([key("a1"), key("v1")]);
    expect(holdersNaming(index, key("h1"), DEPENDENCY)).toEqual([key("a1")]);

    const withComponent = updateReverseIndex(index, [
      { holder: component, after: { [DEPENDENCY]: [key("h1")] } },
    ]);
    expect(holdersNaming(withComponent, key("h1"), DEPENDENCY)).toEqual([key("a1"), component]);

    // Removing the holder a1 takes its relationship out of the index.
    const removed = updateReverseIndex(withComponent, [
      { holder: key("a1"), before: { [DEPENDENCY]: [key("h1")] } },
      { holder: component, before: { [DEPENDENCY]: [key("h1")] } },
    ]);
    expect(holdersNaming(removed, key("h1"))).toEqual([key("v1")]);
  });

  it("lists the relationships of a key with the holder first, also across Data_Halls (Req 8.21)", () => {
    const appliance = entity(FIXTURE_KINDS.appliance, "a1", {
      region: "region-2",
      pairs: { [DEPENDENCY]: [key("h1")] },
    });
    const index = buildReverseIndex(inventoryOf([host("h1"), vm("v1", "h1"), appliance]));
    expect(relationshipsNaming(index, key("h1"))).toEqual([
      { associationKind: DEPENDENCY, keys: [key("a1"), key("h1")] },
      { associationKind: HOSTING, keys: [key("v1"), key("h1")] },
    ]);
    expect(relationshipsNaming(index, key("a1"))).toEqual([]);
  });

  it("keeps a named key that the Inventory does not hold, and counts a repeated key once", () => {
    const index = buildReverseIndex(
      inventoryOf([
        vm("v1"),
        { ...vm("v2"), pairAssociations: { [HOSTING]: [key("h9"), key("h9")] } },
      ]),
    );
    expect(vmsOfHost(index, key("h9"))).toEqual([key("v2")]);
    const after = updateReverseIndex(index, [
      {
        holder: key("v2"),
        before: { [HOSTING]: [key("h9"), key("h9")] },
        after: { [HOSTING]: [key("h9")] },
      },
    ]);
    expect(vmsOfHost(after, key("h9"))).toEqual([key("v2")]);
  });

  it("returns the same index for no change and equals a rebuild after a sequence of changes", () => {
    expect(updateReverseIndex(EMPTY_REVERSE_INDEX, [])).toBe(EMPTY_REVERSE_INDEX);

    const start: Entity[] = [host("h1"), host("h2"), vm("v1", "h1"), vm("v2", "h1")];
    let index = buildReverseIndex(inventoryOf(start));
    const pairs = (hostId: string): PairAssociations => ({ [HOSTING]: [key(hostId)] });
    index = updateReverseIndex(index, [
      { holder: key("v1"), before: pairs("h1"), after: pairs("h2") },
      { holder: key("v3"), after: pairs("h2") },
      { holder: key("v2"), before: pairs("h1") },
    ]);
    const final = inventoryOf([host("h1"), host("h2"), vm("v1", "h2"), vm("v3", "h2")]);
    expect(index).toEqual(buildReverseIndex(final));
    const holders: ItemKey[] = vmsOfHost(index, key("h2"));
    expect(holders).toEqual([key("v1"), key("v3")]);
  });
});

// ---------------------------------------------------------------------------------------------
// recompute
// ---------------------------------------------------------------------------------------------

describe("recompute", () => {
  it("maps the Layout and computes a Health_State for every item (Req 4.1)", () => {
    const state = refreshed(worldOf(), [
      host("h1"),
      vm("v1", "h1"),
      vm("v2", "h1", { status: "fault" }),
    ]);
    expect(new Set(rackKindsOf(state))).toEqual(
      new Set([COMPUTE_KINDS.hostRack, COMPUTE_KINDS.vmRack]),
    );
    expect([...slotsOf(state).keys()].sort()).toEqual([key("h1"), key("v1"), key("v2")]);
    expect(state.health.items.get(key("v1"))?.state).toBe("Healthy");
    expect(state.health.items.get(key("v2"))?.state).toBe("Critical");
    expect(state.health.equipment.get(key("v2"))?.state).toBe("Critical");
    const hall = state.layout.dataHalls[0];
    expect(hall).toBeDefined();
    expect(state.health.dataHalls.get(hall?.id ?? ("" as never))?.state).toBe("Critical");
    expect(state.storedLayout).toBeNull();
  });

  it("keeps every Rack_Slot under non-structural change (Req 3.12)", () => {
    const first = refreshed(worldOf(), [host("h1"), host("h2"), vm("v1", "h1"), vm("v2", "h1")]);
    const second = refreshed(first, [
      host("h1"),
      host("h2"),
      vm("v1", "h2", { status: "warning" }),
      vm("v2"),
    ]);
    expect(slotsOf(second)).toEqual(slotsOf(first));
    expect(second.health.items.get(key("v1"))?.state).toBe("Degraded");
    // Mapping again with nothing changed keeps the Layout.
    expect(recompute(second, NOW).layout).toEqual(second.layout);
  });

  it("uses the stored Layout as the Previous_Layout until a full refresh is applied (Req 3.19)", () => {
    const earlier = refreshed(worldOf(), [vm("v2")]);
    const restarted = createWorldState({
      connectionId: CONNECTION,
      settings: earlier.settings,
      capabilitySet: [],
      refreshInterval: REFRESH_INTERVAL,
      storedLayout: earlier.layout,
    });
    // A step before the first full refresh keeps the stored Layout.
    const idle = recompute(restarted, NOW);
    expect(idle.storedLayout).toEqual(earlier.layout);
    expect(idle.layout).toEqual({ dataHalls: [] });

    const after = refreshed(idle, [vm("v1"), vm("v2")]);
    expect(slotsOf(after).get(key("v2"))).toBe(slotsOf(earlier).get(key("v2")));
    expect(after.storedLayout).toBeNull();
    // Without the stored Layout, v1 would come first in key order.
    const fresh = refreshed(worldOf(), [vm("v1"), vm("v2")]);
    expect(slotsOf(fresh).get(key("v2"))).not.toBe(slotsOf(earlier).get(key("v2")));
  });

  it("passes the hostsAbsent flag to the Layout_Mapper (Req 3.35)", () => {
    const withHosts = refreshed(worldOf(), [host("h1"), vm("v1", "h1")]);
    const noHosts = refreshed(withHosts, [vm("v1")], true);
    expect(rackKindsOf(noHosts)).toEqual([COMPUTE_KINDS.vmRack]);
    expect(slotsOf(noHosts).get(key("v1"))).toBe(slotsOf(withHosts).get(key("v1")));
  });

  it("handles a Cloud_Connection without Hosts or VMs (design choice 15)", () => {
    const state = recompute(
      {
        ...worldOf(),
        inventory: { ...inventoryOf([]), regions: [{ name: "region-1" }] },
        fullRefreshApplied: true,
      },
      NOW,
    );
    expect(state.layout.dataHalls).toHaveLength(1);
    expect(rackKindsOf(state)).toEqual([]);
    expect(state.health.dataHalls.get(state.layout.dataHalls[0]?.id ?? ("" as never))?.state).toBe(
      "Healthy",
    );
  });

  it("records the unmatched Health_Signals among the recorded problems (Req 4.10)", () => {
    const state = refreshed(worldOf(), [vm("v1", undefined, { status: "bogus" })]);
    expect(state.health.items.get(key("v1"))?.state).toBe("Unknown");
    expect(recordedProblems(state)).toEqual([
      expect.objectContaining({ kind: "unmatched-health-signals", itemKey: key("v1") }),
    ]);
  });
});
