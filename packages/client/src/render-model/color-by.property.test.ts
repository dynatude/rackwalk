// Property 9: Registered Color_By_Modes read without hue, avoid the Health_State colours, and
// resolve safely (hall-polish design.md, Correctness Properties; tasks.md, task 4.7).
//
// **Validates: Requirements 4.6, 4.7, 4.8, 4.11, 4.12, 4.13**
//
// For all client parts (`arbClientPart`: the real Compute, Network, and Generic parts and generated
// parts whose Color_By_Modes include identifiers outside `COLOR_BY_MODES`, the core identifiers,
// and duplicates):
//   - every palette that `stepPalette` gives rises strictly in relative luminance with the step,
//     and so does the face colour of a registered mode as its field's step rises (4.8);
//   - every colour of every `stepPalette` palette and of `AVAILABILITY_ZONE_TINTS` lies at a
//     CIEDE2000 difference of at least 15 from each Health_State colour (4.11); there are at least
//     12 tints, pairwise at least 15 apart (4.12);
//   - an Equipment item whose resolved appearance the mode does not list, or whose field has no
//     value, gets the neutral face colour; the face colour is never a Health_State colour, and the
//     mode reaches no colour but the face colour, so each Status_LED and Rack_Beacon keeps its
//     Health_State colour (4.6, 4.7);
//   - for all stored identifiers, sets of enabled Extensions, and Capability_Sets, `resolveColorBy`
//     gives a mode exactly when `offeredColorByModes` offers it, and None otherwise; the offered
//     modes are the core ones and each registered mode whose Extension is enabled (decisions item
//     49, confirmed) and whose required feature the Capability_Set holds; a mode registered under
//     an identifier outside `COLOR_BY_MODES`, under a core identifier, or twice is left out as a
//     conflict (4.13).
import { type CapabilitySet, COLOR_BY_MODES, type FeatureId } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbClientParts,
  arbGaugeFieldValues,
  arbQuantityNumber,
  GENERATED_EQUIPMENT_IDS,
  REAL_CLIENT_PARTS,
  UNKNOWN_COLOR_BY_MODE_IDS,
} from "../../test/support/arb/client-parts.js";
import {
  arbAvailabilityZoneTint,
  arbStepPalette,
  REGISTERED_STEP_PALETTES,
} from "../../test/support/arb/hall-palette.js";
import { ciede2000, labOf } from "../a11y/colour.js";
import { relativeLuminance } from "../a11y/contrast.js";
import { HALL_COLOURS, HEALTH_COLOURS } from "../overlays/palette.js";
import {
  buildAppearanceRegistry,
  type ClientExtensionPart,
  type RegisteredColorByMode,
} from "./appearances.js";
import {
  AVAILABILITY_ZONE_TINTS,
  availabilityZoneTints,
  faceColourFor,
  offeredColorByModes,
  type ResolvedColorBy,
  resolveColorBy,
  STEP_PALETTE_MAX,
  stepPalette,
} from "./color-by.js";
import { stepOf } from "./quantity.js";

const RUNS = { numRuns: 200 };
const CORE_IDS: readonly string[] = ["none", "availability-zone"];
const HEALTH_LABS = Object.values(HEALTH_COLOURS).map((colour) => labOf(colour));
const HEALTH_HEXES = new Set<string>(Object.values(HEALTH_COLOURS));

/** The smallest CIEDE2000 difference from a colour to a Health_State colour. */
function nearestHealth(colour: string): number {
  const lab = labOf(colour);
  return Math.min(...HEALTH_LABS.map((h) => ciede2000(lab, h)));
}

const REAL_EXTENSIONS = REAL_CLIENT_PARTS.map((part) => part.extension);
const EXTENSION_POOL: readonly string[] = [
  ...new Set([...REAL_EXTENSIONS, "Gen-A", "Gen-B", "Gen-C"]),
];
const FEATURE_POOL: readonly string[] = ["vm-activity", "other-feature", "host-maintenance"];
const EQUIPMENT_ID_POOL: readonly string[] = [
  ...GENERATED_EQUIPMENT_IDS,
  ...REAL_CLIENT_PARTS.flatMap((part) => (part.appearances.equipment ?? []).map((a) => a.id)),
];

const arbEnabled = fc.subarray([...EXTENSION_POOL]);
const arbCapabilitySet: fc.Arbitrary<CapabilitySet> = fc
  .subarray([...FEATURE_POOL])
  .map((features) => features as FeatureId[]);
const arbStored: fc.Arbitrary<string | undefined> = fc.oneof(
  fc.constantFrom(...COLOR_BY_MODES),
  fc.constantFrom(...UNKNOWN_COLOR_BY_MODE_IDS),
  fc.constant(undefined),
  fc.string({ maxLength: 12 }),
);

/** The oracle of the registry's Color_By_Modes and of the Color_By_Mode conflicts. */
function expectedRegistration(parts: readonly ClientExtensionPart[]): {
  kept: RegisteredColorByMode[];
  conflicts: { type: string; id: string; extension: string; registeredBy?: string }[];
} {
  const seenParts = new Set<string>();
  const kept: RegisteredColorByMode[] = [];
  const conflicts: { type: string; id: string; extension: string; registeredBy?: string }[] = [];
  for (const part of parts) {
    if (seenParts.has(part.extension)) continue;
    seenParts.add(part.extension);
    for (const mode of part.colorByModes ?? []) {
      const id: string = mode.id;
      if (!(COLOR_BY_MODES as readonly string[]).includes(id) || CORE_IDS.includes(id)) {
        conflicts.push({ type: "unknown-color-by-mode", id, extension: part.extension });
      } else if (kept.some((k) => k.mode.id === id)) {
        const first = kept.find((k) => k.mode.id === id) as RegisteredColorByMode;
        conflicts.push({
          type: "duplicate-color-by-mode",
          id,
          extension: part.extension,
          registeredBy: first.extension,
        });
      } else {
        kept.push({ mode, extension: part.extension });
      }
    }
  }
  return { kept, conflicts };
}

describe("Property 9: Registered Color_By_Modes read without hue, avoid the Health_State colours, and resolve safely", () => {
  it("gives palettes that rise strictly in luminance and stay 15 from every Health_State colour", () => {
    // Every size that `stepPalette` accepts, so no palette is left out.
    for (let n = 1; n <= STEP_PALETTE_MAX; n += 1) {
      const palette = stepPalette(n);
      expect(palette).toHaveLength(n);
      for (let i = 1; i < n; i += 1) {
        expect(relativeLuminance(palette[i] as string)).toBeGreaterThan(
          relativeLuminance(palette[i - 1] as string),
        );
      }
      for (const colour of palette) expect(nearestHealth(colour)).toBeGreaterThanOrEqual(15);
    }
    fc.assert(
      fc.property(arbStepPalette(), ({ n, colours }) => {
        expect(colours).toEqual(stepPalette(n));
        expect(colours.every((c) => !HEALTH_HEXES.has(c))).toBe(true);
      }),
      RUNS,
    );
    expect(REGISTERED_STEP_PALETTES.length).toBeGreaterThan(0);
  });

  it("has at least 12 Availability_Zone tints, 15 apart and 15 from every Health_State colour", () => {
    expect(AVAILABILITY_ZONE_TINTS.length).toBeGreaterThanOrEqual(12);
    fc.assert(
      fc.property(arbAvailabilityZoneTint(), arbAvailabilityZoneTint(), (a, b) => {
        expect(nearestHealth(a)).toBeGreaterThanOrEqual(15);
        if (a !== b) expect(ciede2000(labOf(a), labOf(b))).toBeGreaterThanOrEqual(15);
      }),
      RUNS,
    );
    for (const [i, a] of AVAILABILITY_ZONE_TINTS.entries()) {
      expect(nearestHealth(a)).toBeGreaterThanOrEqual(15);
      for (const b of AVAILABILITY_ZONE_TINTS.slice(i + 1)) {
        expect(ciede2000(labOf(a), labOf(b))).toBeGreaterThanOrEqual(15);
      }
    }
  });

  it("raises the face luminance strictly with the step of a registered mode's field", () => {
    fc.assert(
      fc.property(
        arbClientParts,
        fc.nat(),
        fc.nat(),
        arbQuantityNumber.filter((v) => v > 0),
        arbQuantityNumber.filter((v) => v > 0),
        (parts, modePick, appearancePick, v1, v2) => {
          const { registry } = buildAppearanceRegistry(parts);
          const modes = registry.colorByModes();
          if (modes.length === 0) return;
          const { mode, extension } = modes[modePick % modes.length] as RegisteredColorByMode;
          const listed = mode.appearances
            .map((id) => registry.equipment(id))
            .filter((a) => a !== undefined);
          if (listed.length === 0) return;
          const appearance = listed[appearancePick % listed.length];
          if (appearance === undefined) return;
          const resolved: ResolvedColorBy = { kind: "quantity", id: mode.id, mode, extension };
          const s1 = stepOf(mode.scale, v1, false);
          const s2 = stepOf(mode.scale, v2, false);
          if (s1.kind !== "step" || s2.kind !== "step") return;
          const c1 = faceColourFor(resolved, {
            appearance,
            fields: { [mode.field]: v1 },
            availabilityZone: null,
          });
          const c2 = faceColourFor(resolved, {
            appearance,
            fields: { [mode.field]: v2 },
            availabilityZone: null,
          });
          if (s1.step < s2.step) expect(relativeLuminance(c1)).toBeLessThan(relativeLuminance(c2));
          else if (s1.step > s2.step)
            expect(relativeLuminance(c1)).toBeGreaterThan(relativeLuminance(c2));
          else expect(c1).toBe(c2);
        },
      ),
      RUNS,
    );
  });

  it("gives the neutral face colour to unlisted items and items without a value, never a Health_State colour", () => {
    fc.assert(
      fc.property(
        arbClientParts,
        arbEnabled,
        arbCapabilitySet,
        arbStored,
        fc.option(fc.constantFrom(...EQUIPMENT_ID_POOL), { nil: undefined }),
        arbGaugeFieldValues,
        fc.option(fc.constantFrom("zone-a", "zone-b", "zone-c"), { nil: null }),
        (parts, enabled, caps, stored, appearanceId, fields, zone) => {
          const { registry } = buildAppearanceRegistry(parts);
          const resolved = resolveColorBy(stored, registry, enabled, caps);
          const appearance =
            appearanceId === undefined ? undefined : registry.equipment(appearanceId);
          const item = {
            ...(appearance === undefined ? {} : { appearance }),
            fields,
            availabilityZone: zone,
          };
          const zoneTints = availabilityZoneTints([
            { availabilityZone: "zone-a" },
            { availabilityZone: "zone-b" },
          ]);
          const neutral =
            appearance !== undefined ? HALL_COLOURS.unitFace : HALL_COLOURS.unitFacePlain;
          const colour = faceColourFor(resolved, item, zoneTints);
          expect(HEALTH_HEXES.has(colour)).toBe(false);
          switch (resolved.kind) {
            case "none":
              expect(colour).toBe(neutral);
              break;
            case "availability-zone":
              expect(colour).toBe((zone !== null && zoneTints.get(zone)) || neutral);
              break;
            case "quantity": {
              const { mode } = resolved;
              if (appearance === undefined || !mode.appearances.includes(appearance.id)) {
                expect(colour).toBe(neutral);
                break;
              }
              const zeroIsNoValue =
                appearance.gauges?.find((g) => g.field === mode.field)?.zeroIsNoValue ?? false;
              const step = stepOf(mode.scale, fields[mode.field], zeroIsNoValue);
              if (step.kind === "no-value") expect(colour).toBe(neutral);
              else {
                expect(colour).toBe(stepPalette(step.steps + 1)[step.step]);
                expect(nearestHealth(colour)).toBeGreaterThanOrEqual(15);
              }
              break;
            }
          }
        },
      ),
      RUNS,
    );
  });

  it("resolves a stored mode exactly when it is offered, and leaves conflicting modes out", () => {
    fc.assert(
      fc.property(
        arbClientParts,
        arbEnabled,
        arbCapabilitySet,
        arbStored,
        (parts, enabled, caps, stored) => {
          const { registry, conflicts } = buildAppearanceRegistry(parts);
          const expected = expectedRegistration(parts);
          expect(registry.colorByModes()).toEqual(expected.kept);
          expect(
            conflicts.filter(
              (c) => c.type === "unknown-color-by-mode" || c.type === "duplicate-color-by-mode",
            ),
          ).toEqual(expected.conflicts);

          const offeredOracle = [
            ...CORE_IDS,
            ...expected.kept
              .filter(({ extension }) => enabled.includes(extension))
              .filter(
                ({ mode }) =>
                  mode.requiresFeature === undefined ||
                  (caps as readonly string[]).includes(mode.requiresFeature),
              )
              .map(({ mode }) => mode.id as string),
          ];
          const offered = offeredColorByModes(registry, enabled, caps);
          expect(offered.map((m) => m.id)).toEqual(offeredOracle);

          const resolved = resolveColorBy(stored, registry, enabled, caps);
          const match = offered.find((m) => m.id === stored);
          if (stored === undefined || match === undefined || stored === "none") {
            expect(resolved).toEqual({ kind: "none" });
          } else if (stored === "availability-zone") {
            expect(resolved).toEqual({ kind: "availability-zone" });
          } else {
            expect(resolved).toEqual({
              kind: "quantity",
              id: stored,
              mode: match.registered?.mode,
              extension: match.registered?.extension,
            });
            expect(enabled).toContain(match.registered?.extension);
          }
        },
      ),
      RUNS,
    );
  });
});
