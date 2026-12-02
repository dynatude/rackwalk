// Feature: hall-view, Property 18: Drawn Components are the visible in-distance on-layer Components.
// For all displayed states, settings of the View_Layers, Component_Draw_Distances, and camera
// positions, `visibleComponents` contains every Component on a Front_Panel or Rear_Panel that is
// not in Interactive_Mode whose Component_Kind an Extension of an on View_Layer declares, that lies
// within the effective Component_Draw_Distance of the camera, and that the reference model says
// the camera's view can show; and every Component it returns is on an on View_Layer and within the
// effective Component_Draw_Distance. Occlusion between drawn Components is the GPU depth test,
// verified by example and benchmark, not by this property.
//
// **Validates: Requirements 10.1, 10.16, 10.20**
//
// Each case is a set of public declarations (`arbPublicDeclarations`), a displayed state over it
// (`arbDisplayedState`, a quarter of them with references that do not resolve), geometry options,
// stored Rackwalk_Settings (a Component_Draw_Distance from 2 to 40 m, the Reduced_Detail_Mode on
// or off), a random set of on View_Layers, and a camera. Most cameras stand in front of or behind
// a random Component's face and look roughly at it, so that Components in view and in distance are
// common; the rest are `arbCamera` cameras anywhere in and around the hall.
//
// The oracle, which shares no code with the draw set:
// - A Component is on a panel when it is resolved and its entity's Equipment item is resolved and
//   placed, so `componentPosition` gives its position.
// - The camera's view can show it when the face of its Equipment that its Panel_Face names is
//   turned toward the camera and its position lies in the view frustum (`facesCamera`,
//   `isPointInView` of the reference camera-view model). The Component is a small shape around
//   that point, so this is a part of what the view can show, which is enough for the "contains"
//   half.
// - Its kind is on when an Extension whose View_Layer is in the on set declares it, or when an
//   Extension without a View_Layer declares it: such an Extension has no View_Layer to turn off
//   (design choice 28; decisions item 37).
// - The effective Component_Draw_Distance is the stored one, or the smaller of it and 4 m while
//   the Reduced_Detail_Mode is on (design choice 16).
//
// `visibleComponents` has no input for Interactive_Mode: a panel in Interactive_Mode is DOM docked
// beside the viewport (design choice 22), and Requirement 10, criterion 1 still draws the on-layer
// in-distance Components on the face. The property therefore holds over every panel here.
import type { ComponentKey, ExtensionDeclarationPublic, KindName } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbPublicDeclarations } from "../../test/support/arb/declarations.js";
import {
  arbCamera,
  arbGeometryOptions,
  arbLens,
  type Camera,
  facesCamera,
  isPointInView,
} from "../../test/support/arb/geometry.js";
import { arbDisplayedState } from "../../test/support/arb/hall-state.js";
import { componentFace, componentPosition } from "../geometry/component-position.js";
import { type HallGeometry, placeHall } from "../geometry/place-hall.js";
import { add3, distance3, scale3, type Vec3, vec3 } from "../geometry/vec.js";
import { COMPONENT_DRAW_DISTANCE_RANGE } from "../settings/settings.js";
import { type DisplayedState, isEquipmentResolved } from "../state/displayed-state.js";
import {
  effectiveDrawDistance,
  REDUCED_DETAIL_DRAW_DISTANCE,
  renderSettings,
  visibleComponents,
} from "./draw-set.js";

/** A number from `min` to `max` in thousandths. */
const thousandths = (min: number, max: number): fc.Arbitrary<number> =>
  fc.integer({ min: Math.round(min * 1000), max: Math.round(max * 1000) }).map((n) => n / 1000);

interface Placed {
  key: ComponentKey;
  kind: KindName;
  position: Vec3;
  normal: Vec3;
  right: Vec3;
  faceTowardCamera: (eye: Vec3) => boolean;
}

/** The Components on a panel, with their positions and faces (see the file header). */
function placedComponents(state: DisplayedState, geometry: HallGeometry): Placed[] {
  const out: Placed[] = [];
  for (const [key, component] of state.components) {
    if (!isEquipmentResolved(state, component.entityKey)) continue;
    const position = componentPosition(geometry, state, key);
    const placed = componentFace(geometry, state, key);
    if (position === undefined || placed === undefined) continue;
    const { face } = placed;
    out.push({
      key,
      kind: component.kind,
      position,
      normal: face.normal,
      right: face.right,
      faceTowardCamera: (eye) => facesCamera(face, eye),
    });
  }
  return out;
}

/** A camera in front of (or, at times, behind) the Component's face, looking roughly at it. */
function arbCameraNear(target: Placed): fc.Arbitrary<Camera> {
  return fc
    .record({
      out: fc.oneof(
        { weight: 5, arbitrary: thousandths(0.1, 15) },
        { weight: 1, arbitrary: thousandths(-3, -0.1) },
      ),
      lateral: thousandths(-3, 3),
      y: fc.oneof(fc.constant(1.6), thousandths(0.2, 2.8)),
      jitter: fc.oneof(fc.constant(0), thousandths(-0.8, 0.8)),
      lens: arbLens(),
    })
    .map(({ out, lateral, y, jitter, lens }) => {
      const floor = add3(
        add3(target.position, scale3(target.normal, out)),
        scale3(target.right, lateral),
      );
      const eye = vec3(floor.x, y, floor.z);
      const heading = Math.atan2(target.position.x - eye.x, target.position.z - eye.z) + jitter;
      return { ...lens, pose: { position: eye, heading, pitch: 0 } };
    });
}

/** Whether the kind is on: declared by an Extension whose View_Layer is on or that has none. */
function kindOn(
  decls: readonly ExtensionDeclarationPublic[],
  layersOn: ReadonlySet<string>,
  kind: KindName,
): boolean {
  const owner = decls.find((d) => d.componentKinds.some((k) => k.name === kind));
  return owner !== undefined && (owner.viewLayer === undefined || layersOn.has(owner.name));
}

const arbCase = arbPublicDeclarations()
  .chain((set) =>
    fc.record({
      decls: fc.constant(set.declarations),
      state: fc.oneof(
        { weight: 3, arbitrary: arbDisplayedState(set, { maxComponentsPerEntity: 3 }) },
        { weight: 1, arbitrary: arbDisplayedState(set, { dangling: true }) },
      ),
      options: arbGeometryOptions(),
      stored: fc.record({
        componentDrawDistance: fc.oneof(
          fc.constantFrom(COMPONENT_DRAW_DISTANCE_RANGE.min, 10, COMPONENT_DRAW_DISTANCE_RANGE.max),
          thousandths(COMPONENT_DRAW_DISTANCE_RANGE.min, COMPONENT_DRAW_DISTANCE_RANGE.max),
        ),
        reducedDetailMode: fc.boolean(),
      }),
      layersOn: fc
        .subarray([...set.declarations.map((d) => d.name), "Not-An-Extension"])
        .map((names) => new Set(names)),
    }),
  )
  .chain((c) => {
    const geometry = placeHall(c.state.layout, c.options);
    const placed = placedComponents(c.state, geometry);
    const camera =
      placed.length === 0
        ? arbCamera(geometry)
        : fc.oneof(
            { weight: 1, arbitrary: arbCamera(geometry) },
            { weight: 3, arbitrary: fc.constantFrom(...placed).chain(arbCameraNear) },
          );
    return camera.map((cam) => ({ ...c, geometry, placed, camera: cam }));
  });

describe("Feature: hall-view, Property 18: Drawn Components are the visible in-distance on-layer Components", () => {
  it("draws every shown on-layer Component within the effective distance, and nothing off-layer or beyond it", () => {
    const seen = { expected: 0, offLayer: 0, beyond: 0, rear: 0, reducedShortened: 0 };
    fc.assert(
      fc.property(arbCase, ({ decls, state, geometry, placed, stored, layersOn, camera }) => {
        const settings = renderSettings(stored, layersOn, decls);
        const maxDistance = stored.reducedDetailMode
          ? Math.min(stored.componentDrawDistance, REDUCED_DETAIL_DRAW_DISTANCE)
          : stored.componentDrawDistance;
        expect(effectiveDrawDistance(stored)).toBe(maxDistance);
        expect(settings).toEqual({
          effectiveDrawDistance: maxDistance,
          layersOn,
          reducedDetail: stored.reducedDetailMode,
          declarations: decls,
        });

        const eye = camera.pose.position;
        const actual = visibleComponents(state, geometry, camera, settings);
        const drawn = new Set(actual);
        expect(drawn.size, "no Component is returned twice").toBe(actual.length);

        const byKey = new Map(placed.map((p) => [p.key, p]));
        for (const p of placed) {
          const shown = p.faceTowardCamera(eye) && isPointInView(camera, p.position);
          const on = kindOn(decls, layersOn, p.kind);
          const distance = distance3(eye, p.position);
          const within = distance <= maxDistance;
          if (shown && on && within) {
            seen.expected += 1;
            if (state.components.get(p.key)?.panelFace === "rear") seen.rear += 1;
            expect(drawn.has(p.key), `missing ${p.key}`).toBe(true);
          }
          if (shown && !on && within) seen.offLayer += 1;
          if (shown && on && !within) seen.beyond += 1;
          if (
            shown &&
            on &&
            stored.reducedDetailMode &&
            distance > maxDistance &&
            distance <= stored.componentDrawDistance
          ) {
            seen.reducedShortened += 1;
          }
        }

        for (const key of actual) {
          const p = byKey.get(key);
          expect(p, `${key} is a Component on a panel`).toBeDefined();
          if (p === undefined) continue;
          expect(kindOn(decls, layersOn, p.kind), `${key} is on an on View_Layer`).toBe(true);
          expect(distance3(eye, p.position), `${key} is within the distance`).toBeLessThanOrEqual(
            maxDistance,
          );
        }
      }),
      // 500 runs: at 200, the runs that see an off-layer, a rear, or a reduced-shortened
      // Component in view numbered as few as 1 to 3 over 20 seeds, so a coverage check below
      // failed now and then on an unlucky seed. Each run takes about 3 ms.
      { numRuns: 500 },
    );
    // No half of the property was vacuous across the runs.
    expect(seen.expected).toBeGreaterThan(0);
    expect(seen.rear).toBeGreaterThan(0);
    expect(seen.offLayer).toBeGreaterThan(0);
    expect(seen.beyond).toBeGreaterThan(0);
    expect(seen.reducedShortened).toBeGreaterThan(0);
  });
});
