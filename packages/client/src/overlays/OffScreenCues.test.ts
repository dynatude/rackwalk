// @vitest-environment happy-dom
// DOM tests of the Off_Screen_Cues (hall-polish tasks.md, task 20.7; Requirement 13, criteria 4
// and 5): activating a cue, or its Critical part, hands the nearest item of that cue or part to
// `onActivate`, which faces it as the Go_To_Control does; and `cueLayout` keeps every cue inside
// the Hall_View, clear of the controls of the Overlay_Panels (`avoid`) and of the other cues, with
// the rendered cues at those places.
import { signal } from "@preact/signals";
import type { ComponentKey, EntityKey, ItemKey } from "@rackwalk/contract";
import { h } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanUpOverlays, mount, update } from "../../test/support/overlay-dom.js";
import type { OffScreenCue } from "../navigation/off-screen.js";
import {
  CUE_HEIGHT,
  CUE_WIDTH,
  cueLayout,
  cueRect,
  OffScreenCues,
  type ScreenRect,
} from "./OffScreenCues.js";

afterEach(cleanUpOverlays);

const selectedKey = "c1:vm-7" as EntityKey as ItemKey;
const assocKey = "c1:port-3" as ComponentKey as ItemKey;
const critKey = "c1:host-9" as EntityKey as ItemKey;
const VIEWPORT = { width: 1280, height: 720 };

const SELECTED: OffScreenCue = {
  kind: "selected",
  sectorDeg: 180,
  nearestKey: selectedKey,
  label: "vm-7",
  distanceM: 12.4,
};
const SECTOR: OffScreenCue = {
  kind: "sector",
  sectorDeg: 90,
  associatedCount: 3,
  criticalCount: 2,
  nearestAssociatedKey: assocKey,
  nearestCriticalKey: critKey,
  nearestKey: critKey,
};

function overlaps(a: ScreenRect, b: ScreenRect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

describe("activating an Off_Screen_Cue (Req 13.5)", () => {
  it("faces the Selected_Item, the nearest associated item, or the nearest Critical item", () => {
    const onActivate = vi.fn();
    const root = mount(
      h(OffScreenCues, {
        cues: signal<readonly OffScreenCue[]>([SELECTED, SECTOR]),
        viewport: signal(VIEWPORT),
        onActivate,
      }),
    );
    const selected = root.querySelector<HTMLButtonElement>('[data-cue="selected"] button');
    const sector = root.querySelectorAll<HTMLButtonElement>('[data-cue="sector"] button');
    const critical = root.querySelector<HTMLButtonElement>('[data-part="critical"]');
    if (selected === null || sector[0] === undefined || critical === null) {
      throw new Error("the cues did not render");
    }
    expect(selected.getAttribute("aria-label")).toBe("Go to the selected item vm-7, 12 m away");
    // The cues take no keyboard focus, so Tab and the Hall_View keys stay unchanged.
    for (const button of root.querySelectorAll("button")) expect(button.tabIndex).toBe(-1);

    update(() => selected.click());
    expect(onActivate).toHaveBeenLastCalledWith(selectedKey);
    update(() => sector[0]?.click());
    expect(onActivate).toHaveBeenLastCalledWith(assocKey);
    update(() => critical.click());
    expect(onActivate).toHaveBeenLastCalledWith(critKey);
    expect(onActivate).toHaveBeenCalledTimes(3);
  });

  it("faces the cue's nearest item when the sector holds only Critical items", () => {
    const onActivate = vi.fn();
    const onlyCritical: OffScreenCue = {
      kind: "sector",
      sectorDeg: 270,
      associatedCount: 0,
      criticalCount: 1,
      nearestCriticalKey: critKey,
      nearestKey: critKey,
    };
    const root = mount(
      h(OffScreenCues, {
        cues: signal<readonly OffScreenCue[]>([onlyCritical]),
        viewport: signal(VIEWPORT),
        onActivate,
      }),
    );
    const [whole] = root.querySelectorAll<HTMLButtonElement>('[data-cue="sector"] button');
    update(() => whole?.click());
    expect(onActivate).toHaveBeenLastCalledWith(critKey);
  });
});

describe("Off_Screen_Cues clear of the controls (Req 13.4)", () => {
  /** Nine cues: the selected cue and one cue per 45-degree sector. */
  const NINE: OffScreenCue[] = [
    SELECTED,
    ...[0, 45, 90, 135, 180, 225, 270, 315].map(
      (sectorDeg): OffScreenCue => ({
        kind: "sector",
        sectorDeg,
        associatedCount: 1,
        criticalCount: 0,
        nearestAssociatedKey: assocKey,
        nearestKey: assocKey,
      }),
    ),
  ];
  /** Controls at the top centre, the right centre, and the bottom left of the Hall_View. */
  const AVOID: ScreenRect[] = [
    { left: 500, top: 0, right: 780, bottom: 80 },
    { left: 1100, top: 300, right: 1280, bottom: 420 },
    { left: 0, top: 560, right: 320, bottom: 720 },
  ];

  it("places each cue inside the Hall_View, clear of the controls and of the other cues", () => {
    const placed = cueLayout(NINE, VIEWPORT, AVOID);
    expect(placed).toHaveLength(9);
    const rects = placed.map((p) => cueRect(p.left, p.top));
    rects.forEach((rect, i) => {
      expect(rect.left).toBeGreaterThanOrEqual(0);
      expect(rect.top).toBeGreaterThanOrEqual(0);
      expect(rect.right).toBeLessThanOrEqual(VIEWPORT.width);
      expect(rect.bottom).toBeLessThanOrEqual(VIEWPORT.height);
      for (const control of AVOID) expect(overlaps(rect, control)).toBe(false);
      for (const other of rects.slice(i + 1)) expect(overlaps(rect, other)).toBe(false);
    });
  });

  it("slides a cue off a control that covers its place at the edge", () => {
    const ahead: OffScreenCue = { ...SECTOR, sectorDeg: 0 };
    const [free] = cueLayout([ahead], VIEWPORT);
    if (free === undefined) throw new Error("no placement");
    const control = cueRect(free.left, free.top);
    const [moved] = cueLayout([ahead], VIEWPORT, [control]);
    if (moved === undefined) throw new Error("no placement");
    expect(moved.top).toBe(free.top);
    expect(overlaps(cueRect(moved.left, moved.top), control)).toBe(false);
    // The nearest clear place along the top edge: one cue width beside the control.
    expect(Math.abs(moved.left - free.left)).toBe(CUE_WIDTH);
  });

  it("renders each cue at its place from the controls that `avoid` reports", () => {
    const root = mount(
      h(OffScreenCues, {
        cues: signal<readonly OffScreenCue[]>(NINE),
        viewport: signal(VIEWPORT),
        avoid: () => AVOID,
        onActivate: () => {},
      }),
    );
    const boxes = [...root.querySelectorAll<HTMLElement>(".rw-off-screen-cue")];
    const expected = cueLayout(NINE, VIEWPORT, AVOID);
    expect(boxes).toHaveLength(expected.length);
    // The DOM rounds the pixel values that `cueLayout` computes in floating point.
    boxes.forEach((box, i) => {
      expect(Number.parseFloat(box.style.left)).toBeCloseTo(expected[i]?.left ?? Number.NaN, 6);
      expect(Number.parseFloat(box.style.top)).toBeCloseTo(expected[i]?.top ?? Number.NaN, 6);
    });
    for (const box of boxes) {
      const left = Number.parseFloat(box.style.left);
      const top = Number.parseFloat(box.style.top);
      const rect = { left, top, right: left + CUE_WIDTH, bottom: top + CUE_HEIGHT };
      for (const control of AVOID) expect(overlaps(rect, control)).toBe(false);
    }
  });
});
