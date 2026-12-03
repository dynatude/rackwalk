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
  BETWEEN_POSTS_WIDTH,
  type CoolingUnit,
  type EquipmentGeometry,
  EYE_HEIGHT,
  type HallGeometry,
  isWalkable,
  RACK_FRAME,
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
  rayBoxInterval,
  rayThrough,
  scale3,
  type Vec3,
  vec3,
} from "../geometry/vec.js";
import { FACE_WIDTH, faceDesignLayout } from "../render-model/face-design.js";
import type { DisplayedState } from "../state/displayed-state.js";
import {
  type DrawnItems,
  LINK_DEPTH_SLACK,
  LINK_PICK_TOLERANCE_PX,
  type PickHit,
  type PickScreen,
  type PointerPick,
  pickPointer,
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
    // Above the top cap, the cable rises straight up from the end of its run across the top cap
    // into the tray (route[5] to route[6], hall-polish design choice 9). 2 mm beside that vertical
    // run, at 2.6 m and a view depth of about 1.2 m: about 1.5 px on screen, above the Rack top.
    const rise = route[5];
    if (rise === undefined) throw new Error("the cable route is short");
    const target = vec3(rise.x + 0.002, 2.6, rise.z);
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
// All three Rows are in one Zone_Block. Rows 1 and 2 are first and third in the block, so both
// stand on the near side, ending at the cross aisle, and their rear faces share one aisle (z 2.4
// to 3.6); the empty Row 3 is second and takes the far side. Every Rack has 16 Rack_Slots of 1.80 / 16 = 0.1125 m above the 0.08 m plinth
// (hall-polish design choice 11).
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
const SLOT_HEIGHT = (RACK_FRAME.slotsTop - RACK_FRAME.slotsBottom) / 16;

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
  // Second in the block, so on the far side: Row 2 comes third and stands behind Row 1.
  { id: "row-3", racks: [] },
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
];

function mainHall() {
  return fixedHall(ROWS, {
    components: [fixedComponent(q1, h1, "rear"), fixedComponent(q2, h1, "rear")],
    links: [fixedLink(cable1, q1, q2), fixedLink(cable2, q2, q1)],
    // The camera and ray positions below are computed for 1.2 m aisles, the minimum width
    // (the default is 2.0 m, hall-polish design choice 51).
    options: { aisleWidth: 1.2 },
  });
}

/** The centre height of a Rack_Slot of the 16-slot Racks. */
function slotY(slot: number): number {
  return RACK_FRAME.slotsBottom + (slot - 0.5) * SLOT_HEIGHT;
}

/** The height of the top edge of Rack_Slot `slot`, the bottom edge of the slot above it. */
function slotTop(slot: number): number {
  return RACK_FRAME.slotsBottom + slot * SLOT_HEIGHT;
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
    // The hit point lies on the Equipment face, 16 mm behind the Rack's outer plane.
    const placed = equipmentOf(geometry, h2);
    expect(front && planeRectLocal(placed.frontFace, front.point).n).toBeCloseTo(0, 9);
    expect(front && planeRectLocal(rackB.frontFace, front.point).n).toBeCloseTo(
      -RACK_FRAME.equipmentSetBack,
      9,
    );

    const rear = pick(hall, aim(rackB.rearFace, slotY(1)));
    expect(rear).toMatchObject({ kind: "equipment", entityKey: h2, face: "rear" });
    expect(rear && planeRectLocal(placed.rearFace, rear.point).n).toBeCloseTo(0, 9);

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

  it("picks nothing on a post or the side wall of the recess (hall-polish Requirement 1, criterion 5)", () => {
    const face = rackB.frontFace;
    // On the front post, at h1's slot height: the crossing lies outside the opening.
    const onPost = level(face, slotY(2));
    const postU = BETWEEN_POSTS_WIDTH / 2 + RACK_FRAME.postWidth / 2;
    const shifted = add3(onPost.camera, scale3(face.right, postU));
    expect(
      pick(hall, { camera: shifted, ray: { ...onPost.ray, origin: shifted } }),
    ).toBeUndefined();
    // Through the opening beside the box, sideways into the side wall of the recess: the ray
    // crosses the outer plane at u = 0.236 m and the Equipment plane at u = 0.244 m.
    const outerU = 0.236;
    const entry = add3(
      add3(face.center, scale3(face.up, slotY(2) - face.center.y)),
      scale3(face.right, outerU),
    );
    const inward = add3(
      scale3(face.normal, -RACK_FRAME.equipmentSetBack),
      scale3(face.right, 0.008),
    );
    const camera = add3(entry, scale3(inward, -30));
    expect(pick(hall, { camera, ray: { origin: camera, direction: inward } })).toBeUndefined();
    // The same ray shifted 0.010 m toward the centre lands inside h1's face.
    const inside = add3(camera, scale3(face.right, -0.01));
    expect(
      pick(hall, { camera: inside, ray: { origin: inside, direction: inward } }),
    ).toMatchObject({
      kind: "equipment",
      entityKey: h1,
    });
  });

  it("picks nothing where the ray enters over a unit but meets the Equipment plane above it", () => {
    // Upward: the outer plane 4 mm below the top of h1's slot, the Equipment plane 8 mm higher,
    // in the empty Rack_Slot 3, whose Blanking_Panel stands in front of open space.
    for (const face of [rackB.frontFace, rackB.rearFace]) {
      const entry = add3(face.center, scale3(face.up, slotTop(2) - 0.004 - face.center.y));
      const inward = add3(
        scale3(face.normal, -RACK_FRAME.equipmentSetBack),
        scale3(face.up, 0.008),
      );
      const camera = add3(entry, scale3(inward, -30));
      expect(pick(hall, { camera, ray: { origin: camera, direction: inward } })).toBeUndefined();
    }
  });

  it("picks nothing where the ray crosses a Blanking_Panel on its way to the unit below", () => {
    // Downward: the outer plane 4 mm into the empty Rack_Slot 3, the Equipment plane 8 mm lower,
    // on h1's face.
    const face = rackB.frontFace;
    const entry = add3(face.center, scale3(face.up, slotTop(2) + 0.004 - face.center.y));
    const inward = add3(scale3(face.normal, -RACK_FRAME.equipmentSetBack), scale3(face.up, -0.008));
    const camera = add3(entry, scale3(inward, -30));
    expect(pick(hall, { camera, ray: { origin: camera, direction: inward } })).toBeUndefined();
  });

  it("picks nothing through a Rack's side or top, and hides what lies behind", () => {
    // From the outer end of Row 1, through its Cooling_Unit (the 0.6 m before Rack B, which a
    // pick passes), into the side of Rack B, on a line that goes on to cs1 in Rack C. The line
    // meets the side of Rack B (z 1.2..2.2 with the 1.0 m Rack depth) at z = 1.9 and the rear
    // plane of Rack C, at z = 3.4, at its centre line, 0.9 m along x from Rack B's outer side,
    // inside the opening between the posts.
    const x0 = rackB.box.min.x;
    const side = vec3(x0 - 0.6, slotY(1), 0.9);
    const direction = vec3(0.6, 0, 1);
    expect(rackC.rearFace.center.x - x0).toBeCloseTo(0.9, 9);
    expect(pick(hall, { camera: side, ray: { origin: side, direction } })).toBeUndefined();
    const beyond = rayAt({ origin: side, direction }, 1.9);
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
    // From eye height, the nearest point of the 1-slot face is its top edge, 2 mm below the top
    // of Rack_Slot 1 (0.08 + 0.1125 m): 1.4095 m lower.
    const drop = EYE_HEIGHT - (panel.center.y + panel.height / 2);
    expect(drop).toBeCloseTo(1.4095, 12);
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

  it("picks nothing in the 4 mm gap between the boxes of two Rack_Slots", () => {
    // h2 (slot 1) and h1 (slot 2) no longer share an edge: their boxes leave 4 mm open at the
    // top of slot 1 (hall-polish design choice 11), and the Rack is hit there.
    expect(pick(hall, level(rackB.frontFace, slotTop(1)))).toBeUndefined();
    expect(pick(hall, level(rackB.rearFace, slotTop(1)))).toBeUndefined();
  });

  it("picks nothing on the side panels where two Racks meet", () => {
    // Rack B stands first in the Row, Rack A comes first in code-unit order; the ray on their
    // shared edge meets the side panels, which hide a1.
    expect(rackA.box.min.x).toBe(rackB.box.max.x);
    const camera = vec3(rackA.box.min.x, slotY(1), rackA.frontFace.center.z - 0.6);
    expect(
      pick(hall, { camera, ray: { origin: camera, direction: vec3(0, 0, 1) } }),
    ).toBeUndefined();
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

  it("ends a ray through the slot gap at the Rack_Core, 16 mm behind the outer plane", () => {
    // hall-polish Requirement 38, criteria 1, 2, and 4; design choice 41. The 4 mm gap at the top
    // of slot 1 of Rack B: the ray crosses the outer plane at 0.6 m and meets the Rack_Core's
    // front at 0.616 m, so a Link up to LINK_DEPTH_SLACK behind the Rack_Core is still picked and
    // one further behind is hidden.
    const rackB = rackOf(geometry, "B");
    const aimed = level(rackB.frontFace, slotTop(1));
    const setBack = RACK_FRAME.equipmentSetBack;
    const at = (depth: number): readonly Vec3[] => {
      const point = rayAt(aimed.ray, 0.6 + depth);
      return [add3(point, vec3(0, -0.001, 0)), add3(point, vec3(0, 0.001, 0))];
    };
    for (const [depth, kind] of [
      [setBack + LINK_DEPTH_SLACK - 0.002, "link"],
      [setBack + LINK_DEPTH_SLACK + 0.01, undefined],
    ] as const) {
      expect(pick(hall, aimed, { links: new Map([[cable1, at(depth)]]) })?.kind).toBe(kind);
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

describe("pickPointer: Decoration and the floor (hall-polish Requirement 1, criterion 6; Requirement 15, criterion 10)", () => {
  const hall = mainHall();
  const { geometry, state } = hall;
  const rackB = rackOf(geometry, "B");
  const none: DrawnItems = { components: new Set(), links: new Map() };

  function pointer(aimed: { camera: Vec3; ray: Ray }): PointerPick | undefined {
    return pickPointer(
      geometry,
      state,
      aimed.ray,
      aimed.camera,
      none,
      screenFor(aimed.camera, aimed.ray.direction),
    );
  }

  /** Row 1's Cooling_Unit: before Rack B at the start of the Row, x 1.2 to 1.8, z 1.2 to 2.4. */
  function rowOneCoolingUnit(): CoolingUnit {
    const unit = geometry.decoration.coolingUnits.find(
      (u) =>
        u.box.max.x <= rackB.box.min.x + 1e-9 &&
        u.box.min.z < (rackB.box.min.z + rackB.box.max.z) / 2 &&
        (rackB.box.min.z + rackB.box.max.z) / 2 < u.box.max.z,
    );
    if (unit === undefined) throw new Error("Row 1 has no Cooling_Unit before Rack B");
    return unit;
  }

  it("returns the Hall_Item that pickRay picks", () => {
    const aimed = aim(rackB.frontFace, slotY(2));
    expect(pointer(aimed)).toEqual(pick(hall, aimed));
    expect(pointer(aimed)).toMatchObject({ kind: "equipment", entityKey: h1 });
  });

  it("returns the floor point of the Walkable_Area that the ray meets", () => {
    const camera = vec3(rackB.frontFace.center.x, EYE_HEIGHT, 0.6);
    const target = vec3(camera.x, 0, 0.3);
    const hit = pointer({ camera, ray: rayThrough(camera, target) });
    expect(hit?.kind).toBe("floor");
    expect(hit?.point.x).toBeCloseTo(target.x, 9);
    expect(hit?.point.y).toBe(0);
    expect(hit?.point.z).toBeCloseTo(target.z, 9);
    expect(hit?.distance).toBeCloseTo(length3(vec3(0, EYE_HEIGHT, 0.3)), 9);
  });

  // hall-polish Requirement 45, criteria 3 and 4: the floor counts only where it is the first
  // surface on the ray, so a Cooling_Unit or a Light_Fixture before it stops the floor test.
  it("returns no floor point behind a Cooling_Unit, and the floor point beside it", () => {
    const unit = rowOneCoolingUnit();
    const x = (unit.box.min.x + unit.box.max.x) / 2;
    const camera = vec3(x, EYE_HEIGHT, 0.6);
    // Into the rear aisle between Rows 1 and 2, beyond Row 1's Cooling_Unit.
    const ray = rayThrough(camera, vec3(x, 0, 2.9));
    expect(rayBoxInterval(ray, unit.box)).not.toBeNull();
    expect(pick(hall, { camera, ray })).toBeUndefined();
    expect(pointer({ camera, ray })).toBeUndefined();
    // The same floor point from a camera beyond the unit's end, so the ray misses the unit.
    const beside = vec3(unit.box.min.x - 0.6, EYE_HEIGHT, 2.9);
    const besideRay = rayThrough(beside, vec3(x, 0, 2.9));
    expect(rayBoxInterval(besideRay, unit.box)).toBeNull();
    expect(pointer({ camera: beside, ray: besideRay })).toMatchObject({
      kind: "floor",
      point: { y: 0 },
    });
    expect(pointer({ camera: beside, ray: besideRay })?.point.z).toBeCloseTo(2.9, 9);
  });

  it("returns no floor point below a Light_Fixture that the ray meets first", () => {
    const fixture = geometry.decoration.lightFixtures.find((f) =>
      isWalkable(geometry, { x: f.from.x, z: f.from.z }),
    );
    if (fixture === undefined) throw new Error("no Light_Fixture over walkable floor");
    const camera = vec3(fixture.from.x, fixture.box.max.y + 0.1, fixture.from.z);
    const ray: Ray = { origin: camera, direction: vec3(0, -1, 0) };
    expect(rayBoxInterval(ray, fixture.box)).not.toBeNull();
    expect(pointer({ camera, ray })).toBeUndefined();
    // From the eye height under the fixture, the floor below is the first surface.
    const under = vec3(fixture.from.x, EYE_HEIGHT, fixture.from.z);
    expect(
      pointer({ camera: under, ray: { origin: under, direction: vec3(0, -1, 0) } }),
    ).toMatchObject({
      kind: "floor",
      point: { x: fixture.from.x, y: 0, z: fixture.from.z },
    });
  });

  it("returns no floor point under a Cooling_Unit, behind a Rack, or above the camera", () => {
    const unit = rowOneCoolingUnit();
    const over = vec3(
      (unit.box.min.x + unit.box.max.x) / 2,
      3.0,
      (unit.box.min.z + unit.box.max.z) / 2,
    );
    expect(
      pointer({ camera: over, ray: { origin: over, direction: vec3(0, -1, 0) } }),
    ).toBeUndefined();

    // Over Rack B's top into the rear aisle: the Rack's top hides the floor behind it.
    const above = vec3(rackB.frontFace.center.x, 3.0, 1.0);
    expect(
      pointer({ camera: above, ray: { origin: above, direction: vec3(0, -1, 0.8) } }),
    ).toBeUndefined();

    const camera = vec3(rackB.frontFace.center.x, EYE_HEIGHT, 0.6);
    expect(
      pointer({ camera, ray: { origin: camera, direction: vec3(0, 1, -0.2) } }),
    ).toBeUndefined();
  });
});

describe("pickRay: the Power_Button pick target (hall-polish Requirement 36, criterion 2)", () => {
  // One Row with 4 m aisles, so a camera beyond Interaction_Distance still stands in the aisle.
  const hall = fixedHall(
    [{ id: "row-1", racks: [{ id: "B", position: 1, slotCount: 16, placements: [[h2, 1, 1]] }] }],
    { options: { aisleWidth: 4 } },
  );
  const placed = equipmentOf(hall.geometry, h2);
  const face = placed.frontFace;
  const ring = faceDesignLayout(face.height, {
    lowerLine: { kind: "none" },
    kindTag: false,
    powerButton: true,
    typeAccent: false,
    patternDetails: [],
  }).powerButton?.ring;
  if (ring === undefined) throw new Error("no Power_Button");
  const ringU = (((ring.x0 + ring.x1) / 2) * face.width) / FACE_WIDTH;

  /** A ray straight at the face-local (u, v) of `rect`, from `standoff` in front of it. */
  function at(rect: PlaneRect, u: number, v: number, standoff = 0.6) {
    const point = add3(add3(rect.center, scale3(rect.right, u)), scale3(rect.up, v));
    const camera = add3(point, scale3(rect.normal, standoff));
    return { camera, ray: { origin: camera, direction: scale3(rect.normal, -1) } };
  }
  function pickWith(aimed: { camera: Vec3; ray: Ray }, hasPowerButton?: (k: EntityKey) => boolean) {
    const drawn: DrawnItems = {
      components: new Set(),
      links: new Map(),
      ...(hasPowerButton === undefined ? {} : { hasPowerButton }),
    };
    return pickRay(
      hall.geometry,
      hall.state,
      aimed.ray,
      aimed.camera,
      drawn,
      screenFor(aimed.camera, aimed.ray.direction),
    );
  }
  const onlyH2 = (key: EntityKey) => key === h2;

  it("hits the Power_Button on its ring, within and beyond Interaction_Distance", () => {
    expect(pickWith(at(face, ringU, 0), onlyH2)).toMatchObject({
      kind: "equipment",
      entityKey: h2,
      face: "front",
      powerButton: true,
      withinInteractionDistance: true,
    });
    expect(pickWith(at(face, ringU, face.height * 0.45), onlyH2)).toMatchObject({
      powerButton: true,
    });
    expect(pickWith(at(face, ringU, 0, 3.5), onlyH2)).toMatchObject({
      powerButton: true,
      withinInteractionDistance: false,
    });
  });

  it("is a press on the face elsewhere, without a Power_Button, and on the rear", () => {
    const centre = pickWith(at(face, 0, 0), onlyH2);
    expect(centre).toMatchObject({ kind: "equipment", entityKey: h2 });
    expect(centre && "powerButton" in centre).toBe(false);
    for (const hit of [
      pickWith(at(face, ringU, 0)),
      pickWith(at(face, ringU, 0), () => false),
      pickWith(at(placed.rearFace, -ringU, 0), onlyH2),
    ]) {
      expect(hit).toMatchObject({ kind: "equipment", entityKey: h2 });
      expect(hit && "powerButton" in hit).toBe(false);
    }
  });
});
