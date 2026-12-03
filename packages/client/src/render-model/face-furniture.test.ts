import { COMPUTE_KINDS, type ExtensionDeclarationPublic, type KindName } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { COMPUTE_CLIENT_PART } from "../extensions/compute/appearances.js";
import { NETWORK_CLIENT_PART } from "../extensions/network/appearances.js";
import {
  BOUND_TEXT_MEASURE,
  COMPONENT_CLEARANCE,
  faceLayout,
  LABEL_FULL_SIZE_LENGTH,
  LABEL_MAX_HEIGHT,
  type TextMeasure,
} from "../geometry/face-layout.js";
import { buildAppearanceRegistry, type ClientExtensionPart } from "./appearances.js";
import { faceContentOf, faceFurnitureTable } from "./face-furniture.js";

const SWITCH = "Switch_Equipment" as KindName;
const UNDECLARED = "Mystery_Box" as KindName;

function declaration(
  name: string,
  kinds: { name: KindName; appearanceId: string }[],
): ExtensionDeclarationPublic {
  return {
    name,
    entityKinds: [],
    equipmentKinds: kinds.map((k) => ({ ...k, height: 1 })),
    rackKinds: [],
    componentKinds: [],
    linkKinds: [],
    associationKinds: [],
    operations: [],
  };
}

const DECLARATIONS: ExtensionDeclarationPublic[] = [
  declaration("Compute", [
    { name: COMPUTE_KINDS.hostServer, appearanceId: "compute-host-server" },
    { name: COMPUTE_KINDS.vmServer, appearanceId: "compute-vm-server" },
  ]),
  declaration("Network", [{ name: SWITCH, appearanceId: "network-switch" }]),
];

const FULL = buildAppearanceRegistry([COMPUTE_CLIENT_PART, NETWORK_CLIENT_PART]).registry;
const EMPTY = buildAppearanceRegistry([]).registry;

const FIELD_PART: ClientExtensionPart = {
  extension: "Network",
  appearances: {
    equipment: [
      {
        id: "network-switch",
        faceStyle: "generic",
        statusLed: true,
        label: { text: "Resource", field: "type", faces: ["front"] },
      },
    ],
  },
};
const FIELD = buildAppearanceRegistry([COMPUTE_CLIENT_PART, FIELD_PART]).registry;

describe("faceFurnitureTable", () => {
  it("puts the VM_Marker on both VM_Server faces with or without an appearance, and the Power_Indicator on the front only", () => {
    for (const registry of [FULL, EMPTY]) {
      const t = faceFurnitureTable(DECLARATIONS, registry, BOUND_TEXT_MEASURE);
      expect(t.of(COMPUTE_KINDS.vmServer, "front")).toMatchObject({ marker: "VM", power: true });
      expect(t.of(COMPUTE_KINDS.vmServer, "rear")).toMatchObject({ marker: "VM", power: false });
    }
  });

  it("gives a Host_Server no marker and no Power_Indicator", () => {
    const t = faceFurnitureTable(DECLARATIONS, FULL, BOUND_TEXT_MEASURE);
    for (const face of ["front", "rear"] as const) {
      expect(t.of(COMPUTE_KINDS.hostServer, face)).toMatchObject({
        marker: undefined,
        power: false,
        label: undefined,
      });
    }
  });

  it("reserves the widest Switch marker text of SWITCH_APPEARANCE and its variants (VSW)", () => {
    const t = faceFurnitureTable(DECLARATIONS, FULL, BOUND_TEXT_MEASURE);
    expect(t.of(SWITCH, "front").marker).toBe("VSW");
    expect(t.of(SWITCH, "rear").marker).toBe("VSW");
  });

  it("labels missing appearances and undeclared kinds as the plain unit", () => {
    const t = faceFurnitureTable(DECLARATIONS, EMPTY, BOUND_TEXT_MEASURE);
    expect(t.of(SWITCH, "front")).toEqual({
      face: "front",
      marker: undefined,
      power: false,
      label: { kind: "text", text: SWITCH },
      typeAccent: false,
      lowerLine: { kind: "none" },
    });
    expect(t.of(UNDECLARED, "rear").label).toEqual({ kind: "text", text: UNDECLARED });
  });

  it("keeps a front field label in the Name_Zone, outside the Component_Area", () => {
    const t = faceFurnitureTable(DECLARATIONS, FIELD, BOUND_TEXT_MEASURE);
    const furniture = t.of(SWITCH, "front");
    expect(furniture.label).toEqual({ kind: "field" });
    expect(t.of(SWITCH, "rear").label).toBeUndefined();
    // The Component_Area lies in the Pattern_Zone (−0.080 to 0.130 on the 0.480 m face), right
    // of the Name_Zone that holds the label, 6 mm clear of the name's Text_Window (to −0.083)
    // and of the Status_LED (from 0.132; hall-polish Requirement 29, criterion 13).
    const layout = faceLayout({ width: 0.48, height: 0.04 }, furniture, t.measure);
    expect(layout.area?.u0).toBeCloseTo(-0.077, 12);
    expect(layout.area?.u1).toBeCloseTo(0.126, 12);
  });

  it("reserves a rear field label at the bound of LABEL_FULL_SIZE_LENGTH code points", () => {
    const rearPart: ClientExtensionPart = {
      extension: "Network",
      appearances: {
        equipment: [
          {
            id: "network-switch",
            faceStyle: "generic",
            statusLed: true,
            label: { text: "Resource", field: "type", faces: ["rear"] },
          },
        ],
      },
    };
    const registry = buildAppearanceRegistry([COMPUTE_CLIENT_PART, rearPart]).registry;
    const t = faceFurnitureTable(DECLARATIONS, registry, BOUND_TEXT_MEASURE);
    const furniture = t.of(SWITCH, "rear");
    expect(furniture.label).toEqual({ kind: "field" });
    const layout = faceLayout({ width: 0.48, height: 0.04 }, furniture, t.measure);
    const widths = layout.reserved.map((r) => r.u1 - r.u0);
    const em = Math.min(LABEL_MAX_HEIGHT, 0.04 * 0.6);
    const expected =
      BOUND_TEXT_MEASURE.boundWidth(LABEL_FULL_SIZE_LENGTH, em) + 2 * COMPONENT_CLEARANCE;
    expect(widths.some((w) => Math.abs(w - expected) < 1e-12)).toBe(true);
  });

  it("is one object per (declarations, registry, measure) identity", () => {
    const a = faceFurnitureTable(DECLARATIONS, FULL, BOUND_TEXT_MEASURE);
    expect(faceFurnitureTable(DECLARATIONS, FULL, BOUND_TEXT_MEASURE)).toBe(a);
    const other: TextMeasure = { ...BOUND_TEXT_MEASURE };
    expect(faceFurnitureTable(DECLARATIONS, FULL, other)).not.toBe(a);
    expect(faceFurnitureTable(DECLARATIONS, FULL, other).measure).toBe(other);
    expect(faceFurnitureTable([...DECLARATIONS], FULL, BOUND_TEXT_MEASURE)).not.toBe(a);
  });
});

/** A Switch appearance with a base marker and one marker variant of the given texts. */
function variantRegistry(base: string, variant: string, variantFaces: ("front" | "rear")[]) {
  const part: ClientExtensionPart = {
    extension: "Network",
    appearances: {
      equipment: [
        {
          id: "network-switch",
          faceStyle: "generic",
          statusLed: true,
          marker: {
            pattern: "port-row-band",
            weight: "bold",
            text: base,
            faces: ["front", "rear"],
          },
          markerVariants: [
            {
              name: "virtual",
              field: "represents",
              values: ["subnet"],
              marker: {
                pattern: "dashed-port-row-band",
                weight: "bold",
                text: variant,
                faces: variantFaces,
              },
            },
          ],
        },
      ],
    },
  };
  return buildAppearanceRegistry([COMPUTE_CLIENT_PART, part]).registry;
}

describe("faceFurnitureTable with marker variants (network-topology Req 10.12)", () => {
  it("reserves the wider of the base marker and the variant marker on each face", () => {
    const wideVariant = faceFurnitureTable(
      DECLARATIONS,
      variantRegistry("SW", "VSWITCH", ["front"]),
      BOUND_TEXT_MEASURE,
    );
    expect(wideVariant.of(SWITCH, "front").marker).toBe("VSWITCH");
    // The variant is not on the rear, so the rear reserves the base marker.
    expect(wideVariant.of(SWITCH, "rear").marker).toBe("SW");

    const wideBase = faceFurnitureTable(
      DECLARATIONS,
      variantRegistry("SWITCH", "V", ["front", "rear"]),
      BOUND_TEXT_MEASURE,
    );
    expect(wideBase.of(SWITCH, "front").marker).toBe("SWITCH");
    expect(wideBase.of(SWITCH, "rear").marker).toBe("SWITCH");
  });

  it("gives the Compute Servers no marker variants", () => {
    const registry = variantRegistry("SW", "VSW", ["front"]);
    expect(faceContentOf(COMPUTE_KINDS.vmServer, DECLARATIONS, registry).markerVariants).toEqual(
      [],
    );
    expect(faceContentOf(SWITCH, DECLARATIONS, registry).markerVariants).toHaveLength(1);
  });
});

describe("faceContentOf", () => {
  it("resolves the plain unit style and plate for a missing appearance", () => {
    const c = faceContentOf(SWITCH, DECLARATIONS, EMPTY);
    expect(c.style).toBe("plain-unit");
    expect(c.appearance.source).not.toBe("appearance");
  });
});
