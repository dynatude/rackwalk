// Smoke test of the Interactive_Mode panel placement and the leader-line projection (hall-view
// design choice 22; tasks.md, task 14.3). The DOM tests of the overlays are task 14.8.
import { describe, expect, it } from "vitest";
import { perspectiveViewProjection, TEST_ASPECT } from "../../test/support/fixed-hall.js";
import { vec3 } from "../geometry/vec.js";
import {
  dockRect,
  dockSide,
  leaderLine,
  PANEL_MARGIN,
  PANEL_WIDTH,
  panelPlacement,
  projectToViewport,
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
