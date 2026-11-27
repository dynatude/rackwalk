// Where the Interactive_Mode panel, its leader line, and the tooltip go on the screen (hall-view
// design.md, design choice 22; tasks.md, task 14.3).
//
// The Front_Panel or Rear_Panel content in Interactive_Mode is a DOM panel docked to one side of
// the viewport, joined by a leader line to the projected centre of the Equipment face. This module
// holds the math: the projection of a world point to viewport pixels, the side the panel docks to,
// the panel's rectangle, the leader line, and the tooltip's anchoring. Pure: no `three`, no DOM, so
// it runs in node.
//
// Pixels are CSS pixels of the viewport, x to the right and y down from the top left, as in the
// picking math (`navigation/pick.ts`). The view-projection is the camera's projection times its
// world-to-view transform in the `Mat4` layout; clip-space w is the view depth.
//
// Docking: the panel docks to the right by default. It changes side only when the projected face
// would lie behind the panel on the current side and the other side leaves it clear, so the panel
// does not jump from side to side as the camera turns. The leader line runs from the projected
// face to the panel's inner edge at the height of the panel's header; it is left out while the
// face is behind the camera, outside the viewport, or under the panel.
import type { EntityKey, PanelFace } from "@rackwalk/contract";
import type { HallGeometry } from "../geometry/place-hall.js";
import { type Mat4, type PlaneRect, transformPoint4, type Vec3 } from "../geometry/vec.js";

/** A point on the viewport, in CSS pixels. */
export interface Pixel {
  readonly x: number;
  readonly y: number;
}

/** The viewport size, in CSS pixels. */
export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

/** An axis-aligned rectangle on the viewport, in CSS pixels. */
export interface ScreenRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type DockSide = "left" | "right";

/** The width of the docked panel, in CSS pixels; narrower on a narrow viewport. */
export const PANEL_WIDTH = 360;
/** The gap between the docked panel and the viewport edges, in CSS pixels. */
export const PANEL_MARGIN = 16;
/** The height below the panel's top at which the leader line meets the panel: its header. */
export const LEADER_TARGET_Y = 28;
/** The smallest clip-space w (view depth, in metres) that a projected point may have. */
export const MIN_PROJECTED_W = 1e-6;

/**
 * The viewport pixel of a world point, or null when the point lies behind the camera (or on its
 * eye plane) or outside the view frustum's sides.
 */
export function projectToViewport(
  viewProjection: Mat4,
  point: Vec3,
  viewport: ViewportSize,
): Pixel | null {
  const clip = transformPoint4(viewProjection, point);
  if (!(clip.w > MIN_PROJECTED_W)) return null;
  const nx = clip.x / clip.w;
  const ny = clip.y / clip.w;
  if (!Number.isFinite(nx) || !Number.isFinite(ny) || Math.abs(nx) > 1 || Math.abs(ny) > 1) {
    return null;
  }
  return { x: ((nx + 1) / 2) * viewport.width, y: ((1 - ny) / 2) * viewport.height };
}

/** The viewport pixel of the centre of a Front_Panel or Rear_Panel face, as `projectToViewport`. */
export function faceAnchor(
  viewProjection: Mat4,
  face: PlaneRect,
  viewport: ViewportSize,
): Pixel | null {
  return projectToViewport(viewProjection, face.center, viewport);
}

/**
 * The anchor of the panel in Interactive_Mode: the projected centre of its Equipment face, or null
 * when the geometry does not place the Equipment item or the face is not on the screen.
 */
export function interactiveFaceAnchor(
  geometry: HallGeometry,
  panel: { readonly equipment: EntityKey; readonly face: PanelFace },
  viewProjection: Mat4,
  viewport: ViewportSize,
): Pixel | null {
  const placed = geometry.equipment.get(panel.equipment);
  if (placed === undefined) return null;
  const face = panel.face === "front" ? placed.frontFace : placed.rearFace;
  return faceAnchor(viewProjection, face, viewport);
}

/** The panel's width on a viewport: `PANEL_WIDTH`, or less where the viewport is narrower. */
export function panelWidth(viewport: ViewportSize): number {
  return Math.max(0, Math.min(PANEL_WIDTH, viewport.width - 2 * PANEL_MARGIN));
}

/** The rectangle of the docked panel on the given side. */
export function dockRect(side: DockSide, viewport: ViewportSize): ScreenRect {
  const width = panelWidth(viewport);
  const height = Math.max(0, viewport.height - 2 * PANEL_MARGIN);
  const x =
    side === "left" ? PANEL_MARGIN : Math.max(PANEL_MARGIN, viewport.width - PANEL_MARGIN - width);
  return { x, y: PANEL_MARGIN, width, height };
}

/** Whether the pixel lies within the horizontal span of the rectangle, edges included. */
function underPanel(anchor: Pixel, rect: ScreenRect): boolean {
  return anchor.x >= rect.x && anchor.x <= rect.x + rect.width;
}

/**
 * The side the panel docks to: `previous`, unless the anchor lies under the panel on that side and
 * clear of the panel on the other side.
 */
export function dockSide(
  anchor: Pixel | null,
  viewport: ViewportSize,
  previous: DockSide = "right",
): DockSide {
  if (anchor === null) return previous;
  const other: DockSide = previous === "right" ? "left" : "right";
  if (!underPanel(anchor, dockRect(previous, viewport))) return previous;
  return underPanel(anchor, dockRect(other, viewport)) ? previous : other;
}

/** A leader line from the projected face to the panel. */
export interface LeaderLine {
  from: Pixel;
  to: Pixel;
}

/**
 * The leader line from the anchor to the inner edge of the panel at the height of its header, or
 * null without an anchor or while the anchor lies under the panel.
 */
export function leaderLine(
  anchor: Pixel | null,
  side: DockSide,
  rect: ScreenRect,
): LeaderLine | null {
  if (anchor === null || underPanel(anchor, rect)) return null;
  const x = side === "left" ? rect.x + rect.width : rect.x;
  return { from: anchor, to: { x, y: rect.y + Math.min(LEADER_TARGET_Y, rect.height) } };
}

/** The placement of the Interactive_Mode panel for one frame. */
export interface PanelPlacement {
  side: DockSide;
  rect: ScreenRect;
  leader: LeaderLine | null;
}

/** The side, rectangle, and leader line of the panel for the anchor (see the file header). */
export function panelPlacement(
  anchor: Pixel | null,
  viewport: ViewportSize,
  previous: DockSide = "right",
): PanelPlacement {
  const side = dockSide(anchor, viewport, previous);
  const rect = dockRect(side, viewport);
  return { side, rect, leader: leaderLine(anchor, side, rect) };
}

// ---- Tooltip --------------------------------------------------------------------------------

/** The distance between the pointer or the focused item and the tooltip, in CSS pixels. */
export const TOOLTIP_OFFSET = 16;
/** The widest the tooltip gets, in CSS pixels. */
export const TOOLTIP_MAX_WIDTH = 320;

/**
 * The CSS offsets of a tooltip shown at `at`, each from the matching viewport edge. The tooltip
 * sits below and to the right of the point, and flips to its left where it would pass the right
 * edge and above it in the lower half of the viewport, so it needs no measurement of its own size.
 */
export type TooltipAnchor = {
  readonly left?: number;
  readonly right?: number;
  readonly top?: number;
  readonly bottom?: number;
};

export function tooltipAnchor(at: Pixel, viewport: ViewportSize): TooltipAnchor {
  const x = Math.min(Math.max(at.x, 0), viewport.width);
  const y = Math.min(Math.max(at.y, 0), viewport.height);
  const flipX = x + TOOLTIP_OFFSET + TOOLTIP_MAX_WIDTH > viewport.width;
  const flipY = y > viewport.height / 2;
  return {
    ...(flipX
      ? { right: Math.max(0, viewport.width - x + TOOLTIP_OFFSET) }
      : { left: x + TOOLTIP_OFFSET }),
    ...(flipY
      ? { bottom: Math.max(0, viewport.height - y + TOOLTIP_OFFSET) }
      : { top: y + TOOLTIP_OFFSET }),
  };
}
