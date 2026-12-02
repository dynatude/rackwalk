import type { ComponentKey, EntityKey } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fixedComponent, fixedHall } from "../../test/support/fixed-hall.js";
import {
  type ComponentArea,
  cellAt,
  cellPoint,
  cellRect,
  componentArea,
  componentCell,
  componentGrid,
  componentPosition,
} from "./component-position.js";
import { BOUND_TEXT_MEASURE, type FaceFurnitureTable } from "./face-layout.js";
import { planeRectLocal, vec3 } from "./vec.js";

// A face at an arbitrary centre, facing +z, with an off-centre Component area.
const area: ComponentArea = {
  face: {
    center: vec3(1, 2, 3),
    normal: vec3(0, 0, 1),
    right: vec3(1, 0, 0),
    up: vec3(0, 1, 0),
    width: 0.6,
    height: 0.05,
  },
  // Dyadic cell edges, so the edge cases below are exact in floating point.
  u0: -0.25,
  u1: 0.25,
  v0: -0.02,
  v1: 0.02,
};

describe("cellPoint and cellAt", () => {
  it("invert each other for every cell of the grid", () => {
    const columns = 4;
    const rows = 3;
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        const p = cellPoint(area, { columns, rows, column, row });
        const { u, v, n } = planeRectLocal(area.face, p);
        expect(n).toBeCloseTo(0.005, 12);
        expect(cellAt(area, columns, rows, u, v)).toEqual({ column, row });
      }
    }
  });

  it("gives an edge between two cells to the earlier cell, and the outer edges to the end cells", () => {
    const columns = 4;
    const rows = 2;
    const first = cellRect(area, { columns, rows, column: 0, row: 0 });
    // The edge between column 0 and column 1, and between row 0 and row 1.
    expect(cellAt(area, columns, rows, first.u1, first.v0)).toEqual({ column: 0, row: 0 });
    expect(cellAt(area, columns, rows, area.u0, area.v1)).toEqual({ column: 0, row: 0 });
    expect(cellAt(area, columns, rows, area.u1, area.v0)).toEqual({ column: 3, row: 1 });
    expect(cellAt(area, columns, rows, area.u1 + 1e-6, 0)).toBeUndefined();
    expect(cellAt(area, columns, rows, 0, area.v0 - 1e-6)).toBeUndefined();
  });

  it("places the cell centre at the centre of its cell rectangle", () => {
    const cell = { columns: 3, rows: 2, column: 2, row: 1 };
    const r = cellRect(area, cell);
    const { u, v } = planeRectLocal(area.face, cellPoint(area, cell));
    expect(u).toBeCloseTo((r.u0 + r.u1) / 2, 12);
    expect(v).toBeCloseTo((r.v0 + r.v1) / 2, 12);
  });
});

describe("componentGrid", () => {
  it("follows the aspect of the area, not of the face", () => {
    // The face is 12:1 and the area 12.5:1; a 2:1 area spreads 8 Components over 4 by 2.
    expect(componentGrid(8, area.u1 - area.u0, area.v1 - area.v0)).toEqual({ columns: 8, rows: 1 });
    expect(componentGrid(8, 0.2, 0.1)).toEqual({ columns: 4, rows: 2 });
    // A square area spreads 4 Components over 2 by 2.
    expect(componentGrid(4, 0.1, 0.1)).toEqual({ columns: 2, rows: 2 });
    // A narrow, tall area puts them in one column.
    expect(componentGrid(4, 0.01, 0.4)).toEqual({ columns: 1, rows: 4 });
  });
});

describe("a face with an empty Component area", () => {
  it("gives its Components no cell and no position, and leaves the other face's Components placed", () => {
    // The front is filled by a shape feature, so nothing is free on it (hall-polish task 7.2).
    const table: FaceFurnitureTable = {
      measure: BOUND_TEXT_MEASURE,
      of: (_kind, face) => ({
        marker: undefined,
        power: false,
        label: undefined,
        ...(face === "front" ? { shapes: [{ u0: -0.5, u1: 0.5, v0: -0.5, v1: 0.5 }] } : {}),
      }),
    };
    const server = "c1:server-1" as EntityKey;
    const front = "c1:server-1:front-0" as ComponentKey;
    const rear = "c1:server-1:rear-0" as ComponentKey;
    const { state, geometry } = fixedHall(
      [
        {
          id: "row-1",
          racks: [{ id: "rack-1", position: 1, slotCount: 4, placements: [[server, 1, 1]] }],
        },
      ],
      {
        components: [fixedComponent(front, server, "front"), fixedComponent(rear, server, "rear")],
        options: { faceFurniture: table },
      },
    );
    const equipment = geometry.equipment.get(server);
    if (equipment === undefined) throw new Error("no Equipment");
    expect(componentArea(geometry, equipment, "front")).toBeUndefined();
    expect(componentCell(geometry, state, front)).toBeUndefined();
    expect(componentPosition(geometry, state, front)).toBeUndefined();
    expect(componentArea(geometry, equipment, "rear")).toBeDefined();
    expect(componentPosition(geometry, state, rear)).toBeDefined();
  });
});
