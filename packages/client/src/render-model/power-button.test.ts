// Unit tests of the Power_Button logic (hall-polish tasks.md, task 62.1; Requirements 36 and 37).
import type {
  EntityKey,
  OperationId,
  OperationName,
  OperationPermission,
  PowerState,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  COMPUTE_OPS_DECL,
  HOST,
  labIdentity,
  operationsHallResponse,
  VM_RUN,
  VM_STOP,
} from "../../test/support/operations-hall.js";
import { ciede2000, labOf } from "../a11y/colour.js";
import { relativeLuminance } from "../a11y/contrast.js";
import type { PendingOverlay } from "../operations/operations-api.js";
import { HEALTH_COLOURS } from "../overlays/palette.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import { FACE_HEIGHT_MAX, FACE_HEIGHT_MIN, faceDesignLayout } from "./face-design.js";
import {
  activityStep,
  displayedPowerState,
  nextPendingPulseStep,
  PENDING_PULSE_LEVELS,
  POWER_BUTTON_PERMISSION_MAX_AGE_MS,
  POWER_CAP_COLOURS,
  POWER_PRESS_MS,
  type PowerButtonContext,
  pendingPulseColour,
  pendingPulseLevel,
  powerButtonAction,
  powerButtonPickTarget,
  pressFormShown,
  RING_COLOURS,
  ringColour,
  ringForm,
} from "./power-button.js";
import { onScreenContrast } from "./shading.js";

const NOW = 1_700_000_000_000;

function context(
  options: {
    permission?: OperationPermission | undefined;
    determinedAt?: number | undefined;
    identity?: "connected" | "none";
    pending?: PendingOverlay;
  } = {},
): PowerButtonContext {
  const permission = "permission" in options ? options.permission : "Permitted";
  const at = "determinedAt" in options ? options.determinedAt : NOW - 1_000;
  return {
    identities: [labIdentity(options.identity ?? "connected")],
    permission: () => permission,
    permissionDeterminedAt: () => (permission === undefined ? undefined : at),
    authenticationFailed: new Set(),
    decls: [COMPUTE_OPS_DECL],
    now: NOW,
    ...(options.pending === undefined ? {} : { pending: options.pending }),
  };
}

const state = () => fromLayoutAndState(operationsHallResponse());

function pendingOn(target: EntityKey): PendingOverlay {
  const id = "00000000-0000-4000-8000-000000000001" as OperationId;
  return new Map([[id, { operationId: id, target, stateField: "powerState", value: "Pending" }]]);
}

describe("activityStep", () => {
  it("splits the stepped cpuUtilization into three steps (Req 37.7)", () => {
    expect([0, 10, 20, 30].map((v) => activityStep(v, false))).toEqual([1, 1, 1, 1]);
    expect([40, 50, 60].map((v) => activityStep(v, false))).toEqual([2, 2, 2]);
    expect([70, 80, 90, 100].map((v) => activityStep(v, false))).toEqual([3, 3, 3, 3]);
  });

  it("gives step 1 with no value or a stale read (Req 37.8)", () => {
    expect(activityStep(undefined, false)).toBe(1);
    expect(activityStep(Number.NaN, false)).toBe(1);
    expect(activityStep("90", false)).toBe(1);
    expect(activityStep(90, true)).toBe(1);
  });
});

describe("ringForm", () => {
  it("follows the displayed Power_State (Req 37.3)", () => {
    expect(ringForm("Running", 2)).toEqual({ form: "Lit", step: 2 });
    for (const s of ["Stopped", "Suspended", "Unknown"] as PowerState[]) {
      expect(ringForm(s, 3)).toEqual({ form: "Dim" });
    }
    expect(ringForm("Pending", 3)).toEqual({ form: "Pending" });
    expect(ringForm("Stopped", 1)).toBe(ringForm("Unknown", 3));
  });

  it("reads the Power_State through the accepted-Operation overlay (Req 36.12)", () => {
    const s = state();
    expect(displayedPowerState(s, VM_RUN, undefined)).toBe("Running");
    expect(displayedPowerState(s, VM_RUN, pendingOn(VM_RUN))).toBe("Pending");
    expect(displayedPowerState(s, "c1:none" as EntityKey, undefined)).toBe("Unknown");
  });
});

describe("ring colours (Req 37.10, 37.11)", () => {
  const surface = (colour: string) => ({ colour, face: "pz" as const });
  const levels = [RING_COLOURS.dim, RING_COLOURS.step1, RING_COLOURS.step2, RING_COLOURS.step3];

  it("rise in luminance with the recorded contrasts", () => {
    const lum = levels.map(relativeLuminance);
    for (let i = 1; i < lum.length; i += 1) expect(lum[i]).toBeGreaterThan(lum[i - 1] as number);
    expect(
      onScreenContrast(surface(RING_COLOURS.step1), surface(RING_COLOURS.dim)),
    ).toBeGreaterThanOrEqual(1.4);
    expect(
      onScreenContrast(surface(RING_COLOURS.step2), surface(RING_COLOURS.step1)),
    ).toBeGreaterThanOrEqual(1.25);
    expect(
      onScreenContrast(surface(RING_COLOURS.step3), surface(RING_COLOURS.step2)),
    ).toBeGreaterThanOrEqual(1.25);
    const mid = relativeLuminance(RING_COLOURS.mid);
    expect(mid).toBeGreaterThan(lum[0] as number);
    expect(mid).toBeLessThan(lum[1] as number);
  });

  it("are neutral, far from and dimmer than every Health_State colour", () => {
    for (const colour of Object.values(RING_COLOURS)) {
      const lab = labOf(colour);
      expect(Math.hypot(lab.a, lab.b)).toBeLessThanOrEqual(4);
      for (const health of Object.values(HEALTH_COLOURS)) {
        expect(ciede2000(lab, labOf(health))).toBeGreaterThanOrEqual(20);
        expect(relativeLuminance(colour)).toBeLessThan(relativeLuminance(health));
      }
    }
  });

  it("map each form and the pulse levels to the table", () => {
    expect(ringColour({ form: "Dim" })).toBe(RING_COLOURS.dim);
    expect(ringColour({ form: "Lit", step: 3 })).toBe(RING_COLOURS.step3);
    expect(ringColour({ form: "Pending" })).toBe(RING_COLOURS.mid);
    expect(PENDING_PULSE_LEVELS).toEqual([
      RING_COLOURS.dim,
      RING_COLOURS.mid,
      RING_COLOURS.step1,
      RING_COLOURS.mid,
    ]);
  });
});

describe("the Pending pulse and the press form (Req 36.8, 37.5)", () => {
  it("steps through Dim, mid, step 1, mid every 250 ms and names the next level", () => {
    expect([0, 249, 250, 500, 750, 1_000].map(pendingPulseLevel)).toEqual([0, 0, 1, 2, 3, 0]);
    expect([0, 250, 500, 750].map(pendingPulseColour)).toEqual([
      RING_COLOURS.dim,
      RING_COLOURS.mid,
      RING_COLOURS.step1,
      RING_COLOURS.mid,
    ]);
    expect(nextPendingPulseStep(0)).toBe(250);
    expect(nextPendingPulseStep(260)).toBe(500);
    expect(nextPendingPulseStep(500)).toBe(750);
  });

  it("shows the press form for 200 ms on a cap darker than the cap", () => {
    expect(pressFormShown(1_000, 1_000)).toBe(true);
    expect(pressFormShown(1_000, 1_000 + POWER_PRESS_MS - 1)).toBe(true);
    expect(pressFormShown(1_000, 1_000 + POWER_PRESS_MS)).toBe(false);
    expect(pressFormShown(1_000, 999)).toBe(false);
    expect(relativeLuminance(POWER_CAP_COLOURS.pressed)).toBeLessThan(
      relativeLuminance(POWER_CAP_COLOURS.cap),
    );
    // Both caps are darker than the Dim ring, and the symbol keeps more than 12:1 on either.
    for (const cap of Object.values(POWER_CAP_COLOURS)) {
      expect(relativeLuminance(cap)).toBeLessThan(relativeLuminance(RING_COLOURS.dim));
      const y = relativeLuminance(cap);
      expect((relativeLuminance("#f2f4f7") + 0.05) / (y + 0.05)).toBeGreaterThan(12);
    }
  });
});

describe("powerButtonAction", () => {
  it("powers on a Stopped VM and off a Running VM with a fresh Permitted (Req 36.3, 36.4)", () => {
    expect(powerButtonAction(state(), VM_STOP, context(), true)).toBe("power-on");
    expect(powerButtonAction(state(), VM_RUN, context(), true)).toBe("power-off");
  });

  it("is a press on the face beyond Interaction_Distance (Req 36.6)", () => {
    expect(powerButtonAction(state(), VM_STOP, context(), false)).toBe("select");
    expect(powerButtonAction(state(), HOST, context(), true)).toBe("select");
  });

  it("opens the Front_Panel where neither applies (Req 36.5)", () => {
    const cases: PowerButtonContext[] = [
      context({ identity: "none" }),
      context({ permission: "Refused" }),
      context({ permission: "Unknown" }),
      context({ permission: undefined }),
      context({ determinedAt: NOW - POWER_BUTTON_PERMISSION_MAX_AGE_MS - 1 }),
      context({ pending: pendingOn(VM_STOP) }),
    ];
    for (const c of cases) expect(powerButtonAction(state(), VM_STOP, c, true)).toBe("open-panel");
    expect(
      powerButtonAction(
        state(),
        VM_STOP,
        context({ determinedAt: NOW - POWER_BUTTON_PERMISSION_MAX_AGE_MS }),
        true,
      ),
    ).toBe("power-on");
  });

  it("opens the Front_Panel where the Operation is not offered", () => {
    const noPowerOn = {
      ...context(),
      decls: [
        {
          ...COMPUTE_OPS_DECL,
          operations: COMPUTE_OPS_DECL.operations.filter(
            (o) => o.name !== ("Power_On" as OperationName),
          ),
        },
      ],
    };
    expect(powerButtonAction(state(), VM_STOP, noPowerOn, true)).toBe("open-panel");
  });
});

describe("powerButtonPickTarget (Req 36.2)", () => {
  const parts = {
    lowerLine: { kind: "gauges", count: 2 },
    kindTag: true,
    powerButton: true,
    typeAccent: false,
    patternDetails: [],
  } as const;

  it("is 40 mm wide, centred, full height, from the 56 mm face up", () => {
    for (const h of [0.056, 0.1, FACE_HEIGHT_MAX]) {
      const layout = faceDesignLayout(h, parts);
      const target = powerButtonPickTarget(layout);
      const ring = layout.powerButton?.ring;
      if (target === undefined || ring === undefined) throw new Error("no Power_Button");
      expect(target.x1 - target.x0).toBeCloseTo(0.04, 9);
      expect((target.x0 + target.x1) / 2).toBeCloseTo((ring.x0 + ring.x1) / 2, 9);
      expect(target.y0).toBe(-h / 2);
      expect(target.y1).toBe(h / 2);
      expect(target.x0).toBeGreaterThanOrEqual(layout.healthIcon.x1);
      expect(target.x1).toBeLessThanOrEqual(layout.zones.rightEar.x1);
    }
  });

  it("covers the ring and never the Health_State icon on small faces", () => {
    for (const h of [FACE_HEIGHT_MIN, 0.0449]) {
      const layout = faceDesignLayout(h, parts);
      const target = powerButtonPickTarget(layout);
      const ring = layout.powerButton?.ring;
      if (target === undefined || ring === undefined) throw new Error("no Power_Button");
      expect(target.x0).toBeGreaterThanOrEqual(layout.healthIcon.x1);
      expect(target.x0).toBeLessThanOrEqual(ring.x0);
      expect(target.x1).toBeGreaterThanOrEqual(ring.x1);
    }
  });

  it("is absent on a face without a Power_Button", () => {
    expect(powerButtonPickTarget(faceDesignLayout(0.056, { ...parts, powerButton: false }))).toBe(
      undefined,
    );
  });
});
