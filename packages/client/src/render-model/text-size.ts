/**
 * The size laws of the Hall_View text and icons (hall-polish Requirement 2, criterion 12;
 * Requirement 4, criterion 9; Requirement 9, criteria 5 to 8; decisions item 3, confirmed).
 *
 * Pure: every pixel size is computed from a world size, a camera distance, and a
 * `ScreenProjection` that carries the vertical field of view, so that the zoom of
 * Requirement 15, criterion 8 changes the pixel sizes through its field of view.
 */

import { add3, dot3, scale3, sub3, type Vec3, viewBasis } from "../geometry/vec.js";
import type { Camera } from "./draw-set.js";

/** The vertical field of view and the drawing buffer height that project metres to pixels. */
export interface ScreenProjection {
  /** Vertical field of view in degrees. */
  readonly fieldOfViewDegrees: number;
  /** Height of the drawing buffer in pixels. */
  readonly viewportHeightPixels: number;
}

/** The Reference_Resolution: 1920×1080 with a vertical field of view of 60 degrees. */
export const REFERENCE_PROJECTION: ScreenProjection = {
  fieldOfViewDegrees: 60,
  viewportHeightPixels: 1080,
};

/** Label em height on screen from which a label is at full opacity. */
export const LABEL_FULL_PIXELS = 7;
/** Label em height on screen under which a label is left out. */
export const LABEL_MIN_PIXELS = 4;
/** Minimum on-screen width and height of a Status_LED and a VM_Marker. */
export const LED_MIN_PIXELS = 2;
/** Minimum on-screen height of the Health_State icon beside a Status_LED. */
export const HEALTH_ICON_MIN_PIXELS = 6;
/** Equipment height on screen under which the Health_State icon is left out. */
export const HEALTH_ICON_LEAVE_OUT_PIXELS = 4;
/** Minimum on-screen height of the Health_State icon of a Rack_Beacon. */
export const BEACON_ICON_MIN_PIXELS = 10;
/** Rack_Slot number em height as a fraction of the Rack_Slot height. */
export const SLOT_NUMBER_FRACTION = 0.6;
/** Largest Rack_Slot number em height in metres (20 mm). */
export const SLOT_NUMBER_MAX_METRES = 0.02;
/** Minimum outline width of a Quantity_Gauge while its quantity Color_By_Mode is active. */
export const GAUGE_OUTLINE_MIN_PIXELS = 2;

const MIN_DISTANCE_METRES = 1e-6;

/** Pixels per metre of a surface facing the camera at `distanceMetres`. */
export function pixelsPerMetre(distanceMetres: number, projection: ScreenProjection): number {
  const halfFov = (projection.fieldOfViewDegrees * Math.PI) / 360;
  const distance = Math.max(distanceMetres, MIN_DISTANCE_METRES);
  return projection.viewportHeightPixels / (2 * distance * Math.tan(halfFov));
}

/** On-screen size in pixels of a world size at a distance. */
export function screenPixels(
  worldMetres: number,
  distanceMetres: number,
  projection: ScreenProjection,
): number {
  return worldMetres * pixelsPerMetre(distanceMetres, projection);
}

/** World size in metres that shows as `pixels` at a distance. */
export function worldMetresForPixels(
  pixels: number,
  distanceMetres: number,
  projection: ScreenProjection,
): number {
  return pixels / pixelsPerMetre(distanceMetres, projection);
}

/**
 * Opacity of a text label by its em height on screen: 1 from 7 pixels, falling linearly
 * to 0 from 7 to 4 pixels, and `null` (left out) under 4 pixels.
 */
export function labelOpacity(emPixels: number): number | null {
  if (!(emPixels >= LABEL_MIN_PIXELS)) return null;
  if (emPixels >= LABEL_FULL_PIXELS) return 1;
  return (emPixels - LABEL_MIN_PIXELS) / (LABEL_FULL_PIXELS - LABEL_MIN_PIXELS);
}

/** Label opacity for a world em height at a distance (`null` where left out). */
export function labelOpacityAt(
  emMetres: number,
  distanceMetres: number,
  projection: ScreenProjection,
): number | null {
  return labelOpacity(screenPixels(emMetres, distanceMetres, projection));
}

/**
 * The em height on screen, in drawing-buffer pixels, of a label lying in any plane (design
 * choice 29): the length on screen of the em segment from `centre − up × em / 2` to
 * `centre + up × em / 2`, projected through the draw-set `Camera` that picking also uses, so that
 * the zoom applies through `camera.fovY`. `up` is the label's unit up direction in its plane. A
 * segment with an end on or behind the camera's eye plane gives 0.
 */
export function projectedEmPixels(
  camera: Camera,
  viewportHeightPixels: number,
  centre: Vec3,
  up: Vec3,
  emMetres: number,
): number {
  const { forward, right, up: viewUp } = viewBasis(camera.pose.heading, camera.pose.pitch);
  const eye = camera.pose.position;
  // Pixels per unit of tangent: the full height spans 2 tan(fovY / 2).
  const scale = viewportHeightPixels / (2 * Math.tan(camera.fovY / 2));
  const half = emMetres / 2;
  const project = (sign: number): { x: number; y: number } | null => {
    const rel = sub3(add3(centre, scale3(up, sign * half)), eye);
    const depth = dot3(rel, forward);
    if (!(depth > MIN_DISTANCE_METRES)) return null;
    return { x: (dot3(rel, right) / depth) * scale, y: (dot3(rel, viewUp) / depth) * scale };
  };
  const top = project(1);
  const bottom = project(-1);
  if (top === null || bottom === null) return 0;
  return Math.hypot(top.x - bottom.x, top.y - bottom.y);
}

/** World size of a part grown so that it shows at least `minPixels` at a distance. */
export function atLeastPixels(
  worldMetres: number,
  minPixels: number,
  distanceMetres: number,
  projection: ScreenProjection,
): number {
  return Math.max(worldMetres, worldMetresForPixels(minPixels, distanceMetres, projection));
}

/** World width or height of a Status_LED or a VM_Marker: at least 2 pixels on screen. */
export function ledWorldSize(
  worldMetres: number,
  distanceMetres: number,
  projection: ScreenProjection,
): number {
  return atLeastPixels(worldMetres, LED_MIN_PIXELS, distanceMetres, projection);
}

/**
 * On-screen height of the Health_State icon beside a Status_LED: at least 6 pixels where
 * the Equipment item is at least 6 pixels tall, the Equipment item's height where it is
 * 4 to 6 pixels tall, and `null` (left out) where it is under 4 pixels tall.
 */
export function healthIconPixels(iconPixels: number, equipmentPixels: number): number | null {
  if (!(equipmentPixels >= HEALTH_ICON_LEAVE_OUT_PIXELS)) return null;
  if (equipmentPixels < HEALTH_ICON_MIN_PIXELS) return equipmentPixels;
  return Math.max(iconPixels, HEALTH_ICON_MIN_PIXELS);
}

/** World height of the Health_State icon beside a Status_LED (`null` where left out). */
export function healthIconWorldHeight(
  iconMetres: number,
  equipmentMetres: number,
  distanceMetres: number,
  projection: ScreenProjection,
): number | null {
  const ppm = pixelsPerMetre(distanceMetres, projection);
  const pixels = healthIconPixels(iconMetres * ppm, equipmentMetres * ppm);
  return pixels === null ? null : pixels / ppm;
}

/** World height of the Rack_Beacon's Health_State icon: at least 10 pixels on screen. */
export function beaconIconWorldHeight(
  iconMetres: number,
  distanceMetres: number,
  projection: ScreenProjection,
): number {
  return atLeastPixels(iconMetres, BEACON_ICON_MIN_PIXELS, distanceMetres, projection);
}

/** Em height in metres of a Rack_Slot number: 60 percent of the slot height, at most 20 mm. */
export function slotNumberEmMetres(slotHeightMetres: number): number {
  return Math.min(SLOT_NUMBER_FRACTION * slotHeightMetres, SLOT_NUMBER_MAX_METRES);
}

/**
 * Outline width in pixels of a Quantity_Gauge: at least 2 pixels while its quantity
 * Color_By_Mode is active, otherwise the drawn width unchanged.
 */
export function gaugeOutlinePixels(outlinePixels: number, quantityModeActive: boolean): number {
  return quantityModeActive ? Math.max(outlinePixels, GAUGE_OUTLINE_MIN_PIXELS) : outlinePixels;
}
