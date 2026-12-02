import { describe, expect, it } from "vitest";
import { LABEL_CENTRE_SHARE } from "../../geometry/face-layout.js";
import {
  buildAppearanceRegistry,
  PLAIN_OVERVIEW_LOOK,
  shapeFeaturesOf,
  shapeVariantOf,
} from "../../render-model/appearances.js";
import { faceLabelText } from "../../render-model/equipment-instances.js";
import {
  COMPUTE_APPEARANCE_IDS,
  COMPUTE_CLIENT_PART,
  COMPUTE_EXTENSION_NAME,
  VM_MARKER,
} from "../compute/appearances.js";
import {
  GENERIC_APPEARANCE_IDS,
  GENERIC_BADGE_ICON,
  GENERIC_CLIENT_PART,
  GENERIC_EXTENSION_NAME,
  PROVIDER_TYPE_FIELD,
} from "./appearances.js";

describe("the Generic client part", () => {
  const { registry, conflicts } = buildAppearanceRegistry([
    COMPUTE_CLIENT_PART,
    GENERIC_CLIENT_PART,
  ]);

  const genericUnit = () => {
    const appearance = registry.equipment(GENERIC_APPEARANCE_IDS.equipment);
    if (appearance === undefined) throw new Error("generic-unit is not registered");
    return appearance;
  };

  it("registers beside the Compute client part without conflicts", () => {
    expect(conflicts).toEqual([]);
    expect(registry.extensions).toEqual([COMPUTE_EXTENSION_NAME, GENERIC_EXTENSION_NAME]);
    expect(genericUnit().faceStyle).toBe("generic");
    expect(genericUnit().statusLed).toBe(true);
  });

  it("gives Generic_Racks an Overview_Map look unlike Host_Racks, VM_Racks, and plain cells (Req 5.3)", () => {
    const lookOf = (id: string) => {
      const appearance = registry.overview(id);
      if (appearance === undefined) throw new Error(`${id} is not registered`);
      return { outline: appearance.outline, pattern: appearance.pattern };
    };
    const generic = lookOf(GENERIC_APPEARANCE_IDS.rack);
    expect(generic).toEqual({ outline: "dashed", pattern: "dots" });
    for (const other of [
      lookOf(COMPUTE_APPEARANCE_IDS.hostRack),
      lookOf(COMPUTE_APPEARANCE_IDS.vmRack),
      { outline: PLAIN_OVERVIEW_LOOK.outline, pattern: PLAIN_OVERVIEW_LOOK.pattern },
    ]) {
      expect(generic).not.toEqual(other);
    }
  });

  it("draws a marker whose shape and text differ from the VM_Marker on both faces (Req 5.1)", () => {
    const marker = genericUnit().marker;
    expect(marker).toEqual({
      pattern: "dot-grid-band",
      weight: "regular",
      text: "RES",
      faces: ["front", "rear"],
    });
    expect(marker?.pattern).not.toBe(VM_MARKER.pattern);
    expect(marker?.text).not.toBe(VM_MARKER.text);
    expect(VM_MARKER.faces).toEqual(marker?.faces);
  });

  it("labels the front with the provider type, falling back to Resource (Req 5.2)", () => {
    const label = genericUnit().label;
    if (label === undefined) throw new Error("generic-unit has no label");
    expect(label.faces).toEqual(["front"]);
    expect(faceLabelText(label, { [PROVIDER_TYPE_FIELD]: "AWS::RDS::DBInstance" })).toBe(
      "AWS::RDS::DBInstance",
    );
    expect(faceLabelText(label, {})).toBe("Resource");
    expect(faceLabelText(label, { [PROVIDER_TYPE_FIELD]: "" })).toBe("Resource");
    // A long type keeps its end, where the provider's type names carry the specific part.
    const long = "Microsoft.DocumentDB/databaseAccounts";
    const cut = faceLabelText(label, { [PROVIDER_TYPE_FIELD]: long });
    expect(cut).toBe(`...${long.slice(long.length - 21)}`);
    expect(Array.from(cut)).toHaveLength(24);
  });
});

describe("the generic-unit shape features (hall-polish Req 3.4, 3.5)", () => {
  const { registry } = buildAppearanceRegistry([GENERIC_CLIENT_PART]);
  const genericUnit = () => {
    const appearance = registry.equipment(GENERIC_APPEARANCE_IDS.equipment);
    if (appearance === undefined) throw new Error("generic-unit is not registered");
    return appearance;
  };
  const SERVER_FEATURES = ["bezel", "handles", "vent-slots", "drive-bays"];
  const DISK_SHELF = [
    "s3:bucket",
    "ec2:volume",
    "elasticfilesystem:file-system",
    "Microsoft.Storage/storageAccounts",
    "Microsoft.Compute/disks",
  ];
  /** The type in lower case, upper case, and alternating case. */
  const casings = (type: string) => [
    type,
    type.toLowerCase(),
    type.toUpperCase(),
    Array.from(type, (c, i) => (i % 2 === 0 ? c.toUpperCase() : c.toLowerCase())).join(""),
  ];
  const within = (
    inner: { u0: number; u1: number; v0: number; v1: number },
    outer: { u0: number; u1: number; v0: number; v1: number },
  ) => inner.u0 >= outer.u0 && inner.u1 <= outer.u1 && inner.v0 >= outer.v0 && inner.v1 <= outer.v1;

  it("is a flat tray with a centred badge holding the icon and the type label (Req 3.4)", () => {
    const features = shapeFeaturesOf(genericUnit(), { [PROVIDER_TYPE_FIELD]: "rds:db" });
    expect(features.map((f) => f.name)).toEqual(["badge"]);
    for (const name of SERVER_FEATURES) {
      expect(features.some((f) => f.name === name)).toBe(false);
    }
    const badge = features[0];
    if (badge === undefined) throw new Error("no badge");
    expect(badge.fill).toBe("solid");
    expect(badge.faces).toContain("front");
    expect(badge.rects).toHaveLength(1);
    const rect = badge.rects[0];
    if (rect === undefined) throw new Error("no badge rectangle");
    // Centred on the face label, which it holds, and vertically on the face.
    expect((rect.u0 + rect.u1) / 2).toBeCloseTo(LABEL_CENTRE_SHARE, 6);
    expect(rect.v0 + rect.v1).toBeCloseTo(0, 6);
    expect(within(GENERIC_BADGE_ICON, rect)).toBe(true);
    expect(genericUnit().label?.field).toBe(PROVIDER_TYPE_FIELD);
  });

  it("draws the disk shelf for the five listed types in any letter case (Req 3.5)", () => {
    for (const type of DISK_SHELF.flatMap(casings)) {
      const fields = { [PROVIDER_TYPE_FIELD]: type };
      expect(shapeVariantOf(genericUnit(), fields)?.name, type).toBe("disk-shelf");
      const features = shapeFeaturesOf(genericUnit(), fields);
      expect(features.map((f) => f.name)).toEqual(["badge", "drive-sleds"]);
      const [badge, sleds] = features;
      if (badge === undefined || sleds === undefined) throw new Error("missing feature");
      expect(sleds.fill).toBe("outline");
      expect(sleds.cells?.rows).toBe(1);
      expect(sleds.cells?.columns).toBeGreaterThan(1);
      // Beside the badge, which still holds the icon; neither leaves the face.
      for (const r of sleds.rects) {
        for (const b of badge.rects) expect(r.u0).toBeGreaterThanOrEqual(b.u1);
        expect(r.u1).toBeLessThanOrEqual(0.5);
        expect(r.v0).toBeGreaterThanOrEqual(-0.5);
        expect(r.v1).toBeLessThanOrEqual(0.5);
      }
      for (const b of badge.rects) expect(within(GENERIC_BADGE_ICON, b)).toBe(true);
    }
  });

  it("draws no disk shelf for any other type (Req 3.5)", () => {
    const badgeOnly = shapeFeaturesOf(genericUnit(), undefined);
    expect(badgeOnly.map((f) => f.name)).toEqual(["badge"]);
    for (const fields of [
      { [PROVIDER_TYPE_FIELD]: "s3:bucket-policy" },
      { [PROVIDER_TYPE_FIELD]: " s3:bucket" },
      { [PROVIDER_TYPE_FIELD]: "ec2:volumes" },
      { [PROVIDER_TYPE_FIELD]: "ec2:instance" },
      { [PROVIDER_TYPE_FIELD]: "elasticfilesystem:access-point" },
      { [PROVIDER_TYPE_FIELD]: "Microsoft.Storage/storageAccounts/blobServices" },
      { [PROVIDER_TYPE_FIELD]: "Microsoft.Compute/virtualMachines" },
      { [PROVIDER_TYPE_FIELD]: "" },
      { [PROVIDER_TYPE_FIELD]: 7 },
      { name: "s3:bucket" },
      {},
    ]) {
      expect(shapeVariantOf(genericUnit(), fields), JSON.stringify(fields)).toBeUndefined();
      expect(shapeFeaturesOf(genericUnit(), fields)).toEqual(badgeOnly);
    }
  });
});
