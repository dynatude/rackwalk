// Unit tests of the cascading removal (tasks.md, task 9.2; design.md, "State_Sync"; design
// choice 14; Req 5.7).
import { hostKeyOf, type Inventory, type ItemKey, isVm } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  ck,
  DEPENDENCY,
  ek,
  HOSTING,
  hallInventory,
  inventoryOf,
  lk,
  vm,
  worldOf,
} from "../../test/support/sync-hall.js";
import { cascadeRemove, removeFromState } from "./cascade.js";
import { buildReverseIndex, holdersNaming, relationshipsNaming, vmsOfHost } from "./world-state.js";

function remove(inventory: Inventory, ...keys: ItemKey[]) {
  return cascadeRemove(inventory, buildReverseIndex(inventory), keys);
}

function keysIn(inventory: Inventory): ItemKey[] {
  return [
    ...inventory.entities.map(({ key }) => key),
    ...inventory.components.map(({ key }) => key),
    ...inventory.links.map(({ key }) => key),
  ];
}

function entityOf(inventory: Inventory, key: ItemKey) {
  const found = inventory.entities.find((entity) => entity.key === key);
  if (found === undefined) {
    throw new Error(`no entity ${key}`);
  }
  return found;
}

describe("cascadeRemove", () => {
  it("leaves the VMs of a removed Host without a Hosting_Association (Req 5.7)", () => {
    const inventory = hallInventory();
    const removal = remove(inventory, ek("h1"));

    expect(removal.removed).toEqual([ck("p1"), ek("h1"), lk("c1")].sort());
    const v1 = entityOf(removal.inventory, ek("v1"));
    const v2 = entityOf(removal.inventory, ek("v2"));
    const v3 = entityOf(removal.inventory, ek("v3"));
    expect(isVm(v1) && hostKeyOf(v1)).toBeUndefined();
    expect(v1.pairAssociations).toEqual({ [DEPENDENCY]: [ek("a1")] });
    expect(v2.pairAssociations).toBeUndefined();
    expect(isVm(v3) && hostKeyOf(v3)).toBe(ek("h2"));
    expect(removal.changedHolders).toEqual([ek("v1"), ek("v2")].sort());

    expect(vmsOfHost(removal.reverseIndex, ek("h1"))).toEqual([]);
    expect(removal.reverseIndex.has(ek("h1"))).toBe(false);
    expect(removal.reverseIndex).toEqual(buildReverseIndex(removal.inventory));
  });

  it("removes a Component with its Links and memberships and keeps its entity", () => {
    const inventory = hallInventory();
    const removal = remove(inventory, ck("p1"));

    expect(removal.removed).toEqual([ck("p1"), lk("c1")].sort());
    expect(keysIn(removal.inventory)).toContain(ek("h1"));
    expect(keysIn(removal.inventory)).toContain(ck("p2"));
    // The memberships of the other members of s1 stay.
    const members = [...removal.inventory.components, ...removal.inventory.links]
      .filter(({ groupEntities }) => groupEntities?.includes(ek("s1")))
      .map(({ key }) => key)
      .sort();
    expect(members).toEqual([ck("i1"), ck("p3")].sort());
    expect(removal.reverseIndex).toEqual(buildReverseIndex(removal.inventory));
  });

  it("removes the Components of a removed entity and, through them, their Links", () => {
    const removal = remove(hallInventory(), ek("a1"));

    expect(removal.removed).toEqual([ek("a1"), ck("p2"), lk("c1")].sort());
    expect(removal.inventory.links).toEqual([]);
    expect(removal.inventory.components.map(({ key }) => key)).not.toContain(ck("p2"));
  });

  it("removes the pair relationships whose holder lies in another Data_Hall (Req 5.7, 8.21)", () => {
    const inventory = hallInventory();
    expect(holdersNaming(buildReverseIndex(inventory), ek("a1"))).toEqual(
      [ek("v1"), ek("v4")].sort(),
    );

    const removal = remove(inventory, ek("a1"));
    const v4 = entityOf(removal.inventory, ek("v4"));
    expect(v4.region).toBe("region-2");
    expect(v4.pairAssociations).toEqual({ [HOSTING]: [ek("h3")], [DEPENDENCY]: [ek("h3")] });
    expect(relationshipsNaming(removal.reverseIndex, ek("a1"))).toEqual([]);
    expect(removal.reverseIndex).toEqual(buildReverseIndex(removal.inventory));
  });

  it("takes the relationships that a removed holder holds out of the reverse index", () => {
    const removal = remove(hallInventory(), ek("v4"));

    expect(holdersNaming(removal.reverseIndex, ek("a1"))).toEqual([ek("v1")]);
    expect(holdersNaming(removal.reverseIndex, ek("h3"))).toEqual([]);
    expect(entityOf(removal.inventory, ek("h3")).key).toBe(ek("h3"));
    expect(removal.reverseIndex).toEqual(buildReverseIndex(removal.inventory));
  });

  it("removes the memberships in a removed Group_Entity in the shape normalization gives", () => {
    const removal = remove(hallInventory(), ek("s1"));

    expect(removal.removed).toEqual([ek("s1")]);
    for (const component of removal.inventory.components) {
      expect(component.groupEntities).toEqual([]);
    }
    for (const link of removal.inventory.links) {
      expect(link).not.toHaveProperty("groupEntities");
    }
  });

  it("removes several Hall_Items in one step, also where one depends on another", () => {
    const removal = remove(hallInventory(), ek("h1"), ck("p1"), ek("h3"));

    expect(removal.removed).toEqual([ck("p1"), ek("h1"), ek("h3"), lk("c1")].sort());
    const v4 = entityOf(removal.inventory, ek("v4"));
    expect(v4.pairAssociations).toEqual({ [DEPENDENCY]: [ek("a1")] });
    expect(removal.reverseIndex).toEqual(buildReverseIndex(removal.inventory));
  });

  it("deletes a requested key that the Inventory does not hold from every holder's set", () => {
    const inventory = inventoryOf([vm("v1", "h9"), vm("v2", "h8")]);
    const removal = remove(inventory, ek("h9"));

    expect(removal.removed).toEqual([]);
    expect(entityOf(removal.inventory, ek("v1")).pairAssociations).toBeUndefined();
    // A key that is not removed stays named, although the Inventory does not hold its item.
    expect(entityOf(removal.inventory, ek("v2")).pairAssociations).toEqual({
      [HOSTING]: [ek("h8")],
    });
    expect(removal.reverseIndex).toEqual(buildReverseIndex(removal.inventory));
  });

  it("returns its inputs where nothing is removed and changes no input", () => {
    const inventory = hallInventory();
    const index = buildReverseIndex(inventory);
    const copy = structuredClone(inventory);

    const none = cascadeRemove(inventory, index, [ek("nothing-names-it")]);
    expect(none.inventory).toBe(inventory);
    expect(none.reverseIndex).toBe(index);

    cascadeRemove(inventory, index, [ek("h1"), ek("s1"), ek("a1")]);
    expect(inventory).toEqual(copy);
    expect(index).toEqual(buildReverseIndex(copy));
  });
});

describe("removeFromState", () => {
  it("replaces the Inventory and the reverse index and keeps the provider orders", () => {
    const inventory = hallInventory();
    const order = { basis: "sequence", value: 7 } as const;
    const state = {
      ...worldOf(),
      inventory,
      reverseIndex: buildReverseIndex(inventory),
      lastApplied: new Map<ItemKey, typeof order>([[ek("h1"), order]]),
    };

    const next = removeFromState(state, [ek("h1")]);
    expect(keysIn(next.inventory)).not.toContain(ek("h1"));
    expect(next.reverseIndex).toEqual(buildReverseIndex(next.inventory));
    expect(next.lastApplied.get(ek("h1"))).toEqual(order);
    expect(removeFromState(state, [])).toBe(state);
  });
});
