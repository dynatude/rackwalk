// Feature: hall-view, Property 19: Drawn Links are the visible on-layer Links.
// For all displayed states, settings of the View_Layers, and camera positions, `visibleLinks`
// contains every Link of the current Data_Hall whose Link_Kind an Extension of an on View_Layer
// declares and that the reference model says the camera's view can show at any distance; and
// every Link it returns is of an on View_Layer. Occlusion is the GPU depth test, not this property.
//
// **Validates: Requirements 10.6, 10.17, 10.21**
//
// The oracle routes each Link with `routeLink` along the route its Link_Kind declares and asks
// the reference camera-view model (`isPolylineInView`, test/support/arb/geometry.ts) whether some
// part of the route lies in the view. A Link_Kind is on while the first declaration that names it
// has no View_Layer or has its Extension name in `layersOn`; a kind that no given declaration
// names is always on (design choice 28). A Link counts as resolved while both endpoint Components
// and their entities are held, checked here without `isLinkResolved`.
//
// No distance test applies (Requirement 10, criterion 6): the same cameras give the same Links at
// every effective Component_Draw_Distance, including 0 and with the Reduced_Detail_Mode on, and
// some cameras are pulled back 20 m to 2 km along their heading with a far plane beyond the hall,
// so Links far outside any Component_Draw_Distance must still be drawn. Some cameras are aimed at
// a point of a route, so in-view Links are common. View_Layer display names are mixed into
// `layersOn` as decoys, a suffix of the declarations is left out in some cases so some kinds are
// undeclared, and half the states hold unresolved references.
import type { ExtensionDeclarationPublic, KindName, Link, LinkKey } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbPublicDeclarations,
  type PublicDeclarationSet,
} from "../../test/support/arb/declarations.js";
import {
  arbCamera,
  arbFloorSample,
  arbGeometryOptions,
  arbLens,
  type Camera,
  cameraBasis,
  isPolylineInView,
} from "../../test/support/arb/geometry.js";
import { arbDisplayedState } from "../../test/support/arb/hall-state.js";
import { routeLink } from "../geometry/link-route.js";
import { type HallGeometry, placeHall } from "../geometry/place-hall.js";
import { add3, distance3, scale3, type Vec3, vec3 } from "../geometry/vec.js";
import type { DisplayedState } from "../state/displayed-state.js";
import { drawnItems, type RenderSettings, visibleLinkRoutes, visibleLinks } from "./draw-set.js";

const NUM_RUNS = 150;
const TEST_TIMEOUT_MS = 120_000;

interface BaseCase {
  set: PublicDeclarationSet;
  state: DisplayedState;
  geometry: HallGeometry;
  /** How many declarations, from the first, the draw set is given. */
  declCount: number;
  /** Extension names whose View_Layer is on. */
  layers: string[];
  /** View_Layer display names mixed into `layersOn`; they must turn nothing on. */
  decoys: string[];
  drawDistance: number;
  reducedDetail: boolean;
}

interface Case extends BaseCase {
  cameras: Camera[];
}

/** The route points of every Link that has a route, under the declarations of the whole set. */
function allRoutePoints(base: BaseCase): Vec3[] {
  const points: Vec3[] = [];
  for (const link of base.state.links.values()) {
    const route = routeLink(base.geometry, base.state, link, { route: "overhead-trays" });
    if (route !== undefined) points.push(...route);
  }
  return points;
}

/** A camera at a floor sample, aimed level at the point. */
function arbAimedCamera(geometry: HallGeometry, points: readonly Vec3[]): fc.Arbitrary<Camera> {
  return fc
    .record({
      floor: arbFloorSample(geometry),
      target: fc.constantFrom(...points),
      lens: arbLens(),
      y: fc.integer({ min: 100, max: 3500 }).map((mm) => mm / 1000),
    })
    .map(({ floor, target, lens, y }) => ({
      ...lens,
      pose: {
        position: vec3(floor.point.x, y, floor.point.z),
        heading: Math.atan2(target.x - floor.point.x, target.z - floor.point.z),
        pitch: 0,
      },
    }));
}

/** The camera moved `distance` metres back along its heading, with the far plane beyond the hall. */
function pulledBack(camera: Camera, distance: number): Camera {
  const { forward } = cameraBasis(camera);
  return {
    ...camera,
    far: Math.max(camera.far, distance + 500),
    pose: {
      position: add3(camera.pose.position, scale3(forward, -distance)),
      heading: camera.pose.heading,
      pitch: camera.pose.pitch,
    },
  };
}

function arbCameras(base: BaseCase): fc.Arbitrary<Camera[]> {
  const points = allRoutePoints(base);
  const near = arbCamera(base.geometry);
  const options: fc.WeightedArbitrary<Camera>[] = [{ weight: 2, arbitrary: near }];
  if (points.length > 0) {
    const aimed = arbAimedCamera(base.geometry, points);
    options.push({ weight: 3, arbitrary: aimed });
    options.push({
      weight: 2,
      arbitrary: fc
        .tuple(aimed, fc.integer({ min: 20, max: 2000 }))
        .map(([camera, distance]) => pulledBack(camera, distance)),
    });
  }
  return fc.array(fc.oneof(...options), { minLength: 1, maxLength: 3 });
}

const arbCase: fc.Arbitrary<Case> = arbPublicDeclarations()
  .chain((set) => {
    const layered = set.declarations.filter((d) => d.viewLayer !== undefined);
    return fc.record({
      set: fc.constant(set),
      state: fc.boolean().chain((dangling) => arbDisplayedState(set, { dangling })),
      options: arbGeometryOptions(),
      declCount: fc.oneof(
        { weight: 3, arbitrary: fc.constant(set.declarations.length) },
        { weight: 1, arbitrary: fc.integer({ min: 0, max: set.declarations.length }) },
      ),
      layers: fc.subarray(layered.map((d) => d.name)),
      decoys: fc.subarray(layered.map((d) => d.viewLayer ?? "")),
      drawDistance: fc.integer({ min: 0, max: 50 }),
      reducedDetail: fc.boolean(),
    });
  })
  .map(({ options, ...rest }) => ({ ...rest, geometry: placeHall(rest.state.layout, options) }))
  .chain((base) => arbCameras(base).map((cameras) => ({ ...base, cameras })));

/** The declaration that decides a Link_Kind: the first that names it, if any. */
function declaringExtension(
  decls: readonly ExtensionDeclarationPublic[],
  kind: KindName,
): ExtensionDeclarationPublic | undefined {
  return decls.find((d) => d.linkKinds.some((k) => k.name === kind));
}

function layerOn(
  decls: readonly ExtensionDeclarationPublic[],
  layers: ReadonlySet<string>,
  kind: KindName,
): boolean {
  const decl = declaringExtension(decls, kind);
  return decl === undefined || decl.viewLayer === undefined || layers.has(decl.name);
}

function routeOf(
  base: BaseCase,
  decls: readonly ExtensionDeclarationPublic[],
  link: Link,
): Vec3[] | undefined {
  const linkKind = declaringExtension(decls, link.kind)?.linkKinds.find(
    (k) => k.name === link.kind,
  );
  return routeLink(base.geometry, base.state, link, linkKind ?? { route: "overhead-trays" });
}

function resolved(state: DisplayedState, link: Link): boolean {
  return link.endpoints.every((end) => {
    const component = state.components.get(end);
    return component !== undefined && state.entities.has(component.entityKey);
  });
}

describe("Feature: hall-view, Property 19: Drawn Links are the visible on-layer Links", () => {
  it(
    "draws every on-layer Link whose route the camera can show, at any distance, and no off-layer Link",
    () => {
      let inViewDrawn = 0;
      let offLayerInView = 0;
      let farDrawn = 0;
      let unresolvedLinks = 0;

      fc.assert(
        fc.property(arbCase, (c) => {
          const decls = c.set.declarations.slice(0, c.declCount);
          const layers = new Set(c.layers);
          const settings: RenderSettings = {
            effectiveDrawDistance: c.reducedDetail ? Math.min(c.drawDistance, 4) : c.drawDistance,
            layersOn: new Set([...c.layers, ...c.decoys]),
            reducedDetail: c.reducedDetail,
            declarations: decls,
          };
          const noDistance: RenderSettings = {
            ...settings,
            effectiveDrawDistance: 0,
            reducedDetail: true,
          };
          const linkOrder = [...c.state.links.keys()];

          for (const camera of c.cameras) {
            const routes = visibleLinkRoutes(c.state, c.geometry, camera, settings);
            const keys = visibleLinks(c.state, c.geometry, camera, settings);
            expect(keys).toEqual([...routes.keys()]);
            expect(drawnItems(c.state, c.geometry, camera, settings).links).toEqual(routes);
            // No distance test: the Component_Draw_Distance changes nothing.
            expect(visibleLinks(c.state, c.geometry, camera, noDistance)).toEqual(keys);
            // In the order of `state.links`.
            const positions = keys.map((k) => linkOrder.indexOf(k));
            expect(positions).toEqual([...positions].sort((a, b) => a - b));

            const drawn = new Set<LinkKey>(keys);
            const eye = camera.pose.position;
            for (const [key, link] of c.state.links) {
              const on = layerOn(decls, layers, link.kind);
              const isResolved = resolved(c.state, link);
              if (!isResolved) unresolvedLinks += 1;
              const route = isResolved ? routeOf(c, decls, link) : undefined;
              const inView = route !== undefined && isPolylineInView(camera, route);

              if (drawn.has(key)) {
                // Every drawn Link is of an on View_Layer, resolved, and drawn along its route.
                expect(on).toBe(true);
                expect(isResolved).toBe(true);
                expect(route).toBeDefined();
                expect(routes.get(key)).toEqual(route);
              } else if (on && inView) {
                expect.fail(`Link ${key} is on its View_Layer and in view but not drawn`);
              }

              if (on && inView) {
                inViewDrawn += 1;
                const nearest = Math.min(...(route ?? []).map((p) => distance3(eye, p)));
                if (nearest > 60) farDrawn += 1;
              }
              if (!on && route !== undefined && isPolylineInView(camera, route)) {
                offLayerInView += 1;
              }
            }
          }
        }),
        { numRuns: NUM_RUNS },
      );

      expect(inViewDrawn).toBeGreaterThan(0);
      expect(offLayerInView).toBeGreaterThan(0);
      expect(farDrawn).toBeGreaterThan(0);
      expect(unresolvedLinks).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
