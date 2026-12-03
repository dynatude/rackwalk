// Unit tests of the shared face layout (bugfix component-labels-and-marker-overlap, design.md,
// Unit Tests). The constants are recomputed for the 0.480 m Equipment face between the Rack posts
// (hall-polish, decisions item 16); the bugfix measured them on the former 0.6 m face. Since
// hall-polish task 57 the reserved areas come from the Kind_Tag and the Face_Design zones in place
// of the 80 mm marker band and its letters (hall-polish Requirement 32, criterion 8).
import type { KindName } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  BOUND_TEXT_MEASURE,
  COMPONENT_CLEARANCE,
  DEFAULT_FACE_FURNITURE,
  type FaceFurniture,
  faceLayout,
  furniturePositions,
  kindTagPlacement,
  rearIndicatorShift,
  type TextMeasure,
  typeAccentPlacement,
} from "./face-layout.js";
import { RACK_FRAME, SLOTS_HEIGHT } from "./place-hall.js";

const W = RACK_FRAME.equipmentWidth;
const H = 0.0889; // a 2U face, tall enough for the Kind_Tag letters' largest 20 mm em
const SIZE = { width: W, height: H };
const kind = (name: string) => name as KindName;

describe("furniturePositions", () => {
  it("gives the positions on a 0.480 m face", () => {
    const p = furniturePositions(W, H);
    expect(p.size).toBe(0.02);
    expect(p.ledU - p.size / 2).toBeCloseTo(-0.228, 12);
    expect(p.ledU + p.size / 2).toBeCloseTo(-0.208, 12);
    expect(p.iconU - p.size / 2).toBeCloseTo(-0.202, 12);
    expect(p.iconU + p.size / 2).toBeCloseTo(-0.182, 12);
    expect(p.afterIcons).toBeCloseTo(-0.176, 12);
    expect(p.powerU - p.size / 2).toBeCloseTo(0.208, 12);
    expect(p.powerU + p.size / 2).toBeCloseTo(0.228, 12);
    expect(p.labelU).toBeCloseTo(0.096, 12);
    expect(p.textHeight(0.03)).toBe(0.03);
  });
});

describe("kindTagPlacement and typeAccentPlacement", () => {
  const vm = (face: "front" | "rear") => DEFAULT_FACE_FURNITURE.of(kind("VM_Server"), face);

  it("puts the Kind_Tag at the left end of the front Pattern_Zone", () => {
    // Pattern_Zone −0.080 to 0.130; plate 2 mm in, 4 × 0.6 × 20 mm + 2 × 2 mm = 52 mm wide,
    // 28 mm tall; letters 2 mm inside it at a 20 mm em.
    const tag = kindTagPlacement(SIZE, vm("front"));
    expect(tag?.plate.u0).toBeCloseTo(-0.078, 12);
    expect(tag?.plate.u1).toBeCloseTo(-0.026, 12);
    expect(tag?.plate.v0).toBeCloseTo(-0.014, 12);
    expect(tag?.plate.v1).toBeCloseTo(0.014, 12);
    expect(tag?.letters?.rect.u0).toBeCloseTo(-0.076, 12);
    expect(tag?.letters?.rect.u1).toBeCloseTo(-0.028, 12);
    expect(tag?.letters?.em).toBeCloseTo(0.02, 12);
  });

  it("puts the rear Kind_Tag right of the Status_LED and its icon", () => {
    // The VM_Server rear has a Type_Accent at its left edge (−0.234 to −0.220), so the Status_LED,
    // its icon, and the Kind_Tag stand 6 mm right of it: 0.014 m right of where they stand on a
    // rear without one (−0.176 to −0.124; hall-polish Requirement 29, criterion 12).
    const tag = kindTagPlacement(SIZE, vm("rear"));
    expect(rearIndicatorShift(SIZE, vm("rear"))).toBeCloseTo(0.014, 12);
    expect(tag?.plate.u0).toBeCloseTo(-0.162, 12);
    expect(tag?.plate.u1).toBeCloseTo(-0.11, 12);
    expect(tag?.letters?.rect.u0).toBeCloseTo(-0.16, 12);
    expect(rearIndicatorShift(SIZE, vm("front"))).toBe(0);
  });

  it("gives no Kind_Tag and no Type_Accent on a face without them", () => {
    const host = DEFAULT_FACE_FURNITURE.of(kind("Host_Server"), "front");
    expect(kindTagPlacement(SIZE, host)).toBeUndefined();
    expect(typeAccentPlacement(SIZE, host)).toBeUndefined();
  });

  it("puts the Type_Accent on the left rack ear", () => {
    // The ear −0.234 to −0.220; the accent 14 mm wide (its largest) and 0.8 × 88.9 mm tall.
    const accent = typeAccentPlacement(SIZE, vm("front"));
    expect(accent?.u0).toBeCloseTo(-0.234, 12);
    expect(accent?.u1).toBeCloseTo(-0.22, 12);
    expect(accent?.v1).toBeCloseTo(0.4 * H, 12);
  });
});

describe("faceLayout with DEFAULT_FACE_FURNITURE", () => {
  const area = (k: string, face: "front" | "rear") =>
    faceLayout(SIZE, DEFAULT_FACE_FURNITURE.of(kind(k), face), DEFAULT_FACE_FURNITURE.measure);

  it("reserves the Kind_Tag plate on a VM_Server rear", () => {
    const layout = area("VM_Server", "rear");
    // Right of the Kind_Tag plate (−0.162 to −0.110, right of the Type_Accent) widened by the
    // clearance, to the right edge margin.
    expect(layout.area?.u0).toBeCloseTo(-0.11 + COMPONENT_CLEARANCE, 12);
    expect(layout.area?.u1).toBeCloseTo(0.228, 12);
    expect(layout.area?.v0).toBeCloseTo(-0.4 * H, 12);
    expect(layout.area?.v1).toBeCloseTo(0.4 * H, 12);
    expect(layout.labelOverlap).toBe(false);
  });

  it("takes the Pattern_Zone right of the Kind_Tag on a VM_Server front", () => {
    // The plate ends at −0.026; the Status_LED of the Control_Zone begins at 0.132. The area keeps
    // the 6 mm clearance from both.
    const layout = area("VM_Server", "front");
    expect(layout.area?.u0).toBeCloseTo(-0.026 + COMPONENT_CLEARANCE, 12);
    expect(layout.area?.u1).toBeCloseTo(0.132 - COMPONENT_CLEARANCE, 12);
    expect(layout.area?.v0).toBeCloseTo(-0.4 * H, 12);
    expect(layout.area?.v1).toBeCloseTo(0.4 * H, 12);
    expect(layout.labelOverlap).toBe(false);
  });

  it("gives the measured Component_Area of a VM_Server in a 40-slot VM_Rack", () => {
    // The measured case of the bugfix, recomputed from the Face_Design (hall-polish task 57.2):
    // the face is 1.80 / 40 − 0.004 = 0.041 m tall, so the Kind_Tag letters take a 14.76 mm em and
    // the plate is 2.4 × 14.76 + 4 = 39.424 mm wide. Before task 57 the area ran from −0.081 to
    // 0.288 m on the former 0.6 m face, right of the marker band and its letters.
    const height = SLOTS_HEIGHT / 40 - RACK_FRAME.slotGap;
    expect(height).toBeCloseTo(0.041, 12);
    const at = (face: "front" | "rear") =>
      faceLayout(
        { width: W, height },
        DEFAULT_FACE_FURNITURE.of(kind("VM_Server"), face),
        DEFAULT_FACE_FURNITURE.measure,
      ).area;
    // Front: from 6 mm right of the plate (−0.078 to −0.038576) to 6 mm left of the Status_LED
    // (from 0.132).
    expect(at("front")?.u0).toBeCloseTo(-0.032576, 12);
    expect(at("front")?.u1).toBeCloseTo(0.126, 12);
    // Rear: right of the plate and its 6 mm clearance, to the edge margin. The Type_Accent at the
    // left edge is 10.25 mm wide (−0.232125 to −0.221875), so the Status_LED, its icon, and the
    // plate stand 0.012125 m right of where they stand without it: the plate −0.163875 to
    // −0.124451.
    expect(at("rear")?.u0).toBeCloseTo(-0.118451, 12);
    expect(at("rear")?.u1).toBeCloseTo(0.228, 12);
    for (const face of ["front", "rear"] as const) {
      expect(at(face)?.v0).toBeCloseTo(-0.0164, 12);
      expect(at(face)?.v1).toBeCloseTo(0.0164, 12);
    }
  });

  it("takes the Pattern_Zone on a Host_Server front, clear of the name and the Status_LED", () => {
    // The Pattern_Zone −0.080 to 0.130; the name's Text_Window ends at −0.083.
    const layout = area("Host_Server", "front");
    expect(layout.area?.u0).toBeCloseTo(-0.083 + COMPONENT_CLEARANCE, 12);
    expect(layout.area?.u1).toBeCloseTo(0.132 - COMPONENT_CLEARANCE, 12);
  });

  it("reserves only the Status_LED and the icon on a Host_Server rear", () => {
    const layout = area("Host_Server", "rear");
    expect(layout.area?.u0).toBeCloseTo(-0.176, 12);
    expect(layout.area?.u1).toBeCloseTo(0.228, 12);
  });
});

describe("faceLayout with a face label", () => {
  const plain = (text: string): FaceFurniture => ({
    face: "rear",
    marker: undefined,
    power: false,
    label: { kind: "text", text },
  });

  it("keeps a front face name out of the Pattern_Zone", () => {
    // The front name lies in the Name_Zone, so it reserves nothing in the Component_Area.
    const layout = faceLayout(
      SIZE,
      { ...plain("Switch_Equipment"), face: "front" },
      BOUND_TEXT_MEASURE,
    );
    expect(layout.area?.u0).toBeCloseTo(-0.077, 12);
    expect(layout.area?.u1).toBeCloseTo(0.126, 12);
  });

  it("takes the wider part of the free space beside a plain-unit rear label", () => {
    // "Switch_Equipment": 16 code points at 25 mm em, 0.405 m with the bound, centred at 0.096.
    const layout = faceLayout(SIZE, plain("Switch_Equipment"), BOUND_TEXT_MEASURE);
    expect(layout.area?.u0).toBeCloseTo(-0.176, 12);
    expect(layout.area?.u1).toBeCloseTo(0.096 - 0.2025 - COMPONENT_CLEARANCE, 12);
  });

  it("takes the right part when it is the wider one", () => {
    const leftHeavy: TextMeasure = {
      extent: () => ({ left: -0.25, right: 0.01 }),
      boundWidth: BOUND_TEXT_MEASURE.boundWidth,
    };
    const layout = faceLayout(SIZE, plain("x"), leftHeavy);
    expect(layout.area?.u0).toBeCloseTo(0.096 + 0.01 + COMPONENT_CLEARANCE, 12);
    expect(layout.area?.u1).toBeCloseTo(0.228, 12);
  });

  it("reserves a field label at the 16-code-point bound", () => {
    const layout = faceLayout(
      SIZE,
      { face: "rear", marker: undefined, power: false, label: { kind: "field" } },
      BOUND_TEXT_MEASURE,
    );
    expect(layout.area?.u1).toBeCloseTo(0.096 - 0.2025 - COMPONENT_CLEARANCE, 12);
  });

  it("falls back to ignoring the face label when no free interval remains", () => {
    const huge: TextMeasure = {
      extent: (text) => (text === "x" ? { left: -10, right: 10 } : { left: 0, right: 0 }),
      boundWidth: BOUND_TEXT_MEASURE.boundWidth,
    };
    const layout = faceLayout(SIZE, plain("x"), huge);
    expect(layout.labelOverlap).toBe(true);
    expect(layout.area?.u0).toBeCloseTo(-0.176, 12);
    expect(layout.area?.u1).toBeCloseTo(0.228, 12);
  });

  it("gives an empty area, not the whole face, when nothing is free even without the label", () => {
    // A shape feature across the whole face height and width, as on a face its features fill.
    for (const face of ["front", "rear"] as const) {
      const filled: FaceFurniture = {
        face,
        marker: undefined,
        power: false,
        label: { kind: "text", text: "x" },
        shapes: [{ u0: -0.5, u1: 0.5, v0: -0.5, v1: 0.5 }],
      };
      const layout = faceLayout(SIZE, filled, BOUND_TEXT_MEASURE);
      expect(layout.area).toBeUndefined();
      expect(layout.labelOverlap).toBe(false);
    }
  });
});
