// Feature: hall-polish, Property 1: Geometry agreement when units gain depth.
// For all Data_Hall Layouts and geometry options, each Equipment item's `frontFace` and
// `rearFace` lie on the front and rear planes of its own box, at least 15 mm behind the outer
// plane of the posts on that face (the Rack's `frontFace` or `rearFace`) and within the opening
// between the posts, with at least 2 mm between the boxes of neighbouring Rack_Slots; the centre
// of each drawn Equipment face picks that Equipment item through `pickRay`; each resolved
// Component's position lies on its Equipment face within that face's Component_Area; and each
// resolved Link's route begins at the position of its first connected Component and ends at the
// position of its second, with the Rack_Frame, set-back box, and rear fittings read from the one
// `placeHall` geometry.
//
// **Validates: Requirements 1.4, 1.5, 2.2**
//
// The Layouts come from `arbDataHallLayout` (standalone and declared, with empty Rack_Slots
// between and above the Equipment) and from `arbDisplayedState` (Components and Links, some
// across Rows, and at times dangling references). The pick ray starts 1 m in front of the face
// centre, inside the aisle, and runs along the face's inward normal, with every Component drawn.
import type { ComponentKey, EntityKey, LinkKey, PanelFace } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbPublicDeclarations } from "../../test/support/arb/declarations.js";
import {
  arbDataHallLayout,
  arbGeometryOptions,
  standaloneLayoutAndState,
} from "../../test/support/arb/geometry.js";
import { arbDisplayedState } from "../../test/support/arb/hall-state.js";
import { type PickScreen, pickRay } from "../navigation/pick.js";
import {
  type DisplayedState,
  fromLayoutAndState,
  isComponentResolved,
  isEquipmentResolved,
  isLinkResolved,
} from "../state/displayed-state.js";
import { COMPONENT_FACE_OFFSET, componentArea, componentPosition } from "./component-position.js";
import { routeLink } from "./link-route.js";
import { type EquipmentGeometry, type HallGeometry, placeHall } from "./place-hall.js";
import {
  add3,
  type Box3,
  dot3,
  type Mat4,
  type PlaneRect,
  planeRectLocal,
  scale3,
  sub3,
} from "./vec.js";

const NUM_RUNS = 150;
const TEST_TIMEOUT_MS = 120_000;
/** Floating-point slack, in metres. */
const EPS = 1e-9;
const MIN_SET_BACK = 0.015;
const MIN_SLOT_GAP = 0.002;
/** How far in front of the face centre the pick ray starts: inside every aisle of 1.2 m or more. */
const PICK_STAND_OFF = 1.0;

// biome-ignore format: keep the four columns on four lines
const IDENTITY: Mat4 = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];
const SCREEN: PickScreen = { viewProjection: IDENTITY, width: 1920, height: 1080 };

interface Case {
  state: DisplayedState;
  geometry: HallGeometry;
}

const fromLayout: fc.Arbitrary<DisplayedState> = arbDataHallLayout().map((hall) =>
  fromLayoutAndState(standaloneLayoutAndState(hall)),
);

const fromDeclarations: fc.Arbitrary<DisplayedState> = arbPublicDeclarations().chain((set) =>
  fc.boolean().chain((dangling) =>
    arbDisplayedState(set, {
      dangling,
      maxSlotCount: 48,
      maxRacksPerRow: 6,
      maxComponentsPerEntity: 3,
      maxLinksPerKind: 4,
    }),
  ),
);

const arbCase: fc.Arbitrary<Case> = fc
  .tuple(
    fc.oneof({ weight: 1, arbitrary: fromLayout }, { weight: 2, arbitrary: fromDeclarations }),
    arbGeometryOptions(),
  )
  .map(([state, options]) => ({ state, geometry: placeHall(state.layout, options) }));

/** The largest value of `dot(p, n)` over the box: the coordinate of its plane facing `n`. */
function boxPlane(box: Box3, n: { x: number; y: number; z: number }): number {
  return (
    Math.max(box.min.x * n.x, box.max.x * n.x) +
    Math.max(box.min.y * n.y, box.max.y * n.y) +
    Math.max(box.min.z * n.z, box.max.z * n.z)
  );
}

/** Whether the interiors of two boxes overlap by more than the slack. */
function overlaps(a: Box3, b: Box3): boolean {
  return (
    a.min.x < b.max.x - EPS &&
    b.min.x < a.max.x - EPS &&
    a.min.y < b.max.y - EPS &&
    b.min.y < a.max.y - EPS &&
    a.min.z < b.max.z - EPS &&
    b.min.z < a.max.z - EPS
  );
}

function expectFaceOnBox(face: PlaneRect, box: Box3, label: string): void {
  // The face lies on the box's plane that faces along its normal, and covers that side exactly.
  expect(Math.abs(dot3(face.center, face.normal) - boxPlane(box, face.normal)), label).toBeLessThan(
    1e-9,
  );
  expect(Math.abs(face.center.x - (box.min.x + box.max.x) / 2), label).toBeLessThan(EPS);
  expect(Math.abs(face.center.y - (box.min.y + box.max.y) / 2), label).toBeLessThan(EPS);
  expect(Math.abs(face.width - (box.max.x - box.min.x)), label).toBeLessThan(EPS);
  expect(Math.abs(face.height - (box.max.y - box.min.y)), label).toBeLessThan(EPS);
}

function checkEquipment(geometry: HallGeometry, e: EquipmentGeometry): void {
  const rack = geometry.racks.get(e.rack);
  expect(rack, `Rack of ${e.entityKey}`).toBeDefined();
  if (rack === undefined) return;
  const label = `${e.entityKey} in ${rack.id}`;

  expectFaceOnBox(e.frontFace, e.box, `${label} front`);
  expectFaceOnBox(e.rearFace, e.box, `${label} rear`);
  expect(e.frontFace.normal, label).toEqual(rack.frontFace.normal);
  expect(e.rearFace.normal, label).toEqual(rack.rearFace.normal);

  // At least 15 mm behind the posts' outer plane, at the front and at the rear.
  for (const [own, outer] of [
    [e.frontFace, rack.frontFace],
    [e.rearFace, rack.rearFace],
  ] as const) {
    const setBack = dot3(sub3(outer.center, own.center), outer.normal);
    expect(setBack, `${label} set-back`).toBeGreaterThanOrEqual(MIN_SET_BACK - EPS);
  }

  // Within the opening between the posts, the plinth top, and the top-cap bottom.
  const { posts, plinth, topCap, sidePanels } = rack.frame;
  for (const [a, b] of [
    [posts.frontLeft, posts.frontRight],
    [posts.rearLeft, posts.rearRight],
  ] as const) {
    const [low, high] = a.min.x <= b.min.x ? [a, b] : [b, a];
    expect(e.box.min.x, `${label} left of opening`).toBeGreaterThanOrEqual(low.max.x - EPS);
    expect(e.box.max.x, `${label} right of opening`).toBeLessThanOrEqual(high.min.x + EPS);
  }
  expect(e.box.min.y, `${label} above plinth`).toBeGreaterThanOrEqual(plinth.max.y - EPS);
  expect(e.box.max.y, `${label} below top cap`).toBeLessThanOrEqual(topCap.min.y + EPS);

  // The box shares no volume with any part of the Rack_Frame or the rear fittings.
  const parts: Box3[] = [
    ...sidePanels,
    posts.frontLeft,
    posts.frontRight,
    posts.rearLeft,
    posts.rearRight,
    plinth,
    topCap,
    ...rack.rearFittings.cableManagers,
    ...rack.rearFittings.powerStrips,
  ];
  for (const part of parts) expect(overlaps(e.box, part), `${label} overlaps frame`).toBe(false);
}

function checkSlotGaps(geometry: HallGeometry): void {
  const byRack = new Map<string, EquipmentGeometry[]>();
  for (const e of geometry.equipment.values()) {
    const list = byRack.get(e.rack) ?? [];
    list.push(e);
    byRack.set(e.rack, list);
  }
  for (const list of byRack.values()) {
    list.sort((a, b) => a.firstSlot - b.firstSlot);
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1];
      const next = list[i];
      if (prev === undefined || next === undefined) continue;
      expect(
        next.box.min.y - prev.box.max.y,
        `${prev.entityKey} / ${next.entityKey}`,
      ).toBeGreaterThanOrEqual(MIN_SLOT_GAP - EPS);
    }
  }
}

function checkPick(c: Case, key: EntityKey, face: PanelFace, components: Set<ComponentKey>): void {
  const e = c.geometry.equipment.get(key);
  if (e === undefined) return;
  const rect = face === "front" ? e.frontFace : e.rearFace;
  const origin = add3(rect.center, scale3(rect.normal, PICK_STAND_OFF));
  const hit = pickRay(
    c.geometry,
    c.state,
    { origin, direction: scale3(rect.normal, -1) },
    origin,
    { components, links: new Map<LinkKey, never>() },
    SCREEN,
  );
  expect(hit, `pick ${key} ${face}`).toBeDefined();
  if (hit === undefined) return;
  expect(hit.kind === "equipment" || hit.kind === "component", `pick ${key} ${face}`).toBe(true);
  if (hit.kind === "link") return;
  expect(hit.entityKey, `pick ${key} ${face}`).toBe(key);
  expect(hit.face, `pick ${key} ${face}`).toBe(face);
}

describe("Feature: hall-polish, Property 1: Geometry agreement when units gain depth", () => {
  it(
    "keeps the set-back boxes, picking, Component positions, and Link routes on one geometry",
    () => {
      let picked = 0;
      let emptySlotRacks = 0;
      let componentsPlaced = 0;
      let linksRouted = 0;
      let linksAcrossRows = 0;

      fc.assert(
        fc.property(arbCase, (c) => {
          const { state, geometry } = c;
          for (const rack of geometry.racks.values()) {
            if (rack.blankingSlots.length > 0) emptySlotRacks += 1;
          }
          for (const e of geometry.equipment.values()) checkEquipment(geometry, e);
          checkSlotGaps(geometry);

          const drawnComponents = new Set(state.components.keys());
          for (const key of geometry.equipment.keys()) {
            if (!isEquipmentResolved(state, key)) continue;
            checkPick(c, key, "front", drawnComponents);
            checkPick(c, key, "rear", drawnComponents);
            picked += 1;
          }

          for (const [key, component] of state.components) {
            const equipment = geometry.equipment.get(component.entityKey);
            const position = componentPosition(geometry, state, key);
            if (!isComponentResolved(state, key) || equipment === undefined) {
              expect(position, `${key} unresolved`).toBeUndefined();
              continue;
            }
            const area = componentArea(geometry, equipment, component.panelFace);
            if (area === undefined) {
              // An empty Component_Area places no Component of the face (hall-polish task 7.2).
              expect(position, `${key} on a face with an empty area`).toBeUndefined();
              continue;
            }
            expect(position, `${key} position`).toBeDefined();
            if (position === undefined) continue;
            const face = component.panelFace === "front" ? equipment.frontFace : equipment.rearFace;
            expect(area.face).toEqual(face);
            const { u, v, n } = planeRectLocal(face, position);
            expect(Math.abs(n - COMPONENT_FACE_OFFSET), `${key} off face`).toBeLessThan(EPS);
            expect(u, `${key} u`).toBeGreaterThanOrEqual(area.u0 - EPS);
            expect(u, `${key} u`).toBeLessThanOrEqual(area.u1 + EPS);
            expect(v, `${key} v`).toBeGreaterThanOrEqual(area.v0 - EPS);
            expect(v, `${key} v`).toBeLessThanOrEqual(area.v1 + EPS);
            // The Component_Area lies on the Equipment face.
            expect(area.u0).toBeGreaterThanOrEqual(-face.width / 2 - EPS);
            expect(area.u1).toBeLessThanOrEqual(face.width / 2 + EPS);
            expect(area.v0).toBeGreaterThanOrEqual(-face.height / 2 - EPS);
            expect(area.v1).toBeLessThanOrEqual(face.height / 2 + EPS);
            componentsPlaced += 1;
          }

          for (const [key, link] of state.links) {
            if (!isLinkResolved(state, key)) continue;
            const [first, second] = link.endpoints;
            const start = componentPosition(geometry, state, first);
            const end = componentPosition(geometry, state, second);
            if (start === undefined || end === undefined) continue;
            const route = routeLink(geometry, state, link, { route: "overhead-trays" });
            expect(route, `${key} route`).toBeDefined();
            if (route === undefined) continue;
            expect(route[0], `${key} start`).toEqual(start);
            expect(route[route.length - 1], `${key} end`).toEqual(end);
            linksRouted += 1;
            const rowOf = (k: ComponentKey) => {
              const entity = state.components.get(k)?.entityKey;
              const rack = entity === undefined ? undefined : geometry.equipment.get(entity)?.rack;
              return rack === undefined ? undefined : geometry.racks.get(rack)?.row;
            };
            if (rowOf(first) !== rowOf(second)) linksAcrossRows += 1;
          }
        }),
        { numRuns: NUM_RUNS },
      );

      expect(picked).toBeGreaterThan(0);
      expect(emptySlotRacks).toBeGreaterThan(0);
      expect(componentsPlaced).toBeGreaterThan(0);
      expect(linksRouted).toBeGreaterThan(0);
      expect(linksAcrossRows).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
