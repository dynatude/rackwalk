// Smoke test of the Interactive_Mode panel placement and the leader-line projection (hall-view
// design choice 22; tasks.md, task 14.3). The DOM tests of the overlays are task 14.8.
import { describe, expect, it } from "vitest";
import { perspectiveViewProjection, TEST_ASPECT } from "../../test/support/fixed-hall.js";
import { vec3 } from "../geometry/vec.js";
import {
  AVOID_GAP,
  dockRect,
  dockSide,
  LEADER_TARGET_Y,
  leaderLine,
  MIN_PANEL_HEIGHT,
  PANEL_MARGIN,
  PANEL_WIDTH,
  panelPlacement,
  projectToViewport,
  type ScreenRect,
  TOOLTIP_OFFSET,
  tooltipAnchor,
} from "./placement.js";

const VIEWPORT = { width: 1600, height: 1600 / TEST_ASPECT };
const EYE = vec3(0, 1.6, 0);
const VP = perspectiveViewProjection(EYE, vec3(0, 0, 1));

describe("projectToViewport", () => {
  it("projects the point straight ahead to the viewport centre", () => {
    const p = projectToViewport(VP, vec3(0, 1.6, 3), VIEWPORT);
    expect(p?.x).toBeCloseTo(VIEWPORT.width / 2, 6);
    expect(p?.y).toBeCloseTo(VIEWPORT.height / 2, 6);
  });

  it("puts a point to the right on the right and a higher point higher", () => {
    // Looking along +z with y up, the camera's right is -x.
    const right = projectToViewport(VP, vec3(-0.5, 1.6, 3), VIEWPORT);
    const up = projectToViewport(VP, vec3(0, 2.1, 3), VIEWPORT);
    expect(right?.x).toBeGreaterThan(VIEWPORT.width / 2);
    expect(up?.y).toBeLessThan(VIEWPORT.height / 2);
  });

  it("gives null behind the camera and outside the view", () => {
    expect(projectToViewport(VP, vec3(0, 1.6, -3), VIEWPORT)).toBeNull();
    expect(projectToViewport(VP, vec3(50, 1.6, 1), VIEWPORT)).toBeNull();
  });
});

describe("panel placement", () => {
  it("docks right, and moves left only when the face lies under the right panel", () => {
    expect(dockSide({ x: 400, y: 300 }, VIEWPORT)).toBe("right");
    expect(dockSide({ x: 1500, y: 300 }, VIEWPORT)).toBe("left");
    // Once left, it stays left while the face is clear of the left panel.
    expect(dockSide({ x: 800, y: 300 }, VIEWPORT, "left")).toBe("left");
    expect(dockSide(null, VIEWPORT, "left")).toBe("left");
  });

  it("draws the leader line to the panel's inner edge at its header", () => {
    const rect = dockRect("right", VIEWPORT);
    expect(rect.x).toBe(VIEWPORT.width - PANEL_MARGIN - PANEL_WIDTH);
    const line = leaderLine({ x: 500, y: 400 }, "right", rect);
    expect(line?.from).toEqual({ x: 500, y: 400 });
    expect(line?.to.x).toBe(rect.x);
    expect(leaderLine(null, "right", rect)).toBeNull();
    expect(leaderLine({ x: rect.x + 10, y: 400 }, "right", rect)).toBeNull();
  });

  it("combines side, rectangle, and leader line", () => {
    const placement = panelPlacement({ x: 1500, y: 300 }, VIEWPORT);
    expect(placement.side).toBe("left");
    expect(placement.leader?.to.x).toBe(PANEL_MARGIN + PANEL_WIDTH);
  });
});

// hall-polish task 23: the Overlay_Panels lie over the Hall_View (Req 11.1), so the panel docks
// clear of their rectangles.
describe("panel placement clear of the Overlay_Panels", () => {
  const W = VIEWPORT.width;
  const H = VIEWPORT.height;
  // The grid of `index.html`: the top bar, the side panel's content at the left, and the folded
  // controls at the top right.
  const TOP_BAR = { x: 8, y: 8, width: 900, height: 60 };
  const SIDE = { x: 8, y: 76, width: 344, height: 500 };
  const FOLDS = { x: W - 420, y: 8, width: 412, height: 90 };
  const OVERLAYS = [TOP_BAR, SIDE, FOLDS];
  const overlaps = (a: ScreenRect, b: ScreenRect): boolean =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

  it("is the edge rectangle without rectangles to avoid", () => {
    expect(dockRect("right", VIEWPORT, [])).toEqual(dockRect("right", VIEWPORT));
    expect(dockRect("left", VIEWPORT, [])).toEqual(dockRect("left", VIEWPORT));
  });

  it("stays at the right edge below the folded controls", () => {
    const rect = dockRect("right", VIEWPORT, OVERLAYS);
    expect(rect.x).toBe(W - PANEL_MARGIN - PANEL_WIDTH);
    expect(rect.y).toBe(FOLDS.y + FOLDS.height + AVOID_GAP);
    expect(rect.y + rect.height).toBe(H - PANEL_MARGIN);
    for (const overlay of OVERLAYS) expect(overlaps(rect, overlay)).toBe(false);
  });

  it("moves beside the side panel on the left, below the top bar", () => {
    const rect = dockRect("left", VIEWPORT, OVERLAYS);
    expect(rect.x).toBe(SIDE.x + SIDE.width + AVOID_GAP);
    expect(rect.y).toBe(TOP_BAR.y + TOP_BAR.height + AVOID_GAP);
    expect(rect.height).toBeGreaterThanOrEqual(MIN_PANEL_HEIGHT);
    for (const overlay of OVERLAYS) expect(overlaps(rect, overlay)).toBe(false);
  });

  it("takes the tallest clear rectangle when none is MIN_PANEL_HEIGHT tall", () => {
    // A band across the whole width leaves 100 px above and 150 px below it.
    const band = { x: 0, y: PANEL_MARGIN + 100 + AVOID_GAP, width: W, height: 0 };
    const bandRect = { ...band, height: H - PANEL_MARGIN - 150 - AVOID_GAP - band.y };
    const rect = dockRect("right", VIEWPORT, [bandRect]);
    expect(rect.y).toBe(bandRect.y + bandRect.height + AVOID_GAP);
    expect(rect.height).toBe(150);
    expect(overlaps(rect, bandRect)).toBe(false);
  });

  it("decides the side and the leader line with the moved rectangle", () => {
    // The face lies under the left panel beside the side panel, not under the edge one.
    const anchor = { x: SIDE.x + SIDE.width + AVOID_GAP + 20, y: 400 };
    expect(dockSide(anchor, VIEWPORT, "left")).toBe("left");
    expect(dockSide(anchor, VIEWPORT, "left", OVERLAYS)).toBe("right");
    const placement = panelPlacement({ x: 900, y: 400 }, VIEWPORT, "left", OVERLAYS);
    expect(placement.rect).toEqual(dockRect("left", VIEWPORT, OVERLAYS));
    expect(placement.leader?.to).toEqual({
      x: placement.rect.x + placement.rect.width,
      y: placement.rect.y + LEADER_TARGET_Y,
    });
  });
});

describe("tooltipAnchor", () => {
  it("sits below right of the point, and flips near the right and bottom edges", () => {
    expect(tooltipAnchor({ x: 100, y: 100 }, VIEWPORT)).toEqual({
      left: 100 + TOOLTIP_OFFSET,
      top: 100 + TOOLTIP_OFFSET,
    });
    const flipped = tooltipAnchor({ x: 1550, y: 800 }, VIEWPORT);
    expect(flipped).toEqual({
      right: VIEWPORT.width - 1550 + TOOLTIP_OFFSET,
      bottom: VIEWPORT.height - 800 + TOOLTIP_OFFSET,
    });
  });
});
