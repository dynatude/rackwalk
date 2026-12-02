// The rectangles of the Overlay_Panels that lie over the Hall_View, which the panel in
// Interactive_Mode docks clear of (`placement.ts`, `dockRect`; hall-polish task 23).
//
// Since hall-polish task 21.1 the Overlay_Panels sit in a grid over the canvas (`#overlay-root` in
// `index.html`), and their regions (`OVERLAY_REGION_ATTRIBUTE`) pass pointer input through between
// the panels. The painted panels are the outermost elements in the regions that are no region
// themselves; a wrapper without a box of its own (`display: contents`, as `Hideable` in
// `app/Shell.tsx`) is looked through to its children. Hidden elements have no box and count for
// nothing. Rectangles are in CSS pixels of the hall area, from its top left, clipped to it.
import { OVERLAY_REGION_ATTRIBUTE } from "../overlays/styles.js";
import type { ScreenRect } from "./placement.js";

/** The painted boxes of the Overlay_Panels under `overlayHost`, relative to `hallArea`'s box. */
export function overlayObstacles(overlayHost: Element, hallArea: Element): ScreenRect[] {
  const area = hallArea.getBoundingClientRect();
  if (!(area.width > 0 && area.height > 0)) return [];
  const rects: ScreenRect[] = [];
  const visit = (parent: Element): void => {
    for (const child of parent.children) {
      if (child.tagName === "STYLE" || child.tagName === "SCRIPT") continue;
      const r = child.getBoundingClientRect();
      if (child.hasAttribute(OVERLAY_REGION_ATTRIBUTE) || (r.width === 0 && r.height === 0)) {
        visit(child);
        continue;
      }
      const left = Math.max(r.left, area.left);
      const top = Math.max(r.top, area.top);
      const right = Math.min(r.right, area.right);
      const bottom = Math.min(r.bottom, area.bottom);
      if (right <= left || bottom <= top) continue;
      rects.push({
        x: left - area.left,
        y: top - area.top,
        width: right - left,
        height: bottom - top,
      });
    }
  };
  visit(overlayHost);
  return rects;
}
