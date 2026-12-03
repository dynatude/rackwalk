// The logic of the Power_Button (hall-polish design.md, "The Power_Button (design choice 38)";
// Requirements 36 and 37; decisions items 63, 64, 77, and 103). Pure: no `three`, no DOM, no
// clock (the caller passes `now`).
//
// - `activityStep(cpuUtilization, stale)`: the Activity_Step of a Running VM's stepped
//   `cpuUtilization` (Req 37.7, 37.8).
// - `ringForm(powerState, activityStep)`: Lit at the Activity_Step for Running, Dim for Stopped,
//   Suspended, and Unknown, and the Pending pulse for Pending (Req 37.3). The Power_State is the
//   displayed one, `displayedPowerState`, which reads the same `powerState` field through the same
//   accepted-Operation overlay (`withPendingOverlay`) that the Front_Panel reads, so the button
//   holds no state of its own (Req 36.12 to 36.15).
// - `powerButtonAction(state, vmKey, context, withinInteraction)`: what a press does (Req 36.3 to
//   36.6). `power-off` goes through the Confirmation_Dialog; `power-on` does not.
// - `powerButtonPickTarget(layout)`: the pick target of Req 36.2.
// - `RING_COLOURS`: the four ring brightnesses and the Pending mid level (Req 37.5, 37.6, 37.10,
//   37.11).
//
// The ring colours, measured with `relativeLuminance`, `onScreenContrast` (face "pz", whose shade
// is 1, so the on-screen colour is the colour itself), `labOf`, and `ciede2000`, and checked in
// `power-button.test.ts`:
//
//   | level   | colour  | L*    | luminance | contrast to the level below | nearest CIEDE2000 |
//   | Dim     | #2c2c2c | 18.00 | 0.0252    | -                           | 43.1 (Unknown)    |
//   | mid     | #393939 | 23.97 | 0.0409    | 1.21 (to Dim)               | 39.4 (Unknown)    |
//   | step 1  | #474747 | 30.16 | 0.0630    | 1.50 (to Dim)               | 35.1 (Unknown)    |
//   | step 2  | #575757 | 36.99 | 0.0953    | 1.29                        | 28.7 (Unknown)    |
//   | step 3  | #686868 | 44.01 | 0.1384    | 1.30                        | 20.8 (Unknown)    |
//
// All are neutral (CIELAB chroma 0.00). The nearest Health_State colour to every ring is the
// Unknown grey #9aa0a6. The Health_State luminances are 0.297 (Critical), 0.328 (Healthy), 0.348
// (Unknown), and 0.535 (Degraded), all above every ring's, so a lit Status_LED stays brighter than
// every ring.
import type {
  EntityKey,
  ExtensionDeclarationPublic,
  KindName,
  OperationName,
  PowerState,
} from "@rackwalk/contract";
import { PERMISSION_REFRESH_MS } from "../operations/permissions.js";
import { powerStateOf } from "../panels/panel-content.js";
import {
  type OperationContext,
  targetOperations,
  withPendingOverlay,
} from "../panels/panel-model.js";
import type { DisplayedState } from "../state/displayed-state.js";
import {
  FACE_WIDTH,
  type FaceDesignLayout,
  type FaceDesignParts,
  type FaceDesignRect,
  faceDesignLayout,
} from "./face-design.js";

// ---- Activity_Step (Req 37.7, 37.8) ------------------------------------------------------------

/** The Activity_Step of a Running VM: the brightness of its Lit ring. */
export type ActivityStep = 1 | 2 | 3;

/**
 * The Activity_Step of a VM's stepped `cpuUtilization` (Req 26.10): step 1 for 0 to 30 percent,
 * step 2 for 40 to 60, step 3 for 70 to 100 (Req 37.7). Step 1 where no value is read (not a
 * finite number) or the last read is stale (Req 37.8). A value between the stepped ones goes to
 * the nearer step: below 35 is step 1, below 65 step 2.
 */
export function activityStep(cpuUtilization: unknown, stale: boolean): ActivityStep {
  if (stale || typeof cpuUtilization !== "number" || !Number.isFinite(cpuUtilization)) return 1;
  if (cpuUtilization < 35) return 1;
  if (cpuUtilization < 65) return 2;
  return 3;
}

// ---- Ring_Form (Req 37.3) ----------------------------------------------------------------------

/** The Ring_Form of a Power_Button. */
export type RingForm =
  | { readonly form: "Lit"; readonly step: ActivityStep }
  | { readonly form: "Dim" }
  | { readonly form: "Pending" };

const DIM: RingForm = Object.freeze({ form: "Dim" });
const PENDING: RingForm = Object.freeze({ form: "Pending" });
const LIT: Readonly<Record<ActivityStep, RingForm>> = Object.freeze({
  1: Object.freeze({ form: "Lit", step: 1 }),
  2: Object.freeze({ form: "Lit", step: 2 }),
  3: Object.freeze({ form: "Lit", step: 3 }),
});

/**
 * The Ring_Form of the displayed Power_State: Lit at `step` for Running, the Pending pulse for
 * Pending, Dim for Stopped, Suspended, and Unknown (Req 37.3). Each form is one shared frozen
 * object, so equal forms are identical (Req 37.12).
 */
export function ringForm(powerState: PowerState, step: ActivityStep): RingForm {
  switch (powerState) {
    case "Running":
      return LIT[step];
    case "Pending":
      return PENDING;
    default:
      return DIM;
  }
}

/**
 * The displayed Power_State of a VM: its `powerState` field with the accepted-Operation overlay of
 * `pending` applied, as the Front_Panel shows it (vm-operations Req 5.1; Req 36.12). Unknown where
 * the state holds no such entity or the field is no Power_State.
 */
export function displayedPowerState(
  state: DisplayedState,
  vmKey: EntityKey,
  pending: OperationContext["pending"],
): PowerState {
  const entity = withPendingOverlay(state, pending).entities.get(vmKey);
  return powerStateOf(entity?.fields.powerState);
}

// ---- Ring colours (Req 37.5, 37.6, 37.10, 37.11; decisions item 103) ---------------------------

/** The ring colour of each brightness level, neutral sRGB greys (see the file header). */
export const RING_COLOURS = Object.freeze({
  dim: "#2c2c2c",
  /** Between Dim and Lit: the second and fourth level of the Pending pulse, and its still ring. */
  mid: "#393939",
  step1: "#474747",
  step2: "#575757",
  step3: "#686868",
} as const);

/**
 * The cap of the Power_Button, inside the ring, and the darker cap of the press form (Req 36.8).
 * Both are neutral and darker than the Dim ring, so the ring stays the mark that carries the
 * Power_State; the symbol in the face text colour keeps more than 12:1 against either.
 */
export const POWER_CAP_COLOURS = Object.freeze({
  cap: "#202328",
  pressed: "#111316",
} as const);

/** The colour of a still Ring_Form; the Pending pulse steps through `PENDING_PULSE_LEVELS`. */
export function ringColour(form: RingForm): string {
  switch (form.form) {
    case "Dim":
      return RING_COLOURS.dim;
    case "Pending":
      return RING_COLOURS.mid;
    case "Lit":
      return form.step === 1
        ? RING_COLOURS.step1
        : form.step === 2
          ? RING_COLOURS.step2
          : RING_COLOURS.step3;
  }
}

/** The four 250 ms levels of the Pending pulse, repeated: Dim, mid, step 1, mid (Req 37.5). */
export const PENDING_PULSE_LEVELS: readonly string[] = Object.freeze([
  RING_COLOURS.dim,
  RING_COLOURS.mid,
  RING_COLOURS.step1,
  RING_COLOURS.mid,
]);

/** The length of each level of the Pending pulse (Req 37.5). */
export const PENDING_PULSE_STEP_MS = 250;

/** The segments of the still reduced-motion Pending ring, drawn at `RING_COLOURS.mid` (Req 37.6). */
export const PENDING_STILL_SEGMENTS = 8;

/**
 * The level of the Pending pulse at clock time `time` (milliseconds), an index into
 * `PENDING_PULSE_LEVELS`: each level lasts `PENDING_PULSE_STEP_MS`, and the four repeat (Req 37.5).
 * Every pulsing ring of a frame shows the same level.
 */
export function pendingPulseLevel(time: number): number {
  const step = Math.floor(time / PENDING_PULSE_STEP_MS);
  const n = PENDING_PULSE_LEVELS.length;
  return ((step % n) + n) % n;
}

/** The colour of the Pending pulse at clock time `time` (Req 37.5). */
export function pendingPulseColour(time: number): string {
  return PENDING_PULSE_LEVELS[pendingPulseLevel(time)] as string;
}

/**
 * The clock time of the next level of the Pending pulse after `time`: the frame loop draws a
 * frame for the pulse only there (Req 37.5; Requirement 21, criterion 3).
 */
export function nextPendingPulseStep(time: number): number {
  return (Math.floor(time / PENDING_PULSE_STEP_MS) + 1) * PENDING_PULSE_STEP_MS;
}

// ---- The press form (Req 36.8) -----------------------------------------------------------------

/** How long the press form lasts (Req 36.8). */
export const POWER_PRESS_MS = 200;
/** The cap's diameter in the press form, as a share of its own, without reduced motion (Req 36.8). */
export const POWER_PRESS_SCALE = 0.85;

/** Whether a press taken at clock time `pressedAt` still shows its press form at `time`. */
export function pressFormShown(pressedAt: number, time: number): boolean {
  return time >= pressedAt && time < pressedAt + POWER_PRESS_MS;
}

// ---- The press (Req 36.3 to 36.6) --------------------------------------------------------------

/** How long an Operation_Permission counts as determined for a press (Req 36.3, 36.5). */
export const POWER_BUTTON_PERMISSION_MAX_AGE_MS = PERMISSION_REFRESH_MS;

/** What a press of the Power_Button does. */
export type PowerButtonAction =
  /** Request Power_On, without a Confirmation_Dialog (Req 36.3). */
  | "power-on"
  /** Request Power_Off through the Confirmation_Dialog (Req 36.4). */
  | "power-off"
  /** Put the VM_Server's Front_Panel in Interactive_Mode, which explains the case (Req 36.5). */
  | "open-panel"
  /** A press on the VM_Server's front face: the camera is beyond Interaction_Distance (Req 36.6). */
  | "select";

/** What `powerButtonAction` reads beside the displayed state. */
export interface PowerButtonContext extends OperationContext {
  readonly decls: readonly ExtensionDeclarationPublic[];
  /** When the known Operation_Permission was determined, or undefined while it is not. */
  permissionDeterminedAt(target: EntityKey, operation: OperationName): number | undefined;
  /** The current time, epoch milliseconds. */
  readonly now: number;
}

const POWER_ON = "Power_On" as OperationName;
const POWER_OFF = "Power_Off" as OperationName;

/**
 * Whether the declarations give the entity kind a Power_On or a Power_Off Operation: the kinds
 * whose Equipment can carry a Power_Button. Read from the declared Operations, so the core names
 * no kind (hall-polish Requirement 1, criterion 3).
 */
export function hasPowerOperations(
  decls: readonly ExtensionDeclarationPublic[],
  kind: KindName,
): boolean {
  return decls.some((decl) =>
    decl.operations.some(
      (op) => op.targetKind === kind && (op.name === POWER_ON || op.name === POWER_OFF),
    ),
  );
}

/**
 * What a press on the Power_Button of the VM `vmKey` does (Req 36.3 to 36.6):
 * - `select` beyond Interaction_Distance, or where the state holds no entity `vmKey` whose kind
 *   the declarations give Power_On or Power_Off (`hasPowerOperations`);
 * - `power-on` for a displayed Stopped VM whose Power_On the Front_Panel offers and whose
 *   Operation_Permission is Permitted and was determined at most 5 minutes before `now`;
 * - `power-off` likewise for a Running VM and Power_Off;
 * - `open-panel` otherwise: no Cloud_Identity, the Operation not offered, the permission Refused,
 *   Unknown, undetermined, or older than 5 minutes, or a Power_State other than Running and
 *   Stopped (decisions item 64).
 */
export function powerButtonAction(
  state: DisplayedState,
  vmKey: EntityKey,
  context: PowerButtonContext,
  withinInteraction: boolean,
): PowerButtonAction {
  if (!withinInteraction) return "select";
  const displayed = withPendingOverlay(state, context.pending);
  const vm = displayed.entities.get(vmKey);
  if (vm === undefined || !hasPowerOperations(context.decls, vm.kind)) return "select";
  const power = powerStateOf(vm.fields.powerState);
  const operation = power === "Stopped" ? POWER_ON : power === "Running" ? POWER_OFF : undefined;
  if (operation === undefined) return "open-panel";
  const offered = targetOperations(displayed, vmKey, context.decls, context).entries.some(
    (entry) => entry.operation === operation && entry.status === "offered",
  );
  if (!offered || context.permission(vmKey, operation) !== "Permitted") return "open-panel";
  const at = context.permissionDeterminedAt(vmKey, operation);
  if (
    at === undefined ||
    context.now - at > POWER_BUTTON_PERMISSION_MAX_AGE_MS ||
    at > context.now
  ) {
    return "open-panel";
  }
  return operation === POWER_ON ? "power-on" : "power-off";
}

// ---- The pick target (Req 36.2) ----------------------------------------------------------------

/** The least width of the pick target (Req 36.2). */
export const POWER_BUTTON_PICK_WIDTH = 0.04;

/**
 * The face-local pick target of the Power_Button of `layout`, or undefined where the face has no
 * Power_Button: the full face height, `POWER_BUTTON_PICK_WIDTH` wide and centred on the button,
 * clipped to the face, and covering no part of the face but the Power_Button and the right rack
 * ear (Req 36.2). Where the ring is below about 28 mm (faces under about 56 mm), 20 mm left of the
 * centre reaches the Health_State icon; the left edge then stops at the icon's right edge, so a
 * press on the icon never powers the VM, and the target is narrower than 40 mm by that much.
 */
export function powerButtonPickTarget(
  layout: Pick<FaceDesignLayout, "height" | "zones" | "healthIcon" | "powerButton">,
): FaceDesignRect | undefined {
  const button = layout.powerButton;
  if (button === undefined) return undefined;
  const cx = (button.ring.x0 + button.ring.x1) / 2;
  const half = POWER_BUTTON_PICK_WIDTH / 2;
  return {
    x0: Math.max(cx - half, layout.healthIcon.x1),
    x1: Math.min(cx + half, layout.zones.rightMargin.x1),
    y0: -layout.height / 2,
    y1: layout.height / 2,
  };
}

/**
 * The parts that place the Control_Zone of a face with a Power_Button. The Status_LED, its icon,
 * and the Power_Button lie at positions that depend only on the face height (`faceDesignLayout`),
 * so the other parts do not move the pick target.
 */
const POWER_BUTTON_PARTS: FaceDesignParts = Object.freeze({
  lowerLine: Object.freeze({ kind: "none" }),
  kindTag: false,
  powerButton: true,
  typeAccent: false,
  patternDetails: Object.freeze([]),
});

/**
 * Whether the face-local point (`u` right of the face centre, `v` up from it, in metres on a
 * face `width` by `height`) lies on the pick target of the face's Power_Button (Req 36.2). The
 * Face_Design is laid out on the 0.480 m face and scaled in u to the face's width, as
 * `equipment-instances.ts` draws it.
 */
export function onPowerButtonTarget(width: number, height: number, u: number, v: number): boolean {
  if (!(width > 0) || !(height > 0) || !Number.isFinite(height)) return false;
  const target = powerButtonPickTarget(faceDesignLayout(height, POWER_BUTTON_PARTS));
  if (target === undefined) return false;
  const x = (u * FACE_WIDTH) / width;
  return x >= target.x0 && x <= target.x1 && v >= target.y0 && v <= target.y1;
}

// ---- The words of a press (Req 36.9, 36.11, 37.8) ---------------------------------------------

/** The tooltip statement of a Running VM whose `cpuUtilization` is not read (Req 37.8). */
export const NO_ACTIVITY_READ_TEXT = "No activity is read";

/**
 * The line at the top of the VM_Server's tooltip while the pointer rests on the pick target
 * (Req 36.9): the action that a press takes, with the activity statement of Req 37.8 where the
 * displayed Power_State is Running and no `cpuUtilization` is read. The time of a stale read is
 * the tooltip's own "Activity last read" line.
 */
export function powerButtonTooltipLine(
  action: PowerButtonAction,
  name: string,
  powerState: PowerState,
  cpuUtilization: unknown,
): string {
  const line =
    action === "power-on"
      ? `Power on ${name}`
      : action === "power-off"
        ? `Power off ${name}`
        : action === "open-panel"
          ? `Open the front panel of ${name}`
          : `Select ${name}`;
  const unread =
    powerState === "Running" &&
    (typeof cpuUtilization !== "number" || !Number.isFinite(cpuUtilization));
  return unread ? `${line} · ${NO_ACTIVITY_READ_TEXT}` : line;
}

/** What the Screen_Reader_Live_Region says after a press (Req 36.11); none for `select`. */
export function powerButtonAnnouncement(
  action: PowerButtonAction,
  name: string,
): string | undefined {
  switch (action) {
    case "power-on":
      return `Power_On requested for ${name}.`;
    case "power-off":
      return `The Confirmation_Dialog asks to confirm Power_Off of ${name}.`;
    case "open-panel":
      return `The Front_Panel of ${name} opened.`;
    case "select":
      return undefined;
  }
}

/** The Operation that a press requests, or undefined where it requests none. */
export function powerButtonOperation(action: PowerButtonAction): OperationName | undefined {
  return action === "power-on" ? POWER_ON : action === "power-off" ? POWER_OFF : undefined;
}
