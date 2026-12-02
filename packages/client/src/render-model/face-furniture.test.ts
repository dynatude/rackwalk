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

  it("takes the Switch marker text from SWITCH_APPEARANCE", () => {
    const t = faceFurnitureTable(DECLARATIONS, FULL, BOUND_TEXT_MEASURE);
    expect(t.of(SWITCH, "front").marker).toBe("SW");
    expect(t.of(SWITCH, "rear").marker).toBe("SW");
  });

  it("labels missing appearances and undeclared kinds as the plain unit", () => {
    const t = faceFurnitureTable(DECLARATIONS, EMPTY, BOUND_TEXT_MEASURE);
    expect(t.of(SWITCH, "front")).toEqual({
      marker: undefined,
      power: false,
      label: { kind: "text", text: SWITCH },
    });
    expect(t.of(UNDECLARED, "rear").label).toEqual({ kind: "text", text: UNDECLARED });
  });

  it("reserves a field label at the bound of LABEL_FULL_SIZE_LENGTH code points", () => {
    const t = faceFurnitureTable(DECLARATIONS, FIELD, BOUND_TEXT_MEASURE);
    const furniture = t.of(SWITCH, "front");
    expect(furniture.label).toEqual({ kind: "field" });
    expect(t.of(SWITCH, "rear").label).toBeUndefined();
    const layout = faceLayout({ width: 0.6, height: 0.04 }, furniture, t.measure);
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

describe("faceContentOf", () => {
  it("resolves the plain unit style and plate for a missing appearance", () => {
    const c = faceContentOf(SWITCH, DECLARATIONS, EMPTY);
    expect(c.style).toBe("plain-unit");
    expect(c.appearance.source).not.toBe("appearance");
  });
});
