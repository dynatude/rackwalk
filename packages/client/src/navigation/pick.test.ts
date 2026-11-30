// Unit tests of pointer picking (hall-view design.md, design choice 21; tasks.md, task 5.4):
// Requirement 4, criterion 1 (Interaction_Distance), Requirement 5, criteria 18 (a Component is
// picked only where it is drawn) and 19 (a Link is picked within its screen-space tolerance).
import type { ComponentKey, EntityKey, LinkKey } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  type FixedRow,
  fixedComponent,
  fixedHall,
  fixedLink,
  labelCases,
  perspectiveViewProjection,
  TEST_ASPECT,
  TEST_FOV_Y,
} from "../../test/support/fixed-hall.js";
import { componentPosition } from "../geometry/component-position.js";
import { routeLink } from "../geometry/link-route.js";
import {
  type EquipmentGeometry,
  EYE_HEIGHT,
  type HallGeometry,
  type RackPlacement,
} from "../geometry/place-hall.js";
import {
  add3,
  length3,
  normalize3,
  type PlaneRect,
  planeRectLocal,
  type Ray,
  rayAt,
  rayThrough,
  scale3,
  type Vec3,
  vec3,
} from "../geometry/vec.js";
import type { DisplayedState } from "../state/displayed-state.js";
import {
  type DrawnItems,
  LINK_DEPTH_SLACK,
  LINK_PICK_TOLERANCE_PX,
  type PickHit,
  type PickScreen,
  pickRay,
} from "./pick.js";

const WIDTH = 1920;
const HEIGHT = 1080;

// ---- The smoke hall: one Rack of 20 Rack_Slots, e1 and e2 each with a rear Port and a cable ---

const e1 = "c1:e1" as EntityKey;
const e2 = "c1:e2" as EntityKey;
const p1 = "c1:e1-p1" as ComponentKey;
const p2 = "c1:e2-p1" as ComponentKey;
const cable = "c1:cable-1" as LinkKey;

function smokeHall(): { state: DisplayedState; geometry: HallGeometry } {
  return fixedHall(
    [
      {
        id: "row-1",
        racks: [
          {
            id: "A",
            position: 1,
            slotCount: 20,
            placements: [
              [e1, 1, 1],
              [e2, 2, 1],
            ],
          },
        ],
      },
    ],
    {
      components: [fixedComponent(p1, e1, "rear"), fixedComponent(p2, e2, "rear")],
      links: [fixedLink(cable, p1, p2)],
    },
  );
}

function setup(cameraOffset: number) {
  const { state, geometry } = smokeHall();
  const rearFace = geometry.equipment.get(e1)?.rearFace;
  if (rearFace === undefined) throw new Error("e1 is not placed");
  const camera = vec3(rearFace.center.x, 1.6, rearFace.center.z + cameraOffset);
  const screen: PickScreen = {
    viewProjection: perspectiveViewProjection(camera, vec3(0, 0, -1)),
    width: WIDTH,
    height: HEIGHT,
  };
  const link = state.links.get(cable);
  if (link === undefined) throw new Error("the cable is not in the state");
  const route = routeLink(geometry, state, link, { route: "overhead-trays" });
  if (route === undefined) throw new Error("the cable has no route");
  return { state, geometry, rearFace, camera, screen, route };
}

describe("pickRay (smoke)", () => {
  it("picks the Equipment item at the slot on the facing face, or its drawn Component", () => {
    const { state, geometry, rearFace, camera, screen } = setup(0.6);
    const ray = rayThrough(camera, rearFace.center);
    const none: DrawnItems = { components: new Set(), links: new Map() };
    expect(pickRay(geometry, state, ray, camera, none, screen)).toMatchObject({
      kind: "equipment",
      entityKey: e1,
      face: "rear",
      withinInteractionDistance: true,
    });
    const drawn: DrawnItems = { components: new Set([p1]), links: new Map() };
    expect(pickRay(geometry, state, ray, camera, drawn, screen)).toMatchObject({
      kind: "component",
      componentKey: p1,
      entityKey: e1,
    });
  });

  it("does not allow Interactive_Mode beyond Interaction_Distance", () => {
    const { state, geometry, rearFace, camera, screen } = setup(5);
    const ray = rayThrough(camera, rearFace.center);
    const none: DrawnItems = { components: new Set(), links: new Map() };
    expect(pickRay(geometry, state, ray, camera, none, screen)).toMatchObject({
      kind: "equipment",
      withinInteractionDistance: false,
    });
  });

  it("picks a drawn Link within the screen-space tolerance above the Rack", () => {
    const { state, geometry, camera, screen, route } = setup(0.6);
    // The cable rises straight up from p1's position in the Component area. 2 mm beside that
    // vertical run at a view depth of about 0.595 m: about 3 px on screen.
    const rise = route[0];
    if (rise === undefined) throw new Error("the cable route is empty");
    const target = vec3(rise.x + 0.002, 2.4, rise.z);
    const ray = rayThrough(camera, target);
    const drawn: DrawnItems = { components: new Set(), links: new Map([[cable, route]]) };
    const hit = pickRay(geometry, state, ray, camera, drawn, screen);
    expect(hit).toMatchObject({ kind: "link", linkKey: cable });
    expect(hit?.kind === "link" && hit.pixelDistance).toBeLessThanOrEqual(6);
    const none: DrawnItems = { components: new Set(), links: new Map() };
    expect(pickRay(geometry, state, ray, camera, none, screen)).toBeUndefined();
  });
});

// ---- The main hall ------------------------------------------------------------------------------
//
// The main hall has 1.2 m aisles (the minimum width), set explicitly in `mainHall`.
// Rows 1 and 2 share the near column, so their rear faces share one aisle (z 2.4 to 3.6); Row 3
// is empty. Every Rack has 16 Rack_Slots of 0.125 m, so slot edges are exact binary fractions.
// - Row 1: Rack B (position 1) holds h2 in slot 1, h1 in slot 2, and the 3-slot item m in slots
//   4 to 6; slot 3 and slots 7 to 16 are empty. Rack A (position 2) holds a1 in slot 1; its slot 3
//   is empty. h1 has the rear Ports q1 and q2, side by side in one line.
// - Row 2: Rack C, behind Rack A across the rear aisle, holds cs1 in slot 1 and c3 in slot 3.

const h1 = "c1:h1" as EntityKey;
const h2 = "c1:h2" as EntityKey;
const m = "c1:m" as EntityKey;
const a1 = "c1:a1" as EntityKey;
const cs1 = "c1:cs1" as EntityKey;
const c3 = "c1:c3" as EntityKey;
const q1 = "c1:h1-q1" as ComponentKey;
const q2 = "c1:h1-q2" as ComponentKey;
const cable1 = "c1:cable-1" as LinkKey;
const cable2 = "c1:cable-2" as LinkKey;
const SLOT_HEIGHT = 2 / 16;

const ROWS: FixedRow[] = [
  {
    id: "row-1",
    racks: [
      {
        id: "B",
        position: 1,
        slotCount: 16,
        placements: [
          [h2, 1, 1],
          [h1, 2, 1],
          [m, 4, 3],
        ],
      },
      { id: "A", position: 2, slotCount: 16, placements: [[a1, 1, 1]] },
    ],
  },
  {
    id: "row-2",
    racks: [
      {
        id: "C",
        position: 1,
        slotCount: 16,
        placements: [
          [cs1, 1, 1],
          [c3, 3, 1],
        ],
      },
    ],
  },
  { id: "row-3", racks: [] },
];

function mainHall() {
  return fixedHall(ROWS, {
    components: [fixedComponent(q1, h1, "rear"), fixedComponent(q2, h1, "rear")],
    links: [fixedLink(cable1, q1, q2), fixedLink(cable2, q2, q1)],
    // The camera and ray positions below are computed for 1.2 m aisles, the minimum width
    // (the default became 3.0 m in bugfix `low-equipment-not-visible`).
    options: { aisleWidth: 1.2 },
  });
}

/** The centre height of a Rack_Slot of the 16-slot Racks. */
function slotY(slot: number): number {
  return (slot - 0.5) * SLOT_HEIGHT;
}

function rackOf(geometry: HallGeometry, id: string): RackPlacement {
  const rack = [...geometry.racks.values()].find((r) => r.id === id);
  if (rack === undefined) throw new Error(`Rack ${id} is not placed`);
  return rack;
}

function equipmentOf(geometry: HallGeometry, key: EntityKey): EquipmentGeometry {
  const equipment = geometry.equipment.get(key);
  if (equipment === undefined) throw new Error(`${key} is not placed`);
  return equipment;
}

/** A camera at eye height `standoff` in front of the face, and its ray to the face at height y. */
function aim(face: PlaneRect, y: number, standoff = 0.6): { camera: Vec3; ray: Ray } {
  const camera = vec3(
    face.center.x + face.normal.x * standoff,
    EYE_HEIGHT,
    face.center.z + face.normal.z * standoff,
  );
  return { camera, ray: rayThrough(camera, vec3(face.center.x, y, face.center.z)) };
}

/** A camera at height y, `standoff` in front of the face centre line, looking straight at it. */
function level(face: PlaneRect, y: number, standoff = 0.6): { camera: Vec3; ray: Ray } {
  const camera = vec3(
    face.center.x + face.normal.x * standoff,
    y,
    face.center.z + face.normal.z * standoff,
  );
  return { camera, ray: { origin: camera, direction: scale3(face.normal, -1) } };
}

function screenFor(camera: Vec3, forward: Vec3, tolerancePx?: number): PickScreen {
  const screen: PickScreen = {
    viewProjection: perspectiveViewProjection(camera, normalize3(forward)),
    width: WIDTH,
    height: HEIGHT,
  };
  return tolerancePx === undefined ? screen : { ...screen, tolerancePx };
}

function pick(
  hall: { state: DisplayedState; geometry: HallGeometry },
  aimed: { camera: Vec3; ray: Ray },
  drawn: {
    components?: readonly ComponentKey[];
    links?: ReadonlyMap<LinkKey, readonly Vec3[]>;
  } = {},
  screen: PickScreen = screenFor(aimed.camera, aimed.ray.direction),
): PickHit | undefined {
  return pickRay(
    hall.geometry,
    hall.state,
    aimed.ray,
    aimed.camera,
    { components: new Set(drawn.components ?? []), links: drawn.links ?? new Map() },
    screen,
  );
}

describe("pickRay: Equipment on the facing face", () => {
  const hall = mainHall();
  const { geometry } = hall;
  const rackB = rackOf(geometry, "B");
  const rackC = rackOf(geometry, "C");

  it("picks the Equipment item at the slot on the face that the ray meets, from either aisle", () => {
    const front = pick(hall, aim(rackB.frontFace, slotY(1)));
    expect(front).toMatchObject({
      kind: "equipment",
      entityKey: h2,
      face: "front",
      withinInteractionDistance: true,
    });
    expect(front && planeRectLocal(rackB.frontFace, front.point).n).toBeCloseTo(0, 9);

    const rear = pick(hall, aim(rackB.rearFace, slotY(1)));
    expect(rear).toMatchObject({ kind: "equipment", entityKey: h2, face: "rear" });
    expect(rear && planeRectLocal(rackB.rearFace, rear.point).n).toBeCloseTo(0, 9);

    // The same rear aisle, facing the other way: the Rear_Panels of Row 2.
    expect(pick(hall, aim(rackC.rearFace, slotY(3)))).toMatchObject({
      kind: "equipment",
      entityKey: c3,
      face: "rear",
    });
    expect(pick(hall, aim(rackC.frontFace, slotY(1)))).toMatchObject({
      kind: "equipment",
      entityKey: cs1,
      face: "front",
    });
  });

  it("picks Equipment taller than one Rack_Slot at each of its Rack_Slots, on both faces", () => {
    for (const face of [rackB.frontFace, rackB.rearFace]) {
      for (const slot of [4, 5, 6]) {
        expect(pick(hall, aim(face, slotY(slot)))).toMatchObject({
          kind: "equipment",
          entityKey: m,
        });
      }
    }
  });

  it("picks nothing at an empty Rack_Slot", () => {
    for (const slot of [3, 7, 16]) {
      expect(pick(hall, aim(rackB.frontFace, slotY(slot)))).toBeUndefined();
      expect(pick(hall, aim(rackB.rearFace, slotY(slot)))).toBeUndefined();
    }
  });

  it("hides the Equipment behind a Rack from a ray through an empty Rack_Slot", () => {
    const rackA = rackOf(geometry, "A");
    const throughA = level(rackA.frontFace, slotY(3));
    expect(pick(hall, throughA)).toBeUndefined();
    // The same line, started in the rear aisle, reaches c3 on the Rear_Panel of Rack C.
    const camera = vec3(throughA.camera.x, throughA.camera.y, 3.0);
    expect(
      pick(hall, { camera, ray: { origin: camera, direction: throughA.ray.direction } }),
    ).toMatchObject({ kind: "equipment", entityKey: c3, face: "rear" });
  });

  it("picks nothing through a Rack's side or top, and hides what lies behind", () => {
    // From the end aisle, into the side of Rack B, on a line that goes on to cs1 in Rack C.
    const side = vec3(0.6, slotY(1), 1.5);
    const direction = vec3(1, 0, 1.2);
    expect(rackB.box.min.x).toBeCloseTo(1.2, 9);
    expect(pick(hall, { camera: side, ray: { origin: side, direction } })).toBeUndefined();
    const beyond = rayAt({ origin: side, direction }, 1.25);
    expect(pick(hall, { camera: beyond, ray: { origin: beyond, direction } })).toMatchObject({
      kind: "equipment",
      entityKey: cs1,
      face: "rear",
    });

    const above = vec3(rackB.frontFace.center.x, 3.0, 1.0);
    expect(
      pick(hall, { camera: above, ray: { origin: above, direction: vec3(0, -1, 0.8) } }),
    ).toBeUndefined();
  });
});

describe("pickRay: Components (Requirement 5, criterion 18)", () => {
  const hall = mainHall();
  const { geometry, state } = hall;

  function aimAtComponent(key: ComponentKey): { camera: Vec3; ray: Ray } {
    const position = componentPosition(geometry, state, key);
    if (position === undefined) throw new Error(`${key} has no position`);
    const camera = vec3(position.x, EYE_HEIGHT, 3.0);
    return { camera, ray: rayThrough(camera, position) };
  }

  it("picks a drawn Component in its cell, and the Equipment item where it is not drawn", () => {
    const atQ1 = aimAtComponent(q1);
    expect(pick(hall, atQ1)).toMatchObject({ kind: "equipment", entityKey: h1, face: "rear" });
    expect(pick(hall, atQ1, { components: [q2] })).toMatchObject({
      kind: "equipment",
      entityKey: h1,
    });
    expect(pick(hall, atQ1, { components: [q1] })).toMatchObject({
      kind: "component",
      componentKey: q1,
      entityKey: h1,
      face: "rear",
      withinInteractionDistance: true,
    });

    const atQ2 = aimAtComponent(q2);
    expect(pick(hall, atQ2, { components: [q1] })).toMatchObject({
      kind: "equipment",
      entityKey: h1,
    });
    expect(pick(hall, atQ2, { components: [q1, q2] })).toMatchObject({
      kind: "component",
      componentKey: q2,
    });
  });

  it("does not pick a rear Component from the front aisle", () => {
    const front = equipmentOf(geometry, h1).frontFace;
    expect(pick(hall, aim(front, front.center.y), { components: [q1, q2] })).toMatchObject({
      kind: "equipment",
      entityKey: h1,
      face: "front",
    });
  });

  it("picks the VM_Server, not a Component, at the old grid position over the VM text", () => {
    const vmCase = labelCases().find((c) => c.name === "VM_Server rear with 2 Virtual_Interfaces");
    if (vmCase === undefined) throw new Error("the two-Virtual_Interface case is missing");
    const vmHall = fixedHall(vmCase.rows, { components: vmCase.components });
    const vm = "c1:vm-1" as EntityKey;
    const rear = equipmentOf(vmHall.geometry, vm).rearFace;
    // Before the fix the left cell centre was at u = −0.135, over the "VM" letters (from −0.150).
    const target = add3(rear.center, scale3(rear.right, -0.135));
    const camera = add3(target, scale3(rear.normal, 0.6));
    const aimed = { camera, ray: rayThrough(camera, target) };
    const components = vmCase.components.map((c) => c.key);
    expect(pick(vmHall, aimed, { components })).toMatchObject({
      kind: "equipment",
      entityKey: vm,
      face: "rear",
    });
  });
});

describe("pickRay: Interaction_Distance (Requirement 4, criterion 1)", () => {
  // One Row with 4 m aisles, so a camera 3 m from a face still stands in the aisle.
  const hall = fixedHall(
    [{ id: "row-1", racks: [{ id: "B", position: 1, slotCount: 16, placements: [[h2, 1, 1]] }] }],
    { options: { aisleWidth: 4 } },
  );
  const placed = equipmentOf(hall.geometry, h2);
  const EPSILON = 1e-6;

  for (const face of ["front", "rear"] as const) {
    it(`allows Interactive_Mode on the ${face} face just within 3 m, not just beyond`, () => {
      const panel = face === "front" ? placed.frontFace : placed.rearFace;
      for (const [standoff, within] of [
        [3 - EPSILON, true],
        [3 + EPSILON, false],
      ] as const) {
        expect(pick(hall, level(panel, panel.center.y, standoff))).toMatchObject({
          kind: "equipment",
          entityKey: h2,
          face,
          withinInteractionDistance: within,
        });
      }
    });
  }

  it("measures the distance to the nearest point of the face, not to its centre or the floor", () => {
    const panel = placed.frontFace;
    // From eye height, the nearest point of the 1-slot face is its top edge, 1.475 m lower.
    const drop = EYE_HEIGHT - (panel.center.y + panel.height / 2);
    expect(drop).toBeCloseTo(1.475, 12);
    const horizontal = Math.sqrt(9 - drop * drop);
    for (const [standoff, within] of [
      [horizontal - EPSILON, true],
      [horizontal + EPSILON, false],
    ] as const) {
      expect(pick(hall, aim(panel, panel.center.y, standoff))).toMatchObject({
        kind: "equipment",
        entityKey: h2,
        withinInteractionDistance: within,
      });
    }
  });
});

describe("pickRay: ties", () => {
  const hall = mainHall();
  const { geometry } = hall;
  const rackA = rackOf(geometry, "A");
  const rackB = rackOf(geometry, "B");

  it("picks the Equipment item whose key comes first on the edge between two Rack_Slots", () => {
    // h1 (slot 2) comes before h2 (slot 1) in code-unit order; the edge is at 0.125 m.
    expect(h1 < h2).toBe(true);
    expect(pick(hall, level(rackB.frontFace, SLOT_HEIGHT))).toMatchObject({
      kind: "equipment",
      entityKey: h1,
    });
    expect(pick(hall, level(rackB.rearFace, SLOT_HEIGHT))).toMatchObject({
      kind: "equipment",
      entityKey: h1,
    });
  });

  it("picks the Rack whose identifier comes first on the edge between two Racks", () => {
    // Rack B stands first in the Row, but Rack A comes first in code-unit order.
    expect(rackA.box.min.x).toBe(rackB.box.max.x);
    const camera = vec3(rackA.box.min.x, slotY(1), rackA.frontFace.center.z - 0.6);
    expect(pick(hall, { camera, ray: { origin: camera, direction: vec3(0, 0, 1) } })).toMatchObject(
      { kind: "equipment", entityKey: a1 },
    );
  });

  it("picks the Component whose key comes first on the edge between two cells", () => {
    // q1 and q2 share one line on the Rear_Panel of h1; their cells meet on the centre line.
    const rear = equipmentOf(geometry, h1).rearFace;
    expect(pick(hall, level(rear, rear.center.y), { components: [q1, q2] })).toMatchObject({
      kind: "component",
      componentKey: q1,
    });
  });
});

describe("pickRay: Links (Requirement 5, criterion 19)", () => {
  const hall = mainHall();
  // In the front aisle of Row 1, looking along it toward the cross aisle: no Rack ahead.
  const camera = vec3(2.3, EYE_HEIGHT, 0.6);
  const forward = vec3(1, 0, 0);
  const straight = { camera, ray: { origin: camera, direction: forward } };
  // The screen offset of a point at lateral offset dz and view depth D is
  // (f / aspect) * (dz / D) * width / 2 pixels; the camera's right is +z.
  const pixelsPerUnit = (1 / Math.tan(TEST_FOV_Y / 2) / TEST_ASPECT) * (WIDTH / 2);

  /** A vertical cable run at view depth `depth` and `pixels` to the right of the screen centre. */
  function verticalRun(depth: number, pixels: number): readonly Vec3[] {
    const z = camera.z + (pixels * depth) / pixelsPerUnit;
    return [vec3(camera.x + depth, 1.0, z), vec3(camera.x + depth, 2.2, z)];
  }

  it("picks a drawn Link just within 6 px of the pointer, and not one just beyond", () => {
    expect(LINK_PICK_TOLERANCE_PX).toBe(6);
    const inside = pick(hall, straight, { links: new Map([[cable1, verticalRun(2, 5.9)]]) });
    expect(inside).toMatchObject({ kind: "link", linkKey: cable1 });
    expect(inside?.kind === "link" && inside.pixelDistance).toBeCloseTo(5.9, 6);
    expect(inside?.distance).toBeCloseTo(Math.hypot(2, (5.9 * 2) / pixelsPerUnit), 9);

    const beyond = new Map([[cable1, verticalRun(2, 6.1)]]);
    expect(pick(hall, straight, { links: beyond })).toBeUndefined();
    // The screen's own tolerance replaces the default.
    expect(pick(hall, straight, { links: beyond }, screenFor(camera, forward, 10))).toMatchObject({
      kind: "link",
      linkKey: cable1,
    });
  });

  it("does not pick a Link that the draw set does not draw", () => {
    expect(pick(hall, straight, { links: new Map() })).toBeUndefined();
  });

  it("does not pick a Link behind the eye", () => {
    // Behind the eye, on the line through the pointer: projected without clipping, this run
    // would pass through the screen centre.
    const behind: readonly Vec3[] = [
      vec3(camera.x - 2, 1.0, camera.z),
      vec3(camera.x - 2, 2.2, camera.z),
    ];
    expect(pick(hall, straight, { links: new Map([[cable1, behind]]) })).toBeUndefined();
    expect(pick(hall, straight, { links: new Map([[cable1, verticalRun(2, 0)]]) })).toMatchObject({
      kind: "link",
      linkKey: cable1,
    });
  });

  it("picks the nearer of two Links at the same pixel distance, then the key first", () => {
    // Runs along the view axis project to the screen centre exactly: both 0 px from the pointer.
    const endOn = (depth: number): readonly Vec3[] => [
      vec3(camera.x + depth, camera.y, camera.z),
      vec3(camera.x + depth + 0.5, camera.y, camera.z),
    ];
    const nearerSecond = new Map([
      [cable1, endOn(3)],
      [cable2, endOn(2)],
    ]);
    expect(pick(hall, straight, { links: nearerSecond })).toMatchObject({
      kind: "link",
      linkKey: cable2,
      pixelDistance: 0,
    });
    const same = new Map([
      [cable2, endOn(2)],
      [cable1, endOn(2)],
    ]);
    expect(pick(hall, straight, { links: same })).toMatchObject({ kind: "link", linkKey: cable1 });
  });
});

describe("pickRay: Links in front of and behind surfaces", () => {
  const hall = mainHall();
  const { geometry, state } = hall;

  /** A short vertical run crossing the ray at `offset` metres of view depth past `t = 1`. */
  function runOnRay(ray: Ray, offset: number): readonly Vec3[] {
    const point = rayAt(ray, 1 + offset / length3(ray.direction));
    return [add3(point, vec3(0, -0.03, 0)), add3(point, vec3(0, 0.03, 0))];
  }

  it("picks a Link at an Equipment face within the depth slack, and the Equipment behind it", () => {
    const rear = equipmentOf(geometry, h1).rearFace;
    const aimed = aim(rear, rear.center.y);
    for (const [offset, kind] of [
      [-0.01, "link"],
      [LINK_DEPTH_SLACK / 2, "link"],
      [0.1, "equipment"],
    ] as const) {
      const hit = pick(hall, aimed, { links: new Map([[cable1, runOnRay(aimed.ray, offset)]]) });
      expect(hit?.kind).toBe(kind);
    }
  });

  it("picks a drawn Component unless a Link lies nearer by more than the depth slack", () => {
    const position = componentPosition(geometry, state, q1);
    if (position === undefined) throw new Error("q1 has no position");
    const camera = vec3(position.x, EYE_HEIGHT, 3.0);
    const aimed = { camera, ray: rayThrough(camera, position) };
    for (const [offset, kind] of [
      [-0.01, "component"],
      [-0.05, "link"],
    ] as const) {
      const hit = pick(hall, aimed, {
        components: [q1],
        links: new Map([[cable1, runOnRay(aimed.ray, offset)]]),
      });
      expect(hit?.kind).toBe(kind);
    }
  });
});
