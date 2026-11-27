// Feature: hall-model, Property 17: Layout persistence round trip.
// For all Layouts, serializing a Data_Hall's Layout to durable storage and reading it back yields a
// Layout equal to the original, and a Data_Hall with no stored Layout is mapped as if the
// Previous_Layout were empty.
//
// **Validates: Requirements 3.18, 3.19, 3.20**
//
// (tasks.md, task 12.2; design.md, "Durable storage (SQLite)".) Every case opens its own
// `SqliteStorage` over an in-memory SQLite database and closes it at the end.
//
// 1. Round trip (Req 3.18). The test saves the Data_Halls of many Layouts in a random order, with
//    some saved again and some loads in between, and checks after each load that the storage reports
//    no problem and holds exactly the most recently saved Layout of each Data_Hall, equal to it by
//    `toStrictEqual`. The Layouts come from three sources:
//    - one to three Cloud_Connections of `arbInventory`, each mapped by `mapLayout` with an empty
//      Previous_Layout and then again with that Layout and other layout options;
//    - one Cloud_Connection of `arbLayoutInput`: the Layouts of its history, from earlier mappings or
//      hand-built, and the Layout of the current mapping, which can carry a Layout_Definition;
//    - hand-built Data_Halls with the shapes a JSON round trip could break: Data_Halls without Rows,
//      Rows without Racks, Racks without Equipment, Rows of no Availability_Zone (null) and of the
//      empty Availability_Zone name, the empty Region name, positions with gaps and far past the
//      others, and identifiers, Region names, Availability_Zones, provider identifiers, and kind
//      names that hold quotes, backslashes, control characters, U+0000, U+2028, U+FEFF, `%`, `:`, `/`,
//      and characters outside the BMP. These Data_Halls draw their Cloud_Connection and Region
//      from a small pool at times, so that two of them share a Data_Hall and one overwrites the other.
//    Saving Layouts of a Cloud_Connection out of order is as valid as in order: the storage keeps the
//    Layout saved last, whichever it is.
// 2. No stored Layout (Req 3.19, 3.20). Over the inputs of `arbLayoutInput`, the test saves some of
//    the Data_Halls of the Previous_Layout, and copies of some of them under another
//    Cloud_Connection, and reloads. `storedLayoutOf` for the input's Cloud_Connection must give
//    exactly the saved Data_Halls of that Cloud_Connection, and mapping with it must give the same
//    result as mapping with those Data_Halls in memory (Req 3.19). Each Data_Hall of the result whose
//    Layout was not saved must equal the same Data_Hall mapped with an empty Previous_Layout
//    (Req 3.20); a Cloud_Connection with nothing saved gets the empty Previous_Layout.
//
// Choices where the requirements leave the test a choice:
// - The strings are well-formed UTF-16. A string with a lone surrogate cannot be stored as SQLite
//   text without loss, and no provider reports one: identifiers and names arrive as UTF-8 JSON.
// - No number of a valid Layout is 0 or negative: Row and Rack positions, Rack_Slots, slot counts,
//   and slot spans all count from 1 (contract `layout.ts`). The hand-built Data_Halls hold the
//   smallest value, 1, and values far past the others.
import {
  COMPUTE_KINDS,
  type ConnectionId,
  type DataHall,
  type DataHallId,
  type EntityKey,
  type EquipmentPlacement,
  type Inventory,
  type KindName,
  type ProviderId,
  type Rack,
  type Row,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbInventory, arbInventoryRegistry } from "../../test/support/arb/inventory.js";
import {
  arbLayoutInput,
  arbLayoutOptions,
  emptyLayout,
  type LayoutInputCase,
} from "../../test/support/arb/layout.js";
import { dataHallId, entityKey, rackId, rowId } from "../core/keys.js";
import { type MapLayoutInput, mapLayout } from "../layout/map-layout.js";
import { SqliteStorage } from "./sqlite-storage.js";
import { storedLayoutOf } from "./storage.js";

const NUM_RUNS = 150;

/**
 * Each case maps up to about eight Layouts; `npm test` runs every test file in parallel, past
 * Vitest's default of 5 seconds.
 */
const TEST_TIMEOUT_MS = 120_000;

function hasHost(inventory: Inventory): boolean {
  return inventory.entities.some(({ kind }) => kind === COMPUTE_KINDS.host);
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function byId(halls: readonly DataHall[]): DataHall[] {
  return [...halls].sort((a, b) => compareCodeUnits(a.id, b.id));
}

/** Whether two Layouts differ; both come from the same builders, so key order matches. */
function differ(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) !== JSON.stringify(b);
}

/** The first Data_Hall of each identifier, as `mapLayout` reads a Previous_Layout. */
function firstOfEachId(halls: readonly DataHall[]): DataHall[] {
  const seen = new Set<DataHallId>();
  return halls.filter(({ id }) => {
    if (seen.has(id)) {
      return false;
    }
    seen.add(id);
    return true;
  });
}

// ---------------------------------------------------------------------------------------------
// Layouts from the Layout_Mapper
// ---------------------------------------------------------------------------------------------

/** The Data_Halls of one to three Cloud_Connections, each mapped twice. */
const arbConnectionsHalls: fc.Arbitrary<DataHall[]> = arbInventoryRegistry.chain((registry) =>
  arbInventory({ registry, minConnections: 1, maxConnections: 3 }).chain(({ inventories }) =>
    fc
      .tuple(
        ...inventories.map((inventory) =>
          fc
            .tuple(arbLayoutOptions(registry), arbLayoutOptions(registry), fc.boolean())
            .map(([first, second, hostsAbsent]) => {
              const input: MapLayoutInput = {
                inventory,
                layoutDefinition: null,
                previousLayout: emptyLayout(),
                options: first,
                declarations: registry.declarations,
                // Set only while the Inventory holds no Host, as the full-refresh reducer sets it.
                hostsAbsent: hostsAbsent && !hasHost(inventory),
              };
              const earlier = mapLayout(input).layout;
              const later = mapLayout({
                ...input,
                previousLayout: earlier,
                options: second,
              }).layout;
              return [...earlier.dataHalls, ...later.dataHalls];
            }),
        ),
      )
      .map((perConnection) => perConnection.flat()),
  ),
);

/** The input of one mapping, with a Previous_Layout from earlier mappings or hand-built. */
const arbMappingInput: fc.Arbitrary<LayoutInputCase> = arbInventoryRegistry.chain((registry) =>
  fc.oneof(
    { arbitrary: arbLayoutInput({ registry, mapper: mapLayout }), weight: 2 },
    { arbitrary: arbLayoutInput({ registry }), weight: 1 },
  ),
);

/** The Data_Halls of the history of one Cloud_Connection and of its current mapping. */
const arbHistoryHalls: fc.Arbitrary<DataHall[]> = arbMappingInput.map((c) => [
  ...c.previous.history.flatMap(({ layout }) => layout.dataHalls),
  ...mapLayout(c.input).layout.dataHalls,
]);

// ---------------------------------------------------------------------------------------------
// Hand-built Data_Halls with unusual content
// ---------------------------------------------------------------------------------------------

/** Characters that JSON escapes, SQLite text could mangle, or the key encoding treats specially. */
const SPECIAL_UNITS = [
  '"',
  "\\",
  "\n",
  "\r",
  "\t",
  "\u0000",
  "\u001f",
  "\u007f",
  "\u2028",
  "\u2029",
  "\uFEFF",
  " ",
  "%",
  "%3A",
  ":",
  "/",
  "'",
  "{",
  "}",
  "é",
  "日",
  "😀",
  "e\u0301",
] as const;

const arbUnit = fc.oneof(
  { arbitrary: fc.constantFrom(...SPECIAL_UNITS), weight: 2 },
  { arbitrary: fc.string({ unit: "grapheme", minLength: 1, maxLength: 1 }), weight: 1 },
  { arbitrary: fc.string({ unit: "grapheme-ascii", minLength: 1, maxLength: 1 }), weight: 1 },
);

function arbUnusual(minLength: number): fc.Arbitrary<string> {
  return fc.string({ unit: arbUnit, minLength, maxLength: 6 });
}

/** A step from one position to the next: next to it, with a gap, or far past it. */
const arbStep = fc.oneof(
  { arbitrary: fc.constant(1), weight: 3 },
  { arbitrary: fc.integer({ min: 2, max: 4 }), weight: 2 },
  { arbitrary: fc.constant(1_000_000), weight: 1 },
);

const arbKindName: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom<string>(COMPUTE_KINDS.vmRack, COMPUTE_KINDS.vmServer, COMPUTE_KINDS.hostServer),
  arbUnusual(1),
);

const arbPlacementSpec = fc.record({
  providerId: arbUnusual(1),
  equipmentKind: arbKindName,
  span: fc.oneof(fc.constant(1), fc.integer({ min: 2, max: 4 })),
  gap: fc.integer({ min: 0, max: 3 }),
});

const arbRackSpec = fc.record({
  step: fc.oneof(fc.constant(1), fc.integer({ min: 2, max: 10 })),
  rackKind: arbKindName,
  slotCount: fc.oneof(fc.constantFrom(1, 48), fc.integer({ min: 1, max: 48 })),
  placements: fc.array(arbPlacementSpec, { maxLength: 4 }),
});

const arbRowSpec = fc.record({
  step: arbStep,
  availabilityZone: fc.oneof(
    { arbitrary: fc.constant(null), weight: 2 },
    { arbitrary: fc.constant(""), weight: 1 },
    { arbitrary: arbUnusual(1), weight: 2 },
  ),
  racks: fc.array(arbRackSpec, { maxLength: 3 }),
});

/**
 * A Data_Hall built directly. Row and Rack identifiers come from the creation order, and positions
 * step past it, as when Rows and Racks were removed before them. Placements lie in free,
 * consecutive Rack_Slots within the Rack, each entity once, and Racks lie at positions up to 50.
 */
const arbEdgeHall: fc.Arbitrary<DataHall> = fc
  .record({
    connectionId: fc.oneof(fc.constantFrom("c0", "edge", "edge:x", "edge%3A"), arbUnusual(1)),
    regionName: fc.oneof(fc.constantFrom("eu-west-1", ""), arbUnusual(0)),
    rows: fc.array(arbRowSpec, { maxLength: 3 }),
  })
  .map(({ connectionId: rawConnectionId, regionName, rows: rowSpecs }): DataHall => {
    const connectionId = rawConnectionId as ConnectionId;
    const id = dataHallId(connectionId, regionName);
    const placedKeys = new Set<EntityKey>();
    let rowPosition = 0;
    const rows = rowSpecs.map((rowSpec, rowIndex): Row => {
      rowPosition += rowSpec.step;
      const row = rowId(id, rowIndex + 1);
      let rackPosition = 0;
      const racks: Rack[] = [];
      for (const [rackIndex, rackSpec] of rowSpec.racks.entries()) {
        rackPosition += rackSpec.step;
        if (rackPosition > 50) {
          break;
        }
        const placements: EquipmentPlacement[] = [];
        let lastSlot = 0;
        for (const spec of rackSpec.placements) {
          const key = entityKey(connectionId, spec.providerId as ProviderId);
          const firstSlot = lastSlot + 1 + spec.gap;
          if (placedKeys.has(key) || firstSlot + spec.span - 1 > rackSpec.slotCount) {
            continue;
          }
          placedKeys.add(key);
          placements.push({
            entityKey: key,
            equipmentKind: spec.equipmentKind as KindName,
            firstSlot,
            slotSpan: spec.span,
          });
          lastSlot = firstSlot + spec.span - 1;
        }
        racks.push({
          id: rackId(row, rackIndex + 1),
          position: rackPosition,
          rackKind: rackSpec.rackKind as KindName,
          slotCount: rackSpec.slotCount,
          placements,
        });
      }
      return { id: row, position: rowPosition, availabilityZone: rowSpec.availabilityZone, racks };
    });
    return { id, connectionId, regionName, rows };
  });

// ---------------------------------------------------------------------------------------------
// The round-trip cases
// ---------------------------------------------------------------------------------------------

type Op = { readonly kind: "save"; readonly index: number } | { readonly kind: "load" };

/** Every Data_Hall saved once in a random order, some again, and loads in between. */
function arbOps(count: number): fc.Arbitrary<Op[]> {
  const indices = Array.from({ length: count }, (_, index) => index);
  return fc
    .tuple(
      fc.shuffledSubarray(indices, { minLength: count, maxLength: count }),
      fc.array(fc.tuple(fc.nat(), fc.nat()), { maxLength: 4 }),
      fc.array(fc.nat(), { maxLength: 3 }),
    )
    .map(([order, extraSaves, loads]) => {
      const ops: Op[] = order.map((index): Op => ({ kind: "save", index }));
      if (count > 0) {
        for (const [which, at] of extraSaves) {
          ops.splice(at % (ops.length + 1), 0, { kind: "save", index: which % count });
        }
      }
      for (const at of loads) {
        ops.splice(at % (ops.length + 1), 0, { kind: "load" });
      }
      return ops;
    });
}

type HallSource = "connections" | "history" | "edge";

interface RoundTripCase {
  readonly halls: readonly { readonly source: HallSource; readonly hall: DataHall }[];
  readonly ops: readonly Op[];
}

const arbRoundTripCase: fc.Arbitrary<RoundTripCase> = fc
  .record({
    connections: arbConnectionsHalls,
    history: fc.option(arbHistoryHalls, { nil: undefined, freq: 2 }),
    edge: fc.array(arbEdgeHall, { maxLength: 5 }),
  })
  .chain(({ connections, history, edge }) => {
    const halls = [
      ...connections.map((hall) => ({ source: "connections" as const, hall })),
      ...(history ?? []).map((hall) => ({ source: "history" as const, hall })),
      ...edge.map((hall) => ({ source: "edge" as const, hall })),
    ];
    return arbOps(halls.length).map((ops): RoundTripCase => ({ halls, ops }));
  });

/** What the stored Layouts held, so that the test can tell that its edge cases occurred. */
interface RoundTripSeen {
  hallsBySource: Record<HallSource, number>;
  overwrites: number;
  loadsBetweenSaves: number;
  multiConnectionStores: number;
  hallsWithoutRows: number;
  rowsWithoutRacks: number;
  racksWithoutEquipment: number;
  rowsOfNoZone: number;
  rowsOfEmptyZone: number;
  emptyRegionNames: number;
  unusualStrings: number;
  tallEquipment: number;
  farPositions: number;
  placements: number;
}

/** Characters outside printable ASCII, or that JSON escapes. */
const UNUSUAL = /[^\x20-\x7e]|["\\]/;

function countHall(hall: DataHall, source: HallSource, seen: RoundTripSeen): void {
  seen.hallsBySource[source] += 1;
  if (hall.rows.length === 0) seen.hallsWithoutRows += 1;
  if (hall.regionName === "") seen.emptyRegionNames += 1;
  const strings: string[] = [hall.id, hall.connectionId, hall.regionName];
  for (const row of hall.rows) {
    strings.push(row.id);
    if (row.racks.length === 0) seen.rowsWithoutRacks += 1;
    if (row.availabilityZone === null) seen.rowsOfNoZone += 1;
    else {
      if (row.availabilityZone === "") seen.rowsOfEmptyZone += 1;
      strings.push(row.availabilityZone);
    }
    if (row.position >= 1_000_000) seen.farPositions += 1;
    for (const rack of row.racks) {
      strings.push(rack.id, rack.rackKind);
      if (rack.placements.length === 0) seen.racksWithoutEquipment += 1;
      for (const placement of rack.placements) {
        strings.push(placement.entityKey, placement.equipmentKind);
        seen.placements += 1;
        if (placement.slotSpan > 1) seen.tallEquipment += 1;
      }
    }
  }
  if (strings.some((value) => UNUSUAL.test(value))) seen.unusualStrings += 1;
}

/** Loads every stored Layout and checks it against the Layouts saved last. */
function expectStored(storage: SqliteStorage, saved: ReadonlyMap<DataHallId, DataHall>): void {
  const { dataHalls, problems } = storage.loadLayouts();
  expect(problems, "problems of stored rows").toEqual([]);
  expect(
    dataHalls.map(({ id }) => id).sort(compareCodeUnits),
    "the stored Data_Halls, each once",
  ).toEqual([...saved.keys()].sort(compareCodeUnits));
  for (const hall of dataHalls) {
    expect(hall, `the stored Layout of ${JSON.stringify(hall.id)}`).toStrictEqual(
      saved.get(hall.id),
    );
  }
}

function runRoundTrip(c: RoundTripCase, seen: RoundTripSeen): void {
  const storage = SqliteStorage.open(":memory:");
  try {
    const saved = new Map<DataHallId, { readonly source: HallSource; readonly hall: DataHall }>();
    const savedHalls = (): Map<DataHallId, DataHall> =>
      new Map([...saved].map(([id, { hall }]) => [id, hall]));
    for (const [step, op] of c.ops.entries()) {
      if (op.kind === "load") {
        expectStored(storage, savedHalls());
        if (step > 0 && step < c.ops.length - 1) seen.loadsBetweenSaves += 1;
        continue;
      }
      const item = c.halls[op.index];
      if (item === undefined) {
        expect.fail(`no Data_Hall at index ${op.index}`);
      }
      const before = saved.get(item.hall.id);
      if (before !== undefined && differ(before.hall, item.hall)) seen.overwrites += 1;
      storage.saveLayout(item.hall);
      saved.set(item.hall.id, item);
    }
    expectStored(storage, savedHalls());

    for (const { source, hall } of saved.values()) countHall(hall, source, seen);
    if (new Set([...saved.values()].map(({ hall }) => hall.connectionId)).size > 1) {
      seen.multiConnectionStores += 1;
    }
  } finally {
    storage.close();
  }
}

// ---------------------------------------------------------------------------------------------
// The no-stored-Layout cases
// ---------------------------------------------------------------------------------------------

interface NotStoredCase {
  readonly c: LayoutInputCase;
  /** The Data_Halls of the Previous_Layout that the test saves. */
  readonly stored: readonly DataHall[];
  /** The Data_Halls of the Previous_Layout that the test saves under another Cloud_Connection. */
  readonly otherConnection: readonly DataHall[];
}

const arbNotStoredCase: fc.Arbitrary<NotStoredCase> = arbMappingInput.chain((c) => {
  const halls = firstOfEachId(c.input.previousLayout.dataHalls);
  return fc
    .record({ stored: fc.subarray(halls), otherConnection: fc.subarray(halls) })
    .map(({ stored, otherConnection }): NotStoredCase => ({ c, stored, otherConnection }));
});

interface NotStoredSeen {
  /** Data_Halls without a stored Layout that a stored Layout would have mapped differently. */
  notStoredThatMattered: number;
  /** Data_Halls whose stored Layout made the mapping differ from an empty Previous_Layout. */
  storedThatMattered: number;
  notStoredHalls: number;
  storedHalls: number;
  connectionsWithNothingStored: number;
  otherConnectionHalls: number;
}

function runNotStored({ c, stored, otherConnection }: NotStoredCase, seen: NotStoredSeen): void {
  const { input } = c;
  const connectionId = input.inventory.connectionId;
  const other = `${connectionId}-other` as ConnectionId;
  const storage = SqliteStorage.open(":memory:");
  try {
    // The copies under another Cloud_Connection hold this Cloud_Connection's Rows and placements, so
    // that a Previous_Layout that took them would show.
    for (const hall of otherConnection) {
      storage.saveLayout({
        ...hall,
        id: dataHallId(other, hall.regionName),
        connectionId: other,
      });
      seen.otherConnectionHalls += 1;
    }
    for (const hall of stored) {
      storage.saveLayout(hall);
    }
    const loaded = storage.loadLayouts();
    expect(loaded.problems).toEqual([]);

    // The reloaded Previous_Layout holds exactly this Cloud_Connection's stored Data_Halls.
    const previous = storedLayoutOf(loaded, connectionId);
    expect(byId(previous.dataHalls)).toStrictEqual(byId(stored));
    if (stored.length === 0) {
      expect(previous).toStrictEqual(emptyLayout());
      seen.connectionsWithNothingStored += 1;
    }

    // Req 3.19: the reloaded Previous_Layout maps as the saved one does.
    const fromStorage = mapLayout({ ...input, previousLayout: previous });
    expect(fromStorage).toStrictEqual(
      mapLayout({ ...input, previousLayout: { dataHalls: [...stored] } }),
    );

    // Req 3.20: a Data_Hall without a stored Layout maps as with an empty Previous_Layout.
    const fromEmpty = new Map(
      mapLayout({ ...input, previousLayout: emptyLayout() }).layout.dataHalls.map(
        (hall) => [hall.id, hall] as const,
      ),
    );
    const fromFull = new Map(
      mapLayout(input).layout.dataHalls.map((hall) => [hall.id, hall] as const),
    );
    const storedIds = new Set(stored.map(({ id }) => id));
    expect(fromStorage.layout.dataHalls.map(({ id }) => id)).toEqual([...fromEmpty.keys()]);
    for (const hall of fromStorage.layout.dataHalls) {
      const empty = fromEmpty.get(hall.id);
      if (storedIds.has(hall.id)) {
        seen.storedHalls += 1;
        if (differ(hall, empty)) seen.storedThatMattered += 1;
        continue;
      }
      expect(hall, `Data_Hall ${JSON.stringify(hall.id)} without a stored Layout`).toStrictEqual(
        empty,
      );
      seen.notStoredHalls += 1;
      if (differ(fromFull.get(hall.id), empty)) seen.notStoredThatMattered += 1;
    }
  } finally {
    storage.close();
  }
}

// ---------------------------------------------------------------------------------------------
// The properties
// ---------------------------------------------------------------------------------------------

describe("Feature: hall-model, Property 17: Layout persistence round trip", () => {
  it(
    "reads back the Layout saved last for every Data_Hall, equal to the original",
    () => {
      const seen: RoundTripSeen = {
        hallsBySource: { connections: 0, history: 0, edge: 0 },
        overwrites: 0,
        loadsBetweenSaves: 0,
        multiConnectionStores: 0,
        hallsWithoutRows: 0,
        rowsWithoutRacks: 0,
        racksWithoutEquipment: 0,
        rowsOfNoZone: 0,
        rowsOfEmptyZone: 0,
        emptyRegionNames: 0,
        unusualStrings: 0,
        tallEquipment: 0,
        farPositions: 0,
        placements: 0,
      };
      fc.assert(
        fc.property(arbRoundTripCase, (c) => runRoundTrip(c, seen)),
        { numRuns: NUM_RUNS },
      );

      // The edge cases occurred, so the checks above were not vacuous.
      for (const [source, count] of Object.entries(seen.hallsBySource)) {
        expect(count, `stored Data_Halls from ${source}`).toBeGreaterThan(0);
      }
      for (const [name, count] of Object.entries(seen)) {
        if (typeof count === "number") {
          expect(count, name).toBeGreaterThan(0);
        }
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "maps a Data_Hall without a stored Layout as if the Previous_Layout were empty",
    () => {
      const seen: NotStoredSeen = {
        notStoredThatMattered: 0,
        storedThatMattered: 0,
        notStoredHalls: 0,
        storedHalls: 0,
        connectionsWithNothingStored: 0,
        otherConnectionHalls: 0,
      };
      fc.assert(
        fc.property(arbNotStoredCase, (c) => runNotStored(c, seen)),
        { numRuns: NUM_RUNS },
      );

      // The edge cases occurred, so the checks above were not vacuous.
      for (const [name, count] of Object.entries(seen)) {
        expect(count, name).toBeGreaterThan(0);
      }
    },
    TEST_TIMEOUT_MS,
  );
});
