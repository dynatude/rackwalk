// Unit tests of the full-refresh reducer (tasks.md, task 9.2; design.md, "State_Sync"; design
// choices 5, 14, 15, and 17; Req 3.35, 5.1, 5.6, 5.7).
import {
  ACTIVITY_FEATURES,
  COMPUTE_KINDS,
  type ConnectionId,
  type FieldValues,
  hostKeyOf,
  type IncompleteData,
  type Inventory,
  type ItemKey,
  isVm,
  type KindName,
  type ProviderOrder,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbChangeEventSequence } from "../../test/support/arb/change-events.js";
import { FIXTURE_KINDS } from "../../test/support/fixture-extension.js";
import {
  CONNECTION,
  ck,
  ek,
  entity,
  hallComponents,
  hallEntities,
  hallInventory,
  hallLinks,
  host,
  inventoryOf,
  lk,
  NOW,
  vm,
  worldOf,
} from "../../test/support/sync-hall.js";
import type { StructureProblem } from "../inventory/normalize.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { applyRefresh } from "./apply-refresh.js";
import { buildReverseIndex, createWorldState, vmsOfHost, type WorldState } from "./world-state.js";

const ORDER_1: ProviderOrder = { basis: "sequence", value: 10 };
const ORDER_2: ProviderOrder = { basis: "sequence", value: 20 };

function rackKindsOf(state: WorldState): KindName[] {
  return state.layout.dataHalls.flatMap((hall) =>
    hall.rows.flatMap((row) => row.racks.map((rack) => rack.rackKind)),
  );
}

function keysIn(inventory: Inventory): ItemKey[] {
  return [
    ...inventory.entities.map(({ key }) => key),
    ...inventory.components.map(({ key }) => key),
    ...inventory.links.map(({ key }) => key),
  ];
}

function first(): WorldState {
  return applyRefresh(worldOf(), { inventory: hallInventory(), order: ORDER_1 }, NOW);
}

describe("applyRefresh", () => {
  it("takes the reported items, their relationships, and their provider order (Req 5.1)", () => {
    const state = first();

    expect(state.fullRefreshApplied).toBe(true);
    expect(state.inventory).toEqual(hallInventory());
    expect(state.reverseIndex).toEqual(buildReverseIndex(state.inventory));
    expect(vmsOfHost(state.reverseIndex, ek("h1"))).toEqual([ek("v1"), ek("v2")].sort());
    expect([...state.lastApplied.keys()].sort()).toEqual(keysIn(state.inventory).sort());
    for (const order of state.lastApplied.values()) {
      expect(order).toEqual(ORDER_1);
    }
    // recompute ran: the Layout and the Health_States follow from the Inventory.
    expect(state.layout.dataHalls).toHaveLength(2);
    expect(state.health.items.get(ek("h1"))?.state).toBe("Healthy");
    expect(state.storedLayout).toBeNull();
  });

  it("replaces fields and each holder's relationships whole (Req 5.6)", () => {
    const state = first();
    const entities = hallEntities().map((item) => {
      if (item.key === ek("v2")) {
        // v2 moves to h2.
        return vm("v2", "h2");
      }
      if (item.key === ek("v1")) {
        // v1 no longer names a1, and its fields change.
        const moved = vm("v1", "h1");
        return { ...moved, fields: { ...moved.fields, powerState: "Stopped" } };
      }
      return item;
    });
    const next = applyRefresh(
      state,
      { inventory: inventoryOf(entities, hallComponents(), hallLinks()), order: ORDER_2 },
      NOW,
    );

    const v1 = next.inventory.entities.find(({ key }) => key === ek("v1"));
    const v2 = next.inventory.entities.find(({ key }) => key === ek("v2"));
    expect(v1?.fields.powerState).toBe("Stopped");
    expect(v1?.pairAssociations).toEqual({ [COMPUTE_KINDS.hostingAssociation]: [ek("h1")] });
    expect(v2 !== undefined && isVm(v2) && hostKeyOf(v2)).toBe(ek("h2"));
    expect(vmsOfHost(next.reverseIndex, ek("h1"))).toEqual([ek("v1")]);
    expect(vmsOfHost(next.reverseIndex, ek("h2"))).toEqual([ek("v2"), ek("v3")].sort());
    expect(next.reverseIndex).toEqual(buildReverseIndex(next.inventory));
    // The Rack_Slots of the VMs stay (Req 3.12): only the Hosting_Association changed.
    expect(next.layout).toEqual(state.layout);
  });

  it("removes what the refresh no longer reports and keeps its provider order (Req 5.7)", () => {
    const state = first();
    // A normalized refresh without h1: its Component and Link are gone, and its VMs name no Host.
    const entities = hallEntities()
      .filter(({ key }) => key !== ek("h1"))
      .map((item) =>
        item.key === ek("v1")
          ? vm("v1", undefined, { dependsOn: ["a1"] })
          : item.key === ek("v2")
            ? vm("v2", undefined)
            : item,
      );
    const components = hallComponents().filter(({ key }) => key !== ck("p1"));
    const reported = inventoryOf(entities, components, []);
    const next = applyRefresh(state, { inventory: reported, order: ORDER_2 }, NOW);

    expect(next.inventory).toEqual(reported);
    expect(vmsOfHost(next.reverseIndex, ek("h1"))).toEqual([]);
    expect(next.reverseIndex).toEqual(buildReverseIndex(next.inventory));
    for (const gone of [ek("h1"), ck("p1"), lk("c1")]) {
      expect(next.lastApplied.get(gone)).toEqual(ORDER_2);
    }
  });

  it("removes through the cascade what a refresh still names of a removed item", () => {
    const state = first();
    // A caller-built refresh without h1 whose VMs still name h1 and whose c1 still uses p1.
    const entities = hallEntities().filter(({ key }) => key !== ek("h1"));
    const components = hallComponents().filter(({ key }) => key !== ck("p1"));
    const next = applyRefresh(
      state,
      { inventory: inventoryOf(entities, components, hallLinks()), order: ORDER_2 },
      NOW,
    );

    const v1 = next.inventory.entities.find(({ key }) => key === ek("v1"));
    const v2 = next.inventory.entities.find(({ key }) => key === ek("v2"));
    expect(v1 !== undefined && isVm(v1) && hostKeyOf(v1)).toBeUndefined();
    expect(v2?.pairAssociations).toBeUndefined();
    expect(next.inventory.links).toEqual([]);
    expect(next.reverseIndex).toEqual(buildReverseIndex(next.inventory));
  });

  it("sets hostsAbsent while a full refresh reports no Host and clears it again (Req 3.35)", () => {
    const state = first();
    expect(state.hostsAbsent).toBe(false);
    expect(rackKindsOf(state)).toContain(COMPUTE_KINDS.hostRack);

    const withoutHosts = inventoryOf([
      vm("v1", undefined),
      vm("v4", undefined, { region: "region-2" }),
      entity(FIXTURE_KINDS.appliance, "a1"),
    ]);
    const absent = applyRefresh(state, { inventory: withoutHosts, order: ORDER_2 }, NOW);
    expect(absent.hostsAbsent).toBe(true);
    expect(rackKindsOf(absent)).not.toContain(COMPUTE_KINDS.hostRack);
    expect(rackKindsOf(absent)).toContain(COMPUTE_KINDS.vmRack);

    const back = applyRefresh(
      absent,
      {
        inventory: inventoryOf([host("h1"), vm("v1", "h1")]),
        order: { basis: "sequence", value: 30 },
      },
      NOW,
    );
    expect(back.hostsAbsent).toBe(false);
    expect(rackKindsOf(back)).toContain(COMPUTE_KINDS.hostRack);
  });

  it("needs no flag for a refresh without VMs (design choice 15)", () => {
    const next = applyRefresh(
      worldOf(),
      {
        inventory: inventoryOf([host("h1"), entity(FIXTURE_KINDS.appliance, "a1")]),
        order: ORDER_1,
      },
      NOW,
    );
    expect(next.hostsAbsent).toBe(false);
    expect(next.inventory.entities.some(isVm)).toBe(false);
    expect(rackKindsOf(next)).toContain(COMPUTE_KINDS.hostRack);
  });

  it("replaces the recorded problems of the full refresh before (design choice 17)", () => {
    const problem: IncompleteData = {
      kind: "incomplete-data",
      connectionId: CONNECTION,
      problem: "the list of resources is incomplete",
      region: "region-1",
    };
    const structure: StructureProblem = {
      kind: "link-skipped",
      connectionId: CONNECTION,
      problem: "the Link names an absent Component",
      linkKey: lk("c9"),
      linkKind: FIXTURE_KINDS.cable,
      endpoints: [ck("p1"), ck("p9")],
      reason: "component-absent",
    };
    const withProblems = applyRefresh(
      worldOf(),
      {
        inventory: hallInventory(),
        order: ORDER_1,
        problems: [structure],
        incompleteData: [problem],
      },
      NOW,
    );
    expect(withProblems.problems.structure).toEqual([structure]);
    expect(withProblems.problems.incompleteData).toEqual([problem]);

    const without = applyRefresh(withProblems, { inventory: hallInventory(), order: ORDER_2 }, NOW);
    expect(without.problems.structure).toEqual([]);
    expect(without.problems.incompleteData).toEqual([]);
  });

  it("keeps the held Activity_Values while the activity reads own them (hall-polish Req 26.11)", () => {
    const withActivity = (state: WorldState, on: boolean): WorldState => ({
      ...state,
      capabilitySet: on ? [ACTIVITY_FEATURES.vmActivity] : [],
    });
    const withFields = (fields: FieldValues): Inventory =>
      inventoryOf(
        hallEntities().map((item) =>
          item.key === ek("h1") ? { ...item, fields: { ...item.fields, ...fields } } : item,
        ),
        hallComponents(),
        hallLinks(),
      );
    const h1 = (state: WorldState) =>
      state.inventory.entities.find(({ key }) => key === ek("h1"))?.fields;

    // A field that the state does not hold yet takes the value of the full read.
    const start = applyRefresh(
      withActivity(worldOf(), true),
      { inventory: withFields({ cpuUtilization: 47 }), order: ORDER_1 },
      NOW,
    );
    expect(h1(start)).toEqual({ cpuUtilization: 47 });

    // The activity path set 40 and 70; a later full read reports other values and keeps them.
    const read: WorldState = {
      ...start,
      inventory: withFields({ cpuUtilization: 40, memoryUtilization: 70 }),
    };
    const kept = applyRefresh(
      read,
      { inventory: withFields({ cpuUtilization: 63, maintenanceMode: true }), order: ORDER_2 },
      NOW,
    );
    expect(h1(kept)).toEqual({ cpuUtilization: 40, memoryUtilization: 70, maintenanceMode: true });

    // Without an activity feature, the full read owns every field.
    const replaced = applyRefresh(
      withActivity(read, false),
      { inventory: withFields({ cpuUtilization: 63 }), order: ORDER_2 },
      NOW,
    );
    expect(h1(replaced)).toEqual({ cpuUtilization: 63 });
  });

  it("rejects a refresh of another Cloud_Connection and changes no input", () => {
    const state = worldOf();
    expect(() =>
      applyRefresh(
        state,
        {
          inventory: { ...hallInventory(), connectionId: "other" as ConnectionId },
          order: ORDER_1,
        },
        NOW,
      ),
    ).toThrow(/other/);

    const inventory = hallInventory();
    const copy = structuredClone(inventory);
    const before = first();
    applyRefresh(before, { inventory, order: ORDER_2 }, NOW);
    expect(inventory).toEqual(copy);
    expect(before.reverseIndex).toEqual(buildReverseIndex(before.inventory));
  });

  it("replaces a generated initial Inventory with the generated final one", () => {
    const cases = fc.sample(arbChangeEventSequence(), { seed: 9_2, numRuns: 12 });
    for (const sequence of cases) {
      const state = createWorldState({
        connectionId: sequence.connectionId,
        settings: {
          registry: sequence.registry,
          layoutOptions: resolveLayoutOptions({
            registry: sequence.registry,
            config: {},
            layoutDefinition: null,
          }),
          layoutDefinitions: [],
          configuredRules: [],
        },
        capabilitySet: sequence.capabilitySet,
        refreshInterval: 30_000,
      });
      const order = (value: number): ProviderOrder => ({ basis: sequence.orderBasis, value });
      const initial = applyRefresh(
        state,
        { inventory: sequence.initial, order: order(sequence.baselineOrder) },
        NOW,
      );
      expect(initial.reverseIndex).toEqual(buildReverseIndex(initial.inventory));

      const final = applyRefresh(
        initial,
        { inventory: sequence.final, order: order(sequence.baselineOrder + 1_000) },
        NOW,
      );
      expect(final.inventory).toEqual(sequence.final);
      expect(final.reverseIndex).toEqual(buildReverseIndex(final.inventory));
      expect(final.hostsAbsent).toBe(
        !sequence.final.entities.some(({ kind }) => kind === COMPUTE_KINDS.host),
      );
    }
  });
});
