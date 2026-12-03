// Tests of `rePlaceHall` (hall-view tasks.md, task 15.6; design choice 4): re-placing only the
// changed Rows gives the same geometry as a full `placeHall`, names exactly what moved, and keeps
// the previous objects of everything that did not move.
//
// Each generated case is a Layout of `arbDataHallLayout`, its geometry, and a list of edits
// (placements dropped, moved between Racks, or shifted by a Rack_Slot; Racks removed, added, or
// moved to another Row; Rows removed, added at any position, or given another Availability_Zone),
// optionally with new geometry options. `rePlaceHall` runs three times on the edited Layout: with
// the changed Rows and Racks named, with only the changed Racks named, and with nothing named.
import type { DataHall, EntityKey, KindName, Rack, RackId, Row, RowId } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbDataHallLayout,
  arbGeometryOptions,
  GEOMETRY_RACK_KINDS,
} from "../../test/support/arb/geometry.js";
import { DEFAULT_FACE_FURNITURE } from "./face-layout.js";
import { type GeometryOptions, type HallGeometry, placeHall, RACK_DEPTH } from "./place-hall.js";
import { type PlacementChanges, rePlaceHall, sameData } from "./re-place-hall.js";

type Edit =
  | { kind: "dropPlacement"; rack: number; index: number }
  | { kind: "movePlacement"; rack: number; index: number; to: number }
  | { kind: "shiftSlot"; rack: number; index: number }
  | { kind: "removeRack"; rack: number }
  | { kind: "moveRack"; rack: number; row: number }
  | { kind: "addRack"; row: number }
  | { kind: "removeRow"; row: number }
  | { kind: "addRow"; position: number; racks: number }
  | { kind: "zone"; row: number };

const n = fc.nat({ max: 1000 });
const arbEdit: fc.Arbitrary<Edit> = fc.oneof(
  fc.record({ kind: fc.constant("dropPlacement" as const), rack: n, index: n }),
  fc.record({ kind: fc.constant("movePlacement" as const), rack: n, index: n, to: n }),
  fc.record({ kind: fc.constant("shiftSlot" as const), rack: n, index: n }),
  fc.record({ kind: fc.constant("removeRack" as const), rack: n }),
  fc.record({ kind: fc.constant("moveRack" as const), rack: n, row: n }),
  fc.record({ kind: fc.constant("addRack" as const), row: n }),
  fc.record({ kind: fc.constant("removeRow" as const), row: n }),
  fc.record({
    kind: fc.constant("addRow" as const),
    position: fc.integer({ min: 0, max: 10 }),
    racks: fc.integer({ min: 0, max: 3 }),
  }),
  fc.record({ kind: fc.constant("zone" as const), row: n }),
);

function at<T>(items: readonly T[], i: number): T | undefined {
  return items.length === 0 ? undefined : items[i % items.length];
}

const NEW_KIND = GEOMETRY_RACK_KINDS[0] ?? {
  rackKind: "Rack" as KindName,
  equipmentKind: "Server" as KindName,
};

/** A copy of `hall` with the edits applied in order. */
function edit(hall: DataHall, edits: readonly Edit[]): DataHall {
  const rows: Row[] = structuredClone(hall.rows) as Row[];
  let serial = 0;
  const newRack = (): Rack => {
    serial += 1;
    return {
      id: `rack-new-${serial}` as RackId,
      position: serial,
      rackKind: NEW_KIND.rackKind,
      slotCount: 20,
      placements: [
        {
          entityKey: `new-${serial}` as EntityKey,
          equipmentKind: NEW_KIND.equipmentKind,
          firstSlot: 1,
          slotSpan: 1,
        },
      ],
    };
  };
  const racks = (): { row: Row; rack: Rack }[] =>
    rows.flatMap((row) => row.racks.map((rack) => ({ row, rack })));
  for (const e of edits) {
    switch (e.kind) {
      case "dropPlacement": {
        const rack = at(racks(), e.rack)?.rack;
        if (rack !== undefined && rack.placements.length > 0) {
          rack.placements.splice(e.index % rack.placements.length, 1);
        }
        break;
      }
      case "movePlacement": {
        const from = at(racks(), e.rack)?.rack;
        const to = at(racks(), e.to)?.rack;
        if (from === undefined || to === undefined || from.placements.length === 0) break;
        const [moved] = from.placements.splice(e.index % from.placements.length, 1);
        if (moved !== undefined) to.placements.push(moved);
        break;
      }
      case "shiftSlot": {
        const rack = at(racks(), e.rack)?.rack;
        const p = rack === undefined ? undefined : at(rack.placements, e.index);
        if (rack !== undefined && p !== undefined) {
          const i = rack.placements.indexOf(p);
          rack.placements[i] = { ...p, firstSlot: p.firstSlot + 1 };
        }
        break;
      }
      case "removeRack": {
        const found = at(racks(), e.rack);
        if (found !== undefined) found.row.racks.splice(found.row.racks.indexOf(found.rack), 1);
        break;
      }
      case "moveRack": {
        const found = at(racks(), e.rack);
        const to = at(rows, e.row);
        if (found === undefined || to === undefined) break;
        found.row.racks.splice(found.row.racks.indexOf(found.rack), 1);
        to.racks.push({ ...found.rack, position: to.racks.length + 1 });
        break;
      }
      case "addRack": {
        const row = at(rows, e.row);
        if (row !== undefined) row.racks.push(newRack());
        break;
      }
      case "removeRow": {
        const row = at(rows, e.row);
        if (row !== undefined) rows.splice(rows.indexOf(row), 1);
        break;
      }
      case "addRow": {
        serial += 1;
        rows.push({
          id: `row-new-${serial}` as RowId,
          position: e.position,
          availabilityZone: "zone-new",
          racks: Array.from({ length: e.racks }, newRack),
        });
        break;
      }
      case "zone": {
        const row = at(rows, e.row);
        if (row !== undefined) {
          row.availabilityZone = row.availabilityZone === null ? "zone-x" : null;
        }
        break;
      }
    }
  }
  return { ...hall, rows };
}

/** The Rows and Racks that differ between two Layouts, or are in only one of them. */
function changesBetween(before: DataHall, after: DataHall): { rows: RowId[]; racks: RackId[] } {
  const rowsOf = (hall: DataHall) => new Map(hall.rows.map((row) => [row.id, row]));
  const racksOf = (hall: DataHall) =>
    new Map(hall.rows.flatMap((row) => row.racks.map((rack) => [rack.id, { row: row.id, rack }])));
  return {
    rows: differing(rowsOf(before), rowsOf(after)),
    racks: differing(racksOf(before), racksOf(after)),
  };
}

function differing<K, V>(a: ReadonlyMap<K, V>, b: ReadonlyMap<K, V>): K[] {
  const keys = new Set([...a.keys(), ...b.keys()]);
  return [...keys].filter((key) => !a.has(key) || !b.has(key) || !sameData(a.get(key), b.get(key)));
}

function expectReplaced(
  previous: HallGeometry,
  after: DataHall,
  changed: PlacementChanges,
  options: Partial<GeometryOptions>,
): void {
  const result = rePlaceHall(previous, after, changed, options);
  const full = placeHall(after, options);
  expect(result.geometry).toStrictEqual(full);

  // The moved sets name exactly what differs from the previous geometry.
  expect(result.movedRows).toEqual(new Set(differing(previous.rows, full.rows)));
  expect(result.movedRacks).toEqual(new Set(differing(previous.racks, full.racks)));
  expect(result.movedEquipment).toEqual(new Set(differing(previous.equipment, full.equipment)));

  // What did not move is the previous object; a change that moves nothing returns `previous`.
  for (const [id, row] of result.geometry.rows) {
    if (!result.movedRows.has(id)) expect(row).toBe(previous.rows.get(id));
  }
  for (const [id, rack] of result.geometry.racks) {
    if (!result.movedRacks.has(id)) expect(rack).toBe(previous.racks.get(id));
  }
  for (const [key, equipment] of result.geometry.equipment) {
    if (!result.movedEquipment.has(key)) expect(equipment).toBe(previous.equipment.get(key));
  }
  const nothingMoved =
    !result.frameMoved &&
    result.movedRows.size === 0 &&
    result.movedRacks.size === 0 &&
    result.movedEquipment.size === 0;
  if (nothingMoved) expect(result.geometry).toBe(previous);
}

describe("rePlaceHall", () => {
  it("equals a full placeHall after any edit, whatever the change set names", () => {
    fc.assert(
      fc.property(
        arbDataHallLayout({ maxRows: 6, maxRacksPerRow: 6 }),
        arbGeometryOptions(),
        fc.array(arbEdit, { maxLength: 4 }),
        fc.option(arbGeometryOptions(), { freq: 4, nil: undefined }),
        (before, options, edits, newOptions) => {
          const previous = placeHall(before, options);
          const after = edit(before, edits);
          const opts = newOptions ?? options;
          const changes = changesBetween(before, after);
          expectReplaced(previous, after, changes, opts);
          expectReplaced(previous, after, { rows: [], racks: changes.racks }, opts);
          expectReplaced(previous, after, { rows: [], racks: [] }, opts);
        },
      ),
      { numRuns: 150 },
    );
  }, 120_000);

  it("places everything without a previous geometry of the Data_Hall", () => {
    fc.assert(
      fc.property(arbDataHallLayout({ maxRows: 4 }), (hall) => {
        const full = placeHall(hall);
        const fresh = rePlaceHall(null, hall, { rows: [], racks: [] });
        expect(fresh.geometry).toStrictEqual(full);
        expect(fresh.frameMoved).toBe(true);
        expect(fresh.movedEquipment).toEqual(new Set(full.equipment.keys()));
        const other = rePlaceHall(
          { ...full, dataHallId: "other" as typeof full.dataHallId },
          hall,
          {
            rows: [],
            racks: [],
          },
        );
        expect(other.geometry).toStrictEqual(full);
        expect(other.movedRows).toEqual(new Set(full.rows.keys()));
      }),
      { numRuns: 50 },
    );
  });

  it("returns the previous geometry when nothing moved", () => {
    const hall = edit(
      {
        id: "c1:r1" as DataHall["id"],
        connectionId: "c1" as DataHall["connectionId"],
        regionName: "r1",
        rows: [],
      },
      [
        { kind: "addRow", position: 1, racks: 2 },
        { kind: "addRow", position: 2, racks: 1 },
      ],
    );
    const previous = placeHall(hall);
    const rows = [...previous.rows.keys()];
    const result = rePlaceHall(previous, structuredClone(hall), {
      rows,
      racks: [...previous.racks.keys()],
    });
    expect(result.geometry).toBe(previous);
    expect(result.frameMoved).toBe(false);
    expect(result.movedEquipment.size).toBe(0);
  });

  it("shifts every later block by one translation when a Row added to a block lengthens it", () => {
    const racksOf = (row: string, count: number): Rack[] =>
      Array.from({ length: count }, (_, i) => ({
        id: `${row}-rack-${i + 1}` as RackId,
        position: i + 1,
        rackKind: NEW_KIND.rackKind,
        slotCount: 20,
        placements: [
          {
            entityKey: `${row}-e${i + 1}` as EntityKey,
            equipmentKind: NEW_KIND.equipmentKind,
            firstSlot: 1,
            slotSpan: 1,
          },
        ],
      }));
    const rowOf = (id: string, position: number, zone: string, racks: number): Row => ({
      id: id as RowId,
      position,
      availabilityZone: zone,
      racks: racksOf(id, racks),
    });
    // Block zone-a holds a and b, one on each side; block zone-b holds c and d beyond it.
    const before: DataHall = {
      id: "c1:r1" as DataHall["id"],
      connectionId: "c1" as DataHall["connectionId"],
      regionName: "r1",
      rows: [
        rowOf("a", 1, "zone-a", 3),
        rowOf("b", 2, "zone-a", 2),
        rowOf("c", 3, "zone-b", 4),
        rowOf("d", 4, "zone-b", 1),
      ],
    };
    // A third Row of zone-a goes to the near side behind a, which lengthens block zone-a by one
    // Row band and one aisle: RACK_DEPTH + a, 1.0 + a with the 1.0 m Rack.
    const after: DataHall = { ...before, rows: [...before.rows, rowOf("e", 5, "zone-a", 2)] };
    const previous = placeHall(before);
    const result = rePlaceHall(previous, after, { rows: ["e" as RowId], racks: [] });
    expect(result.geometry).toStrictEqual(placeHall(after));
    expect(result.frameMoved).toBe(true);
    const shift = RACK_DEPTH + previous.options.aisleWidth;
    for (const id of ["c", "d"] as RowId[]) {
      expect(result.movedRows.has(id)).toBe(true);
      const was = previous.rows.get(id);
      const now = result.geometry.rows.get(id);
      expect(now?.footprint.minZ).toBeCloseTo((was?.footprint.minZ ?? 0) + shift, 9);
      expect(now?.footprint.minX).toBe(was?.footprint.minX);
      for (const rack of was?.racks ?? []) {
        expect(result.movedRacks.has(rack)).toBe(true);
        const z0 = previous.racks.get(rack)?.footprint.minZ ?? 0;
        expect(result.geometry.racks.get(rack)?.footprint.minZ).toBeCloseTo(z0 + shift, 9);
      }
    }
    // The Racks and Equipment of block zone-a stay where they were.
    for (const id of ["a", "b"] as RowId[]) {
      for (const rack of previous.rows.get(id)?.racks ?? []) {
        expect(result.movedRacks.has(rack)).toBe(false);
        expect(result.geometry.racks.get(rack)).toBe(previous.racks.get(rack));
      }
    }
    expect([...result.movedEquipment].every((key) => !/^[ab]-/.test(key))).toBe(true);
  });

  it("moves the frame and every Row when the longest Row changes W", () => {
    const hall = edit(
      {
        id: "c1:r1" as DataHall["id"],
        connectionId: "c1" as DataHall["connectionId"],
        regionName: "r1",
        rows: [],
      },
      [
        { kind: "addRow", position: 1, racks: 3 },
        { kind: "addRow", position: 2, racks: 3 },
      ],
    );
    // Four more Racks in the first Row make it 7 Racks long, so W = 10 (design choice 48).
    const added = [4, 5, 6, 7].map((p) => `rack-extra-${p}` as RackId);
    const long: DataHall = {
      ...hall,
      rows: hall.rows.map((row, i) =>
        i === 0
          ? {
              ...row,
              racks: [
                ...row.racks,
                ...added.map((id, k) => ({
                  id,
                  position: 4 + k,
                  rackKind: NEW_KIND.rackKind,
                  slotCount: 20,
                  placements: [],
                })),
              ],
            }
          : row,
      ),
    };
    const previous = placeHall(long);
    expect(previous.sideRacks).toBe(10);
    // Taking the four Racks out again leaves 3 Racks in the longest Row, so W = 5.
    const result = rePlaceHall(previous, hall, { rows: [], racks: added });
    expect(result.geometry).toStrictEqual(placeHall(hall));
    expect(result.geometry.sideRacks).toBe(5);
    expect(result.frameMoved).toBe(true);
    // Each side narrows from a + 0.6 + 0.6 × 10 to a + 0.6 + 0.6 × 5: 3 m, so 6 m in all.
    expect(previous.bounds.maxX - result.geometry.bounds.maxX).toBeCloseTo(6, 9);
    expect(result.movedRows).toEqual(new Set(previous.rows.keys()));
    expect(result.movedRacks).toEqual(new Set(previous.racks.keys()));
  });

  it("moves only the frame when Racks_Per_Row changes and W does not", () => {
    const hall = edit(
      {
        id: "c1:r1" as DataHall["id"],
        connectionId: "c1" as DataHall["connectionId"],
        regionName: "r1",
        rows: [],
      },
      [
        { kind: "addRow", position: 1, racks: 2 },
        { kind: "addRow", position: 2, racks: 3 },
      ],
    );
    const previous = placeHall(hall);
    expect(previous.options.racksPerRow).toBe(20);
    const result = rePlaceHall(previous, hall, { rows: [], racks: [] }, { racksPerRow: 1 });
    expect(result.geometry).toStrictEqual(placeHall(hall, { racksPerRow: 1 }));
    // The Free_Rack_Positions now stop at one per Row, so the Decoration moved; W stays 5.
    expect(result.frameMoved).toBe(true);
    expect(result.geometry.sideRacks).toBe(5);
    expect(result.geometry.bounds).toBe(previous.bounds);
    expect(result.movedRows.size).toBe(0);
    expect(result.movedRacks.size).toBe(0);
  });

  it("compares the face furniture table by identity and moves only the frame", () => {
    const hall = edit(
      {
        id: "c1:r1" as DataHall["id"],
        connectionId: "c1" as DataHall["connectionId"],
        regionName: "r1",
        rows: [],
      },
      [{ kind: "addRow", position: 1, racks: 2 }],
    );
    const table = DEFAULT_FACE_FURNITURE;
    const copy = { ...DEFAULT_FACE_FURNITURE };
    expect(placeHall(hall).options).toStrictEqual(placeHall(hall, {}).options);
    expect("faceFurniture" in placeHall(hall).options).toBe(false);
    const previous = placeHall(hall, { faceFurniture: table });
    expect(previous.options.faceFurniture).toBe(table);
    const same = rePlaceHall(previous, hall, { rows: [], racks: [] });
    expect(same.geometry).toBe(previous);
    expect(same.frameMoved).toBe(false);
    const other = rePlaceHall(previous, hall, { rows: [], racks: [] }, { faceFurniture: copy });
    expect(other.frameMoved).toBe(true);
    expect(other.geometry.options.faceFurniture).toBe(copy);
    expect(other.movedEquipment.size).toBe(0);
    const dropped = rePlaceHall(previous, hall, { rows: [], racks: [] }, {});
    expect(dropped.frameMoved).toBe(true);
  });
});
