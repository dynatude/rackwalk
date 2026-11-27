// Feature: hall-model, Property 7: Key uniqueness and stability.
// For all sets of Inventories drawn from several Cloud_Connections, the keys derived for Hosts,
// VMs, Extension entities, Components, and Links are pairwise distinct, and re-deriving the key of
// the same item under the same Cloud_Connection identifier and provider identifier yields the
// same key. The same holds for the DataHallIds of the Regions of those Inventories, which keys.ts
// derives with the same encoding.
//
// **Validates: Requirements 2.7**
//
// The Inventories are built from (Cloud_Connection identifier, provider identifier) pairs, with
// what Inventory normalization guarantees: each Cloud_Connection identifier names one
// Cloud_Connection, and each provider identifier names one item of its Cloud_Connection, whatever
// the item's class. The pairs are drawn so that plain joining with `:` or a faulty encoding of `%`
// and `:` in the Cloud_Connection identifier would map two of them to the same key.
import type { ConnectionId, ItemKey, ProviderId } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { componentKey, dataHallId, entityKey, linkKey } from "./keys.js";

const ITEM_CLASSES = ["host", "vm", "extension-entity", "component", "link"] as const;
type ItemClass = (typeof ITEM_CLASSES)[number];

interface GeneratedItem {
  readonly itemClass: ItemClass;
  readonly providerId: ProviderId;
}

interface GeneratedInventory {
  readonly connectionId: ConnectionId;
  readonly regionNames: readonly string[];
  readonly items: readonly GeneratedItem[];
}

/** A key or DataHallId together with the two identifiers it was derived from. */
interface Derived {
  readonly key: string;
  readonly connectionId: string;
  readonly second: string;
}

function deriveItemKey(connectionId: ConnectionId, item: GeneratedItem): ItemKey {
  switch (item.itemClass) {
    case "host":
    case "vm":
    case "extension-entity":
      return entityKey(connectionId, item.providerId);
    case "component":
      return componentKey(connectionId, item.providerId);
    case "link":
      return linkKey(connectionId, item.providerId);
  }
}

function deriveAllItemKeys(inventories: readonly GeneratedInventory[]): Derived[] {
  return inventories.flatMap(({ connectionId, items }) =>
    items.map((item) => ({
      key: deriveItemKey(connectionId, item),
      connectionId,
      second: item.providerId,
    })),
  );
}

function deriveAllDataHallIds(inventories: readonly GeneratedInventory[]): Derived[] {
  return inventories.flatMap(({ connectionId, regionNames }) =>
    regionNames.map((regionName) => ({
      key: dataHallId(connectionId, regionName),
      connectionId,
      second: regionName,
    })),
  );
}

/**
 * Derives every key again, Cloud_Connection by Cloud_Connection and item by item in the reverse
 * order, after all keys were derived once, and returns the keys in the original order. A
 * derivation that depended on call order or kept state between calls would give other keys.
 */
function rederiveInReverse(
  inventories: readonly GeneratedInventory[],
  derive: (inventory: GeneratedInventory) => string[],
): string[] {
  return inventories
    .toReversed()
    .flatMap((inventory) => derive(inventory).toReversed())
    .toReversed();
}

function expectPairwiseDistinct(what: string, derived: readonly Derived[]): void {
  const earlierWithKey = new Map<string, Derived>();
  for (const entry of derived) {
    expect(
      earlierWithKey.get(entry.key),
      `${what} ${JSON.stringify(entry.key)} derived from ${JSON.stringify([entry.connectionId, entry.second])} and from the received pair`,
    ).toBeUndefined();
    earlierWithKey.set(entry.key, entry);
  }
}

// Generators.

/**
 * Pieces of identifiers: `:` and `%`, their encoded forms `%3A` and `%25`, the tails `3A` and
 * `25` that join a `%` into an encoded form, and plain and blank text.
 */
const PIECES = [":", "%", "%3A", "%25", "3A", "25", "a", "b", " "] as const;

/** Text joined from up to four pieces, the empty string included. */
const piecedText = fc
  .array(fc.constantFrom(...PIECES), { maxLength: 4 })
  .map((pieces) => pieces.join(""));

/** Mostly pieced text, sometimes any text. */
const anyText = fc.oneof(
  { arbitrary: piecedText, weight: 4 },
  { arbitrary: fc.string({ unit: "binary", maxLength: 6 }), weight: 1 },
);

type Pair = readonly [connectionId: string, second: string];

/** Every split of `joined` at one `:`; plain joining with `:` maps all of them to `joined`. */
function splitsAtEachColon(joined: string): Pair[] {
  const splits: Pair[] = [];
  for (let at = joined.indexOf(":"); at !== -1; at = joined.indexOf(":", at + 1)) {
    splits.push([joined.slice(0, at), joined.slice(at + 1)]);
  }
  return splits;
}

/**
 * The Cloud_Connection identifier and the identifiers that a faulty encoding would confuse with
 * it: each `:` written as `%3A`, each `%` written as `%25`, and the reverse of both. An encoding
 * of `:` alone, or of `:` before `%`, maps two of these to the same text.
 */
function encodingLookalikes(connectionId: string): string[] {
  return [
    connectionId,
    connectionId.replaceAll(":", "%3A"),
    connectionId.replaceAll("%", "%25"),
    connectionId.replaceAll("%3A", ":"),
    connectionId.replaceAll("%25", "%"),
  ];
}

/**
 * One family of (Cloud_Connection identifier, second part) pairs: an independent pair, the splits
 * of one text at each `:`, or one second part under a Cloud_Connection identifier and its
 * encoding lookalikes.
 */
const pairFamily: fc.Arbitrary<Pair[]> = fc.oneof(
  fc.tuple(anyText, anyText).map((pair): Pair[] => [pair]),
  fc.tuple(piecedText, piecedText).map(([head, tail]) => splitsAtEachColon(`${head}:${tail}`)),
  fc
    .tuple(piecedText, anyText)
    .map(([connectionId, second]) =>
      encodingLookalikes(connectionId).map((lookalike): Pair => [lookalike, second]),
    ),
);

const pairs = fc.array(pairFamily, { maxLength: 8 }).map((families) => families.flat());

/**
 * Groups the pairs into one Inventory per Cloud_Connection identifier. A provider identifier that
 * repeats within a Cloud_Connection names one item, as Inventory normalization guarantees, and a
 * Region name that repeats within a Cloud_Connection names one Region. The classes are dealt to
 * the items in turn.
 */
function toInventories(
  itemPairs: readonly Pair[],
  regionPairs: readonly Pair[],
  classes: readonly ItemClass[],
): GeneratedInventory[] {
  type Grouped = { regionNames: Set<string>; items: Map<ProviderId, ItemClass> };
  const byConnection = new Map<string, Grouped>();
  const inventoryOf = (connectionId: string): Grouped => {
    let inventory = byConnection.get(connectionId);
    if (inventory === undefined) {
      inventory = { regionNames: new Set(), items: new Map() };
      byConnection.set(connectionId, inventory);
    }
    return inventory;
  };
  for (const [index, [connectionId, providerId]] of itemPairs.entries()) {
    const { items } = inventoryOf(connectionId);
    if (!items.has(providerId)) {
      items.set(providerId, classes[index % classes.length] ?? "host");
    }
  }
  for (const [connectionId, regionName] of regionPairs) {
    inventoryOf(connectionId).regionNames.add(regionName);
  }
  return [...byConnection].map(([connectionId, { regionNames, items }]) => ({
    connectionId: connectionId as ConnectionId,
    regionNames: [...regionNames],
    items: [...items].map(([providerId, itemClass]) => ({ itemClass, providerId })),
  }));
}

const arbInventories = fc
  .record({
    itemPairs: pairs,
    regionPairs: pairs,
    classes: fc.array(fc.constantFrom(...ITEM_CLASSES), {
      minLength: 1,
      maxLength: ITEM_CLASSES.length,
    }),
  })
  .map(({ itemPairs, regionPairs, classes }) => toInventories(itemPairs, regionPairs, classes));

describe("Feature: hall-model, Property 7: Key uniqueness and stability", () => {
  it("derives pairwise distinct keys for the items of several Cloud_Connections, and the same key again for the same identifiers", () => {
    fc.assert(
      fc.property(arbInventories, (inventories) => {
        const itemKeys = deriveAllItemKeys(inventories);
        expectPairwiseDistinct("item key", itemKeys);
        expect(
          rederiveInReverse(inventories, ({ connectionId, items }) =>
            items.map((item) => deriveItemKey(connectionId, item)),
          ),
        ).toEqual(itemKeys.map(({ key }) => key));

        const hallIds = deriveAllDataHallIds(inventories);
        expectPairwiseDistinct("DataHallId", hallIds);
        expect(
          rederiveInReverse(inventories, ({ connectionId, regionNames }) =>
            regionNames.map((regionName) => dataHallId(connectionId, regionName)),
          ),
        ).toEqual(hallIds.map(({ key }) => key));
      }),
      { numRuns: 300 },
    );
  });
});
