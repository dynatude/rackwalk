// Self-checks of the geometry and camera arbitraries and of the reference camera-view model
// (hall-view tasks.md, task 4.4): the generated Layouts are valid contract Data_Halls that reach
// the variety the geometry properties need, `placeHall` accepts them with any generated options,
// the cameras lie inside and outside the Walkable_Area, and the camera-view model agrees with hand
// cases and with itself.
import type { DataHall, RackId } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EYE_HEIGHT, isWalkable, placeHall } from "../../../src/geometry/place-hall.js";
import {
  add3,
  type Box3,
  type PlaneRect,
  scale3,
  sub3,
  toFloor,
  vec3,
} from "../../../src/geometry/vec.js";
import {
  arbAddedRow,
  arbCamera,
  arbDataHallLayout,
  arbFloorSample,
  arbGeometryOptions,
  arbHallGeometryCase,
  arbLayoutPair,
  arbPlacementInput,
  cameraAt,
  cameraBasis,
  canShowFace,
  canShowRackFace,
  facesCamera,
  frustumCorners,
  isBoxInView,
  isPlaneRectInView,
  isPointInView,
  isPolylineInView,
  isSegmentInView,
  longestRow,
} from "./geometry.js";
import { MAX_RACKS_PER_ROW } from "./hall-state.js";

const SAMPLE = { numRuns: 200, seed: 20_261_128 };

/** The structural problems of a generated Data_Hall; empty for a valid one. */
function layoutProblems(hall: DataHall): string[] {
  const problems: string[] = [];
  const rowPositions = hall.rows.map((r) => r.position).sort((a, b) => a - b);
  if (rowPositions.some((p, i) => p !== i + 1)) problems.push(`row positions ${rowPositions}`);
  const rackIds = new Set<RackId>();
  const keys = new Set<string>();
  for (const row of hall.rows) {
    if (row.racks.length === 0 || row.racks.length > MAX_RACKS_PER_ROW) {
      problems.push(`row ${row.id} holds ${row.racks.length} Racks`);
    }
    const rackPositions = row.racks.map((r) => r.position).sort((a, b) => a - b);
    if (rackPositions.some((p, i) => p !== i + 1)) problems.push(`rack positions in ${row.id}`);
    for (const rack of row.racks) {
      if (rackIds.has(rack.id)) problems.push(`rack ${rack.id} twice`);
      rackIds.add(rack.id);
      if (rack.slotCount < 1 || rack.slotCount > 48) problems.push(`rack ${rack.id} slots`);
      const used = new Set<number>();
      for (const p of rack.placements) {
        if (keys.has(p.entityKey)) problems.push(`${p.entityKey} twice`);
        keys.add(p.entityKey);
        if (p.firstSlot < 1 || p.firstSlot + p.slotSpan - 1 > rack.slotCount) {
          problems.push(`${p.entityKey} outside ${rack.id}`);
        }
        for (let s = p.firstSlot; s < p.firstSlot + p.slotSpan; s++) {
          if (used.has(s)) problems.push(`${p.entityKey} overlaps at slot ${s}`);
          used.add(s);
        }
      }
    }
  }
  return problems;
}

describe("arbDataHallLayout", () => {
  it("draws valid Data_Halls", () => {
    fc.assert(
      fc.property(arbDataHallLayout(), (hall) => {
        expect(layoutProblems(hall)).toEqual([]);
      }),
      SAMPLE,
    );
  });

  it("reaches the variety the geometry properties need", () => {
    const halls = fc.sample(arbDataHallLayout(), { numRuns: 300, seed: SAMPLE.seed });
    const rows = halls.flatMap((h) => h.rows);
    const racks = rows.flatMap((r) => r.racks);
    expect(rows.some((r) => r.availabilityZone === null)).toBe(true);
    expect(rows.some((r) => r.availabilityZone !== null)).toBe(true);
    expect(
      halls.some((h) => new Set(h.rows.flatMap((r) => r.racks.map((k) => k.rackKind))).size >= 3),
    ).toBe(true);
    expect(rows.some((r) => r.racks.length === MAX_RACKS_PER_ROW)).toBe(true);
    expect(racks.some((k) => k.slotCount === 1)).toBe(true);
    expect(racks.some((k) => k.slotCount === 48)).toBe(true);
    expect(racks.some((k) => k.placements.some((p) => p.slotSpan > 1))).toBe(true);
    expect(halls.some((h) => h.rows.length === 0)).toBe(true);
    // Rows or Racks listed out of position order.
    expect(halls.some((h) => h.rows.some((r, i) => r.position !== i + 1))).toBe(true);
    expect(rows.some((r) => r.racks.some((k, i) => k.position !== i + 1))).toBe(true);
  });

  it("is accepted by placeHall with any generated options", () => {
    fc.assert(
      fc.property(arbDataHallLayout(), arbGeometryOptions(), (hall, options) => {
        const g = placeHall(hall, options);
        const racks = hall.rows.flatMap((r) => r.racks);
        expect(g.rows.size).toBe(hall.rows.length);
        expect(g.racks.size).toBe(racks.length);
        expect(g.equipment.size).toBe(racks.flatMap((k) => k.placements).length);
        expect(g.options.aisleWidth).toBeGreaterThanOrEqual(1.2);
        expect(g.options.crossAisleWidth).toBeGreaterThanOrEqual(1.2);
      }),
      SAMPLE,
    );
  });
});

describe("arbGeometryOptions", () => {
  it("draws present and omitted fields, below and above the minimum", () => {
    const samples = fc.sample(arbGeometryOptions(), { numRuns: 300, seed: SAMPLE.seed });
    expect(samples.some((o) => o.aisleWidth === undefined)).toBe(true);
    expect(samples.some((o) => (o.aisleWidth ?? 2) < 1.2)).toBe(true);
    expect(samples.some((o) => (o.crossAisleWidth ?? 0) > 2.4)).toBe(true);
    for (const o of samples) {
      for (const w of [o.aisleWidth, o.crossAisleWidth]) {
        if (w !== undefined) expect(Number.isFinite(w) && w >= 0).toBe(true);
      }
    }
  });
});

/** The Rows of each block (zone name, or null for the Regional_Block), sorted by position. */
function blocksOf(hall: DataHall): Map<string | null, number[]> {
  const blocks = new Map<string | null, number[]>();
  for (const row of hall.rows) {
    const list = blocks.get(row.availabilityZone) ?? [];
    list.push(row.position);
    blocks.set(row.availabilityZone, list);
  }
  for (const list of blocks.values()) list.sort((a, b) => a - b);
  return blocks;
}

function zoneCount(hall: DataHall): number {
  return [...blocksOf(hall).keys()].filter((z) => z !== null).length;
}

/** Whether every zone's Rows hold consecutive positions among all Rows. */
function isGrouped(hall: DataHall): boolean {
  const order = [...hall.rows].sort((a, b) => a.position - b.position);
  const seen = new Set<string | null>();
  let last: string | null | undefined;
  for (const row of order) {
    if (row.availabilityZone !== last) {
      if (seen.has(row.availabilityZone)) return false;
      seen.add(row.availabilityZone);
      last = row.availabilityZone;
    }
  }
  return true;
}

function wholeAndDistinct(hall: DataHall): boolean {
  const ps = hall.rows.map((r) => r.position);
  return ps.every(Number.isInteger) && new Set(ps).size === ps.length;
}

describe("the zone-block arbitraries", () => {
  it("draw every zone count from 0 to 5, both zone orders, and blocks of odd and even counts", () => {
    const halls = fc.sample(arbDataHallLayout(), { numRuns: 600, seed: SAMPLE.seed });
    const counts = new Set(halls.map(zoneCount));
    for (let k = 0; k <= 5; k++) expect(counts.has(k)).toBe(true);
    const rich = halls.filter((h) => zoneCount(h) >= 2);
    expect(rich.some(isGrouped)).toBe(true);
    expect(rich.some((h) => !isGrouped(h))).toBe(true);
    for (const order of ["grouped", "interleaved"] as const) {
      const drawn = fc.sample(arbDataHallLayout({ declared: false, zoneOrder: order }), {
        numRuns: 100,
        seed: SAMPLE.seed,
      });
      if (order === "grouped") expect(drawn.every(isGrouped)).toBe(true);
      else expect(drawn.some((h) => !isGrouped(h))).toBe(true);
    }
    const sizes = halls.flatMap((h) => [...blocksOf(h).values()].map((b) => b.length));
    expect(sizes.includes(1)).toBe(true);
    expect(sizes.some((n) => n > 1 && n % 2 === 1)).toBe(true);
    expect(sizes.some((n) => n % 2 === 0)).toBe(true);
    expect(halls.flatMap((h) => h.rows).some((r) => r.availabilityZone === null)).toBe(true);
  });

  it("draw every kind of racksPerRow option", () => {
    const values = fc
      .sample(arbGeometryOptions(), { numRuns: 400, seed: SAMPLE.seed })
      .map((o) => o.racksPerRow);
    expect(values.includes(undefined)).toBe(true);
    expect(values.includes(20)).toBe(true);
    expect(values.includes(50)).toBe(true);
    expect(values.includes(1)).toBe(true);
    const defined = values.filter((v): v is number => v !== undefined);
    expect(defined.some((v) => Number.isInteger(v) && v > 1 && v < 50 && v !== 20)).toBe(true);
    expect(defined.some((v) => v < 1)).toBe(true);
    expect(defined.some((v) => v > 50)).toBe(true);
    expect(defined.some((v) => !Number.isInteger(v))).toBe(true);
  });

  it("draw placement inputs whose Racks_Per_Row holds the longest Row", () => {
    fc.assert(
      fc.property(arbPlacementInput(), ({ dataHall, racksPerRow }) => {
        expect(Number.isInteger(racksPerRow)).toBe(true);
        expect(racksPerRow).toBeGreaterThanOrEqual(Math.max(1, longestRow(dataHall)));
        expect(racksPerRow).toBeLessThanOrEqual(50);
      }),
      SAMPLE,
    );
  });

  it("add a Row in both modes with fresh identifiers and whole distinct positions", () => {
    for (const mode of ["end-of-block", "any"] as const) {
      fc.assert(
        fc.property(
          arbPlacementInput().chain(({ dataHall, racksPerRow }) =>
            arbAddedRow(dataHall, mode, racksPerRow).map((c) => ({ c, racksPerRow })),
          ),
          ({ c: { before, after, row }, racksPerRow }) => {
            expect(wholeAndDistinct(after)).toBe(true);
            // End-of-block Rows may leave gaps in the positions; everything else stays valid.
            const problems = layoutProblems(after).filter((p) => !p.startsWith("row positions"));
            expect(problems).toEqual([]);
            expect(before.rows.some((r) => r.id === row.id)).toBe(false);
            expect(row.racks.length).toBeGreaterThanOrEqual(1);
            expect(row.racks.length).toBeLessThanOrEqual(racksPerRow);
            const moved = after.rows.filter((r) => r.id !== row.id);
            moved.forEach((r, i) => {
              const old = before.rows[i];
              if (old === undefined) throw new Error("row lost");
              expect(r.id).toBe(old.id);
              if (mode === "end-of-block") expect(r.position).toBe(old.position);
              else expect(r.position).toBe(old.position + (old.position >= row.position ? 1 : 0));
              if (mode === "end-of-block" && r.availabilityZone === row.availabilityZone) {
                expect(r.position).toBeLessThan(row.position);
              }
            });
          },
        ),
        SAMPLE,
      );
    }
  });

  it("draw Layout pairs whose Rows fit within the given Racks_Per_Row", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 50 }).chain((n) => arbLayoutPair(n).map((pair) => ({ n, pair }))),
        ({ n, pair }) => {
          for (const hall of pair) expect(longestRow(hall)).toBeLessThanOrEqual(n);
        },
      ),
      SAMPLE,
    );
  });
});

describe("arbFloorSample and arbCamera", () => {
  it("tags floor samples by where they lie in the Walkable_Area", () => {
    fc.assert(
      fc.property(
        arbDataHallLayout({ minRows: 1 }).chain((hall) => {
          const g = placeHall(hall);
          return arbFloorSample(g).map((s) => ({ g, s }));
        }),
        ({ g, s }) => {
          if (s.region === "aisle" || s.region === "edge")
            expect(isWalkable(g, s.point)).toBe(true);
          if (s.region === "inside-rack" || s.region === "outside-walls") {
            expect(isWalkable(g, s.point)).toBe(false);
          }
        },
      ),
      SAMPLE,
    );
  });

  it("draws cameras inside and outside the Walkable_Area, with valid lenses and any heading", () => {
    const cases = fc.sample(arbHallGeometryCase({ minRows: 1 }), {
      numRuns: 300,
      seed: SAMPLE.seed,
    });
    const walkable = cases.map((c) => isWalkable(c.geometry, toFloor(c.camera.pose.position)));
    expect(walkable.some((w) => w)).toBe(true);
    expect(walkable.some((w) => !w)).toBe(true);
    expect(cases.some((c) => Math.abs(c.camera.pose.heading) > Math.PI)).toBe(true);
    for (const { camera } of cases) {
      expect(camera.fovY > 0 && camera.fovY < Math.PI).toBe(true);
      expect(camera.aspect).toBeGreaterThan(0);
      expect(camera.near).toBeGreaterThan(0);
      expect(camera.far).toBeGreaterThan(camera.near);
      const { x, y, z } = camera.pose.position;
      expect([x, y, z, camera.pose.heading].every(Number.isFinite)).toBe(true);
    }
    const free = fc.sample(arbCamera(), { numRuns: 50, seed: SAMPLE.seed });
    expect(free.every((c) => c.far > c.near)).toBe(true);
  });
});

describe("the reference camera-view model", () => {
  // At the origin at eye height, looking along +z.
  const cam = cameraAt(vec3(0, EYE_HEIGHT, 0), 0, { near: 0.1, far: 50 });

  it("follows the heading convention of vec.ts", () => {
    const { forward, right, up } = cameraBasis(cam);
    expect([forward.x, forward.y, forward.z]).toEqual([0, 0, 1]);
    expect([right.x, right.y, right.z]).toEqual([-1, 0, 0]);
    expect([up.x, up.y, up.z]).toEqual([0, 1, 0]);
    const east = cameraBasis(cameraAt(vec3(0, 0, 0), Math.PI / 2)).forward;
    expect(east.x).toBeCloseTo(1);
    expect(east.z).toBeCloseTo(0);
  });

  it("decides points", () => {
    expect(isPointInView(cam, vec3(0, EYE_HEIGHT, 5))).toBe(true);
    expect(isPointInView(cam, vec3(0, EYE_HEIGHT, -5))).toBe(false);
    expect(isPointInView(cam, vec3(0, EYE_HEIGHT, 0.05))).toBe(false); // before the near plane
    expect(isPointInView(cam, vec3(0, EYE_HEIGHT, 60))).toBe(false); // beyond the far plane
    expect(isPointInView(cam, vec3(20, EYE_HEIGHT, 5))).toBe(false); // far to the side
    expect(isPointInView(cam, vec3(0, EYE_HEIGHT + 20, 5))).toBe(false); // far above
    const east = cameraAt(vec3(0, EYE_HEIGHT, 0), Math.PI / 2);
    expect(isPointInView(east, vec3(5, EYE_HEIGHT, 0))).toBe(true);
    expect(isPointInView(east, vec3(0, EYE_HEIGHT, 5))).toBe(false);
    // Points just inside each frustum corner are in view; points just beyond are not.
    const tilted = cameraAt(vec3(1, 2, 3), 0.3);
    const corners = frustumCorners(tilted);
    const centroid = scale3(
      corners.reduce((s, c) => add3(s, c), vec3(0, 0, 0)),
      1 / corners.length,
    );
    for (const c of corners) {
      const towardCentre = sub3(centroid, c);
      expect(isPointInView(tilted, add3(c, scale3(towardCentre, 0.01)))).toBe(true);
      expect(isPointInView(tilted, sub3(c, scale3(towardCentre, 0.01)))).toBe(false);
    }
  });

  it("decides boxes, face rectangles, segments, and polylines", () => {
    const box = (x: number, z: number, size = 0.5): Box3 => ({
      min: vec3(x - size, 0, z - size),
      max: vec3(x + size, 2, z + size),
    });
    expect(isBoxInView(cam, box(0, 5))).toBe(true);
    expect(isBoxInView(cam, box(0, -5))).toBe(false);
    expect(isBoxInView(cam, box(0, 0, 1))).toBe(true); // around the camera
    expect(isBoxInView(cam, box(30, 5))).toBe(false);
    // A wide box whose corners all lie outside the view but that the view passes through.
    expect(isBoxInView(cam, { min: vec3(-100, -100, 10), max: vec3(100, 100, 11) })).toBe(true);
    // A box beside the view whose corners lie on every side of the camera in z.
    expect(isBoxInView(cam, { min: vec3(30, 0, -10), max: vec3(31, 2, 10) })).toBe(false);

    const facing: PlaneRect = {
      center: vec3(0, EYE_HEIGHT, 5),
      normal: vec3(0, 0, -1),
      right: vec3(1, 0, 0),
      up: vec3(0, 1, 0),
      width: 0.6,
      height: 2,
    };
    const away: PlaneRect = { ...facing, normal: vec3(0, 0, 1), right: vec3(-1, 0, 0) };
    expect(isPlaneRectInView(cam, facing)).toBe(true);
    expect(isPlaneRectInView(cam, away)).toBe(true);
    expect(canShowFace(cam, facing)).toBe(true);
    expect(canShowFace(cam, away)).toBe(false);

    expect(isSegmentInView(cam, vec3(-100, EYE_HEIGHT, 10), vec3(100, EYE_HEIGHT, 10))).toBe(true);
    expect(isSegmentInView(cam, vec3(-100, EYE_HEIGHT, -10), vec3(100, EYE_HEIGHT, -10))).toBe(
      false,
    );
    expect(
      isPolylineInView(cam, [
        vec3(5, EYE_HEIGHT, -5),
        vec3(5, EYE_HEIGHT, 1),
        vec3(0, EYE_HEIGHT, 8),
      ]),
    ).toBe(true);
    expect(isPolylineInView(cam, [vec3(0, EYE_HEIGHT, -5)])).toBe(false);
    expect(isPolylineInView(cam, [])).toBe(false);
  });

  it("tests face orientation by the outward side of the face", () => {
    const face: PlaneRect = {
      center: vec3(0, 1, 0),
      normal: vec3(0, 0, 1),
      right: vec3(-1, 0, 0),
      up: vec3(0, 1, 0),
      width: 0.6,
      height: 2,
    };
    expect(facesCamera(face, vec3(0, 1.6, 2))).toBe(true);
    expect(facesCamera(face, vec3(3, 1.6, 0.01))).toBe(true);
    expect(facesCamera(face, vec3(0, 1.6, -2))).toBe(false);
    expect(facesCamera(face, vec3(5, 1.6, 0))).toBe(false); // in the face's plane
  });

  it("shows a Rack's front face from its front aisle and not its rear face", () => {
    fc.assert(
      fc.property(arbDataHallLayout({ minRows: 1 }), (hall) => {
        const g = placeHall(hall);
        for (const rack of g.racks.values()) {
          const row = g.rows.get(rack.row);
          if (row === undefined) throw new Error(`no Row for ${rack.id}`);
          const front = row.frontAisle.rect;
          const z = (front.minZ + front.maxZ) / 2;
          const x = (rack.footprint.minX + rack.footprint.maxX) / 2;
          // In the middle of the front aisle, facing the Rack.
          const eye = vec3(x, EYE_HEIGHT, z);
          const camera = cameraAt(eye, rack.facing === -1 ? 0 : Math.PI);
          expect(canShowRackFace(camera, rack, "front")).toBe(true);
          expect(canShowRackFace(camera, rack, "rear")).toBe(false);
          expect(isBoxInView(camera, rack.box)).toBe(true);
          // Turned around, the Rack is behind the camera.
          const turned = cameraAt(eye, rack.facing === -1 ? Math.PI : 0, { fovY: 1 });
          expect(isBoxInView(turned, rack.box)).toBe(false);
        }
      }),
      { numRuns: 100, seed: SAMPLE.seed },
    );
  });

  it("agrees between the point test and the box test at a point", () => {
    let seen = 0;
    fc.assert(
      fc.property(
        arbCamera(),
        fc.tuple(
          fc.integer({ min: -5_000, max: 80_000 }),
          fc.integer({ min: -40_000, max: 40_000 }),
          fc.integer({ min: -30_000, max: 30_000 }),
        ),
        (camera, [depth, side, rise]) => {
          // A point placed relative to the camera, so that about half of them are in view.
          const { forward, right, up } = cameraBasis(camera);
          const p = add3(
            camera.pose.position,
            add3(
              scale3(forward, depth / 1000),
              add3(scale3(right, side / 1000), scale3(up, rise / 1000)),
            ),
          );
          if (isPointInView(camera, p)) seen += 1;
          // A tiny box around the point: inside the view exactly when the point is, away from the
          // boundary.
          const e = 1e-6;
          const tiny: Box3 = {
            min: vec3(p.x - e, p.y - e, p.z - e),
            max: vec3(p.x + e, p.y + e, p.z + e),
          };
          const inBox = isBoxInView(camera, tiny);
          const inPoint = isPointInView(camera, p);
          if (inBox !== inPoint) {
            // Only possible within a millimetre of the frustum's boundary, where some nudge of the
            // point by a millimetre changes the point test.
            const d = 1e-3;
            const nudges = [
              vec3(d, 0, 0),
              vec3(-d, 0, 0),
              vec3(0, d, 0),
              vec3(0, -d, 0),
              vec3(0, 0, d),
              vec3(0, 0, -d),
            ];
            expect(nudges.some((n) => isPointInView(camera, add3(p, n)) !== inPoint)).toBe(true);
          }
        },
      ),
      { numRuns: 500, seed: SAMPLE.seed },
    );
    expect(seen).toBeGreaterThan(50);
    expect(seen).toBeLessThan(450);
  });
});
