import { COMPUTE_KINDS } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { COMPUTE_PUBLIC_DECLARATION } from "../../../test/support/arb/declarations.js";
import { buildAppearanceRegistry, resolveAppearance } from "../../render-model/appearances.js";
import {
  COMPUTE_APPEARANCE_IDS,
  COMPUTE_CLIENT_PART,
  COMPUTE_EXTENSION_NAME,
} from "./appearances.js";

describe("the Compute client part", () => {
  const { registry, conflicts } = buildAppearanceRegistry([COMPUTE_CLIENT_PART]);

  it("registers through the shared interface without conflicts", () => {
    expect(conflicts).toEqual([]);
    expect(registry.extensions).toEqual([COMPUTE_EXTENSION_NAME]);
    expect(COMPUTE_EXTENSION_NAME).toBe(COMPUTE_PUBLIC_DECLARATION.name);
  });

  it("provides the appearance of every kind that the Compute_Extension declares (Req 1.10, 3.10)", () => {
    for (const kind of COMPUTE_PUBLIC_DECLARATION.equipmentKinds) {
      expect(resolveAppearance({ category: "equipment", kind }, registry).source).toBe(
        "appearance",
      );
    }
    for (const kind of COMPUTE_PUBLIC_DECLARATION.rackKinds) {
      expect(resolveAppearance({ category: "overview", kind }, registry).source).toBe("appearance");
    }
  });

  it("draws the VM_Marker on both faces of VM_Servers only (Req 1.4, 1.5)", () => {
    const appearanceOf = (name: string) => {
      const kind = COMPUTE_PUBLIC_DECLARATION.equipmentKinds.find((k) => k.name === name);
      if (kind === undefined) {
        throw new Error(`no Equipment_Kind ${name}`);
      }
      const resolved = resolveAppearance({ category: "equipment", kind }, registry);
      if (resolved.source !== "appearance") {
        throw new Error(`${name} resolved plain`);
      }
      return resolved.appearance;
    };
    const vm = appearanceOf(COMPUTE_KINDS.vmServer);
    const host = appearanceOf(COMPUTE_KINDS.hostServer);

    expect(vm.id).toBe(COMPUTE_APPEARANCE_IDS.vmServer);
    expect(vm.marker).toEqual({
      pattern: "diagonal-hatch-band",
      weight: "bold",
      text: "VM",
      faces: ["front", "rear"],
    });
    expect(vm.statusLed).toBe(true);
    expect(host.id).toBe(COMPUTE_APPEARANCE_IDS.hostServer);
    expect(host.marker).toBeUndefined();
    expect(host.statusLed).toBe(true);
    expect(host.faceStyle).toBe(vm.faceStyle);
  });

  it("outlines Host_Racks solid and VM_Racks double on the Overview_Map (Req 3.10)", () => {
    expect(registry.overview(COMPUTE_APPEARANCE_IDS.hostRack)).toMatchObject({ outline: "solid" });
    expect(registry.overview(COMPUTE_APPEARANCE_IDS.vmRack)).toMatchObject({ outline: "double" });
  });
});
