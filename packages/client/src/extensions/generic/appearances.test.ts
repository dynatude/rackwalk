import { describe, expect, it } from "vitest";
import { buildAppearanceRegistry, PLAIN_OVERVIEW_LOOK } from "../../render-model/appearances.js";
import { faceLabelText } from "../../render-model/equipment-instances.js";
import {
  COMPUTE_APPEARANCE_IDS,
  COMPUTE_CLIENT_PART,
  COMPUTE_EXTENSION_NAME,
  VM_MARKER,
} from "../compute/appearances.js";
import {
  GENERIC_APPEARANCE_IDS,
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
