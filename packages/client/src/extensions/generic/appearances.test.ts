import { type KindName, STORAGE_TYPES } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  buildAppearanceRegistry,
  markerOf,
  PLAIN_OVERVIEW_LOOK,
  PLAIN_RACK_LOOK,
  resolveRackLook,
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
import { NETWORK_CLIENT_PART, NETWORK_EXTENSION_NAME } from "../network/appearances.js";
import {
  GENERIC_APPEARANCE_IDS,
  GENERIC_CLIENT_PART,
  GENERIC_EXTENSION_NAME,
  GENERIC_KIND_TAG,
  PROVIDER_TYPE_FIELD,
  SEALED_PATTERN_U0,
  SEALED_PATTERN_U1,
  SEALED_PATTERN_V0,
  SEALED_PATTERN_V1,
  SEALED_UNIT_PATTERNS,
  SEALED_UNIT_VARIANTS,
  STORAGE_KIND_TAG,
} from "./appearances.js";
import {
  NAMED_PROVIDER_TYPES,
  RESOURCE_CATEGORIES,
  resourceCategoryOf,
} from "./resource-categories.js";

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
    // A Sealed_Unit carries a Type_Accent and the Resource_Category line (hall-polish Req 33.3, 35.6).
    expect(genericUnit().typeAccent).toBe(true);
    expect(genericUnit().categoryLine).toBe(true);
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

  it("draws a single-border Kind_Tag with RES that differs from the VM_Marker on both faces (Req 5.1; hall-polish Req 33.5)", () => {
    const marker = genericUnit().marker;
    expect(marker).toBe(GENERIC_KIND_TAG);
    expect(marker).toEqual({
      pattern: "single-border-tag",
      weight: "bold",
      text: "RES",
      faces: ["front", "rear"],
      typeCode: { field: PROVIDER_TYPE_FIELD, fallback: "RES" },
    });
    expect(marker?.pattern).not.toBe(VM_MARKER.pattern);
    expect(marker?.text).not.toBe(VM_MARKER.text);
    expect(VM_MARKER.faces).toEqual(marker?.faces);
  });

  it("puts the Type_Code on the Kind_Tag, RES where the type gives none (hall-polish Req 35.1)", () => {
    expect(markerOf(genericUnit(), { [PROVIDER_TYPE_FIELD]: "rds:db" })?.text).toBe("RDS");
    expect(markerOf(genericUnit(), {})?.text).toBe("RES");
    expect(markerOf(genericUnit(), { [PROVIDER_TYPE_FIELD]: "" })?.text).toBe("RES");
    expect(markerOf(genericUnit(), { [PROVIDER_TYPE_FIELD]: "rds:db" })?.pattern).toBe(
      "single-border-tag",
    );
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

describe("the storage appearances (Req 12.1 to 12.3)", () => {
  const { registry, conflicts } = buildAppearanceRegistry([
    COMPUTE_CLIENT_PART,
    GENERIC_CLIENT_PART,
  ]);
  const storageUnit = () => {
    const appearance = registry.equipment(GENERIC_APPEARANCE_IDS.storageEquipment);
    if (appearance === undefined) throw new Error("generic-storage-unit is not registered");
    return appearance;
  };
  const genericUnit = () => {
    const appearance = registry.equipment(GENERIC_APPEARANCE_IDS.equipment);
    if (appearance === undefined) throw new Error("generic-unit is not registered");
    return appearance;
  };

  it("registers generic-storage-unit as a Sealed_Unit with the Generic Face_Designs (hall-polish Req 33.1, 33.6)", () => {
    expect(conflicts).toEqual([]);
    expect(GENERIC_APPEARANCE_IDS.storageEquipment).toBe("generic-storage-unit");
    expect(storageUnit().faceStyle).toBe("generic");
    expect(storageUnit().statusLed).toBe(true);
    expect(storageUnit().typeAccent).toBe(true);
    expect(storageUnit().categoryLine).toBe(true);
    // The same patterns as generic-unit, so one Resource_Category gives one Face_Design.
    expect(storageUnit().features).toBe(genericUnit().features);
    expect(storageUnit().shapeVariants).toBe(genericUnit().shapeVariants);
  });

  it("draws a double-border Kind_Tag with STO, unlike the Generic Kind_Tag and the VM_Marker (Req 12.2; hall-polish Req 33.5)", () => {
    const marker = storageUnit().marker;
    expect(marker).toBe(STORAGE_KIND_TAG);
    expect(marker).toEqual({
      pattern: "double-border-tag",
      weight: "bold",
      text: "STO",
      faces: ["front", "rear"],
      typeCode: { field: PROVIDER_TYPE_FIELD, fallback: "STO" },
    });
    for (const other of [genericUnit().marker, VM_MARKER]) {
      expect(marker?.pattern).not.toBe(other?.pattern);
      expect(marker?.text).not.toBe(other?.text);
    }
    // The border stays whatever the Type_Code: a disk shows EBS on a double-border plate.
    const disk = markerOf(storageUnit(), { [PROVIDER_TYPE_FIELD]: "ec2:volume" });
    expect(disk?.pattern).toBe("double-border-tag");
    expect(disk?.text).not.toBe("STO");
    expect(markerOf(storageUnit(), {})?.text).toBe("STO");
  });

  it("labels the front with the provider type, falling back to Storage (Req 12.1)", () => {
    const label = storageUnit().label;
    if (label === undefined) throw new Error("generic-storage-unit has no label");
    expect(label.faces).toEqual(["front"]);
    expect(faceLabelText(label, { [PROVIDER_TYPE_FIELD]: "ec2:volume" })).toBe("ec2:volume");
    expect(faceLabelText(label, {})).toBe("Storage");
  });

  it("gives Storage_Racks an Overview_Map look unlike every other Rack_Kind and plain cells (Req 12.3)", () => {
    const lookOf = (id: string) => {
      const appearance = registry.overview(id);
      if (appearance === undefined) throw new Error(`${id} is not registered`);
      return { outline: appearance.outline, pattern: appearance.pattern };
    };
    const storage = lookOf(GENERIC_APPEARANCE_IDS.storageRack);
    expect(GENERIC_APPEARANCE_IDS.storageRack).toBe("generic-storage-rack");
    expect(storage).toEqual({ outline: "solid", pattern: "horizontal-lines" });
    expect(registry.overview(GENERIC_APPEARANCE_IDS.storageRack)?.rackLook).toBeUndefined();
    for (const other of [
      lookOf(GENERIC_APPEARANCE_IDS.rack),
      lookOf(COMPUTE_APPEARANCE_IDS.hostRack),
      lookOf(COMPUTE_APPEARANCE_IDS.vmRack),
      { outline: PLAIN_OVERVIEW_LOOK.outline, pattern: PLAIN_OVERVIEW_LOOK.pattern },
    ]) {
      expect(storage).not.toEqual(other);
    }
  });
});

describe("the storage appearances beside the Compute and Network parts (Req 12.1 to 12.3)", () => {
  const PARTS = [COMPUTE_CLIENT_PART, GENERIC_CLIENT_PART, NETWORK_CLIENT_PART];
  const { registry, conflicts } = buildAppearanceRegistry(PARTS);
  const storageUnit = () => {
    const appearance = registry.equipment(GENERIC_APPEARANCE_IDS.storageEquipment);
    if (appearance === undefined) throw new Error("generic-storage-unit is not registered");
    return appearance;
  };

  it("registers generic-storage-unit and generic-storage-rack without a conflict", () => {
    expect(conflicts).toEqual([]);
    expect(registry.extensions).toEqual([
      COMPUTE_EXTENSION_NAME,
      GENERIC_EXTENSION_NAME,
      NETWORK_EXTENSION_NAME,
    ]);
    expect(registry.equipment("generic-storage-unit")).toBe(storageUnit());
    expect(registry.overview("generic-storage-rack")).toBeDefined();
  });

  it("gives the storage Kind_Tag a plate and text that no other Equipment appearance uses, on front and rear (Req 12.2)", () => {
    const storage = storageUnit().marker;
    if (storage === undefined) throw new Error("generic-storage-unit has no marker");
    expect(storage.faces).toEqual(["front", "rear"]);
    const others = PARTS.flatMap((p) => p.appearances.equipment ?? [])
      .filter((a) => a.id !== GENERIC_APPEARANCE_IDS.storageEquipment)
      .flatMap((a) => [
        ...(a.marker === undefined ? [] : [a.marker]),
        ...(a.markerVariants ?? []).map((v) => v.marker),
      ]);
    // The VM_Marker, the Generic Kind_Tag, SW, and VSW of the two Virtual_Switch variants.
    expect(others.length).toBeGreaterThanOrEqual(4);
    for (const face of ["front", "rear"] as const) {
      expect(storage.faces).toContain(face);
      for (const other of others.filter((m) => m.faces.includes(face))) {
        expect(storage.pattern).not.toBe(other.pattern);
        expect(storage.text).not.toBe(other.text);
      }
    }
  });

  it("gives the storage cell a look unlike every other registered Overview_Map look and the plain cell (Req 12.3)", () => {
    const lookOf = (a: { outline: string; pattern: string }) => ({
      outline: a.outline,
      pattern: a.pattern,
    });
    const storageCell = registry.overview(GENERIC_APPEARANCE_IDS.storageRack);
    if (storageCell === undefined) throw new Error("generic-storage-rack is not registered");
    const others = PARTS.flatMap((p) => p.appearances.overview ?? []).filter(
      (a) => a.id !== GENERIC_APPEARANCE_IDS.storageRack,
    );
    // Host_Rack, VM_Rack, Generic_Rack, and Network_Rack.
    expect(others).toHaveLength(4);
    for (const other of [...others.map(lookOf), lookOf(PLAIN_OVERVIEW_LOOK)]) {
      expect(lookOf(storageCell)).not.toEqual(other);
    }
  });

  it("resolves the Storage_Rack to the plain frame tint with its own band (Req 12.3)", () => {
    const look = resolveRackLook(registry, {
      name: "Storage_Rack" as KindName,
      overviewAppearanceId: GENERIC_APPEARANCE_IDS.storageRack,
    });
    expect(look).toMatchObject({
      source: "plain",
      frameTint: PLAIN_RACK_LOOK.frameTint,
      band: { outline: "solid", pattern: "horizontal-lines" },
    });
  });

  it("resolves the front label to the provider type, keeping the end of a long type (Req 12.1)", () => {
    const label = storageUnit().label;
    if (label === undefined) throw new Error("generic-storage-unit has no label");
    expect(label.field).toBe(PROVIDER_TYPE_FIELD);
    expect(faceLabelText(label, { [PROVIDER_TYPE_FIELD]: "Microsoft.Compute/disks" })).toBe(
      "Microsoft.Compute/disks",
    );
    const long = "Microsoft.NetApp/netAppAccounts";
    const cut = faceLabelText(label, { [PROVIDER_TYPE_FIELD]: long });
    expect(cut.startsWith("...")).toBe(true);
    expect(long.endsWith(cut.slice(3))).toBe(true);
    expect(faceLabelText(label, { [PROVIDER_TYPE_FIELD]: "" })).toBe("Storage");
  });
});

describe("the Sealed_Unit flat patterns (hall-polish Req 3.4, 3.5, 33.1, 33.2, 33.6)", () => {
  const { registry } = buildAppearanceRegistry([GENERIC_CLIENT_PART]);
  const appearanceOf = (id: string) => {
    const appearance = registry.equipment(id);
    if (appearance === undefined) throw new Error(`${id} is not registered`);
    return appearance;
  };
  const SEALED_IDS = [GENERIC_APPEARANCE_IDS.equipment, GENERIC_APPEARANCE_IDS.storageEquipment];
  /** Anything that suggests something to open, pull, or plug (Req 33.1). */
  const OPENABLE = /bezel|handle|bay|sled|vent|slit|port|uplink|power/;
  /** The type in its own, lower, upper, and alternating case. */
  const casings = (type: string) => [
    type,
    type.toLowerCase(),
    type.toUpperCase(),
    Array.from(type, (c, i) => (i % 2 === 0 ? c.toUpperCase() : c.toLowerCase())).join(""),
  ];

  it("gives each of the ten Resource_Categories its own flat pattern, right of the Kind_Tag, on the front (Req 33.2)", () => {
    expect(Object.keys(SEALED_UNIT_PATTERNS).sort()).toEqual([...RESOURCE_CATEGORIES].sort());
    expect(RESOURCE_CATEGORIES).toHaveLength(10);
    const drawings = new Set<string>();
    for (const category of RESOURCE_CATEGORIES) {
      const p = SEALED_UNIT_PATTERNS[category];
      expect(p.name).toBe(`pattern-${category}`);
      expect(p.faces).toEqual(["front"]);
      // Flat print, kept in the Reduced_Detail_Mode, and nothing that opens.
      expect(p.fineDetail).toBeUndefined();
      expect(p.name).not.toMatch(OPENABLE);
      // Within the part of the Pattern_Zone that the widest Kind_Tag leaves free.
      expect(SEALED_PATTERN_U0 * 0.48).toBeGreaterThan(-0.026);
      expect(SEALED_PATTERN_U1 * 0.48).toBeLessThanOrEqual(0.13);
      for (const r of p.rects) {
        expect(r.u0).toBeGreaterThanOrEqual(SEALED_PATTERN_U0);
        expect(r.u1).toBeLessThanOrEqual(SEALED_PATTERN_U1);
        expect(r.v0).toBeGreaterThanOrEqual(SEALED_PATTERN_V0);
        expect(r.v1).toBeLessThanOrEqual(SEALED_PATTERN_V1);
      }
      drawings.add(JSON.stringify({ ...p, name: "" }));
    }
    expect(drawings.size).toBe(10);
  });

  it("draws the patterns that the table of Requirement 33 names", () => {
    const { compute, storage, database, network, containers, analytics, management, other } =
      SEALED_UNIT_PATTERNS;
    expect(compute.cells).toEqual({ columns: 4, rows: 1 });
    expect(storage.rects).toHaveLength(3);
    expect(storage.cells).toBeUndefined();
    expect(database).toMatchObject({ cells: { rows: 2 }, cellShape: "disc" });
    expect(network).toMatchObject({ cells: { rows: 1 }, cellShape: "chevron" });
    expect(SEALED_UNIT_PATTERNS["security-identity"].cellShape).toBe("diamond");
    expect(containers).toMatchObject({ fill: "outline", cells: { columns: 5, rows: 1 } });
    expect(SEALED_UNIT_PATTERNS["messaging-integration"].rects).toHaveLength(3);
    expect(analytics.rects).toHaveLength(6);
    const heights = analytics.rects.map((r) => r.v1 - r.v0);
    for (let i = 1; i < heights.length; i++) {
      expect(heights[i]).toBeGreaterThan(heights[i - 1] ?? Number.POSITIVE_INFINITY);
    }
    expect(management.cellShape).toBe("disc");
    expect(other.rects).toHaveLength(1);
    expect((other.rects[0]?.v0 ?? 0) + (other.rects[0]?.v1 ?? 1)).toBeCloseTo(0, 9);
  });

  it("keys each Sealed_Unit's pattern on the Resource_Category of its provider type, in any letter case (Req 33.2, 33.6)", () => {
    for (const id of SEALED_IDS) {
      const appearance = appearanceOf(id);
      expect(appearance.shapeVariants).toBe(SEALED_UNIT_VARIANTS);
      for (const [type, category] of NAMED_PROVIDER_TYPES) {
        expect(resourceCategoryOf(type)).toBe(category);
        for (const casing of casings(type)) {
          const fields = { [PROVIDER_TYPE_FIELD]: casing };
          expect(shapeVariantOf(appearance, fields)?.name, casing).toBe(category);
          expect(shapeFeaturesOf(appearance, fields), casing).toEqual([
            SEALED_UNIT_PATTERNS[category],
          ]);
        }
      }
    }
  });

  it("gives every Storage_Type, the former disk-shelf types among them, the storage pattern (Req 3.5, amended)", () => {
    const DISK_SHELF = [
      "s3:bucket",
      "ec2:volume",
      "elasticfilesystem:file-system",
      "Microsoft.Storage/storageAccounts",
      "Microsoft.Compute/disks",
    ];
    for (const type of DISK_SHELF) {
      expect((STORAGE_TYPES as readonly string[]).map((t) => t.toLowerCase())).toContain(
        type.toLowerCase(),
      );
    }
    for (const id of SEALED_IDS) {
      for (const type of [...DISK_SHELF, ...STORAGE_TYPES].flatMap(casings)) {
        const fields = { [PROVIDER_TYPE_FIELD]: type };
        expect(shapeVariantOf(appearanceOf(id), fields)?.name, type).toBe("storage");
        expect(shapeFeaturesOf(appearanceOf(id), fields), type).toEqual([
          SEALED_UNIT_PATTERNS.storage,
        ]);
      }
    }
  });

  it("gives a type that the mapping does not name, and a unit without a type, the pattern of other (Req 33.2)", () => {
    for (const id of SEALED_IDS) {
      for (const fields of [
        { [PROVIDER_TYPE_FIELD]: "no:such-type" },
        { [PROVIDER_TYPE_FIELD]: "ec2:volumes" },
        { [PROVIDER_TYPE_FIELD]: "" },
        { [PROVIDER_TYPE_FIELD]: 7 },
        { name: "s3:bucket" },
        {},
        undefined,
      ]) {
        expect(shapeVariantOf(appearanceOf(id), fields), JSON.stringify(fields)).toBeUndefined();
        expect(shapeFeaturesOf(appearanceOf(id), fields)).toEqual([SEALED_UNIT_PATTERNS.other]);
      }
    }
  });

  it("draws no part that opens, pulls, or plugs on any Sealed_Unit face (Req 33.1)", () => {
    for (const id of SEALED_IDS) {
      const appearance = appearanceOf(id);
      const all = [
        ...(appearance.features ?? []),
        ...(appearance.shapeVariants ?? []).flatMap((v) => v.features),
      ];
      expect(all.length).toBeGreaterThan(0);
      for (const f of all) expect(f.name).not.toMatch(OPENABLE);
    }
  });
});
