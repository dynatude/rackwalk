// The Confirmation_Dialog (vm-operations tasks.md, task 9.12; design.md, "overlays/
// ConfirmationDialog.tsx"; Requirement 4; Requirement 8, criterion 1). It renders the state of
// `operations/confirmation-model.ts` that the operations controller holds, and reports the User's
// actions back to it; it decides nothing itself.
//
// A modal dialog: a backdrop covers the page, so a pointer click outside the dialog reaches
// nothing behind it. The Cancel control and Escape dismiss it (Req 4.4). Tab and Shift+Tab stay within the dialog's controls,
// Escape cancels, and no key inside the dialog reaches the Hall_View or the Focus_Switch_Key
// handler of the Overlay_Panels. When the dialog opens, focus goes to its first control; when it
// closes, focus returns to the control that opened it, where that control is still on the page.
//
// After the target's state changed (Req 4.7), the dialog states the new state. An Operation that
// requires the typed name is confirmed again by typing the name again; any other Operation shows
// a control by which the User acknowledges the new state before the confirm control is enabled.
import type { CSSProperties, JSX } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { spokenKind } from "../a11y/announcements.js";
import type { ConfirmationDialogState } from "../operations/confirmation-model.js";
import type { OpenDialog } from "../operations/operations-controller.js";
import { operationLabel } from "../operations/operations-store.js";
import { fieldValueText } from "../panels/format.js";
import {
  BUTTON_STYLE,
  ERROR_STYLE,
  HEADING_STYLE,
  MUTED_STYLE,
  OVERLAY_CLASS,
  PANEL_STYLE,
  textStyle,
} from "./styles.js";

/** The fixed texts of the dialog. */
export const CONFIRMATION_TEXTS = Object.freeze({
  confirm: "Confirm",
  cancel: "Cancel",
  acknowledge: "I have reviewed the new state",
});

export interface ConfirmationDialogProps {
  dialog: OpenDialog;
  onTypeName(text: string): void;
  onAcknowledge(): void;
  onConfirm(): void;
  onCancel(): void;
}

const HEADING_ID = "rw-confirmation-heading";
const IMPACT_ID = "rw-confirmation-impact";
const NAME_INPUT_ID = "rw-confirmation-name";
const FOCUSABLE = "button:not([disabled]), input:not([disabled])";

/** The heading of the dialog. */
export function confirmationHeading(state: ConfirmationDialogState): string {
  return `Confirm ${operationLabel(state.operation)}`;
}

/** The Rack_Slots as the dialog shows them. */
export function rackSlotsText(slots: readonly number[]): string {
  if (slots.length === 0) return "Not placed";
  if (slots.length === 1) return `Rack_Slot ${slots[0]}`;
  return `Rack_Slots ${slots[0]} to ${slots[slots.length - 1]}`;
}

/** The text of the Enter_Maintenance counts (Req 4.2). */
export function hostVmsText(counts: { total: number; running: number }): string {
  const vms = counts.total === 1 ? "1 VM" : `${counts.total} VMs`;
  return `The Host runs ${vms}, ${counts.running} of them Running.`;
}

/** The text that the dialog shows after the target's state changed (Req 4.7). */
export function stateChangedText(state: ConfirmationDialogState): string {
  const entity =
    state.entityState === undefined
      ? ""
      : ` The entity's state is ${fieldValueText(state.entityState)}.`;
  const again = state.requiresTypedName
    ? "Type the name again to confirm."
    : "Review it and confirm again.";
  return `The state of the target changed to ${fieldValueText(state.targetState)}.${entity} ${again}`;
}

const BACKDROP_STYLE: CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(0, 0, 0, 0.5)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  zIndex: 1000,
};

const DIALOG_STYLE: CSSProperties = { ...PANEL_STYLE, maxWidth: "32rem", width: "90%" };

const INPUT_STYLE: CSSProperties = {
  ...textStyle("control-text"),
  font: "inherit",
  padding: "4px",
  width: "100%",
  boxSizing: "border-box",
};

const DISABLED_BUTTON: CSSProperties = {
  ...BUTTON_STYLE,
  ...textStyle("panel-muted-text"),
  cursor: "not-allowed",
};

/** The Confirmation_Dialog; see the file header. */
export function ConfirmationDialog(props: ConfirmationDialogProps): JSX.Element {
  const { dialog, onTypeName, onAcknowledge, onConfirm, onCancel } = props;
  const { state, invoker } = dialog;
  const rootRef = useRef<HTMLDivElement>(null);

  // Focus the first control on open; return focus to the invoker on close.
  useEffect(() => {
    rootRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    return () => {
      if (invoker?.isConnected === true) invoker.focus();
    };
  }, [invoker]);

  // The acknowledge control leaves the dialog once used: focus moves to the first control left.
  const wasChanged = useRef(state.stateChanged);
  useEffect(() => {
    if (wasChanged.current && !state.stateChanged) {
      rootRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    }
    wasChanged.current = state.stateChanged;
  }, [state.stateChanged]);

  const onKeyDown = (event: KeyboardEvent): void => {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
      return;
    }
    if (event.key !== "Tab") return;
    const root = rootRef.current;
    if (root === null) return;
    const controls = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (first === undefined || last === undefined) {
      event.preventDefault();
      return;
    }
    const active = root.ownerDocument.activeElement;
    if (event.shiftKey && (active === first || !root.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !root.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  };

  const target = `${spokenKind(state.targetKind)} ${state.targetName}`;
  const { location } = state;
  return (
    <div class={OVERLAY_CLASS} style={BACKDROP_STYLE}>
      <div
        ref={rootRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={HEADING_ID}
        aria-describedby={IMPACT_ID}
        style={DIALOG_STYLE}
        onKeyDown={onKeyDown}
      >
        <h2 id={HEADING_ID} style={HEADING_STYLE}>
          {confirmationHeading(state)}
        </h2>
        <dl style={{ margin: "4px 0" }}>
          <dt>Target</dt>
          <dd>{target}</dd>
          {state.targetIdentifier === undefined ? null : (
            <>
              <dt>Identifier</dt>
              <dd>{state.targetIdentifier}</dd>
            </>
          )}
          {state.entityName === undefined ? null : (
            <>
              <dt>Entity</dt>
              <dd>{state.entityName}</dd>
            </>
          )}
          <dt>Location</dt>
          <dd>
            {location.dataHall}, {location.row}, {location.rack},{" "}
            {rackSlotsText(location.rackSlots)}
          </dd>
          <dt>Current state</dt>
          <dd>{fieldValueText(state.targetState)}</dd>
        </dl>
        <p id={IMPACT_ID}>{state.impactStatement}</p>
        {state.hostVms === undefined ? null : <p>{hostVmsText(state.hostVms)}</p>}
        {state.stateChanged ? (
          <div role="alert">
            <p style={ERROR_STYLE}>{stateChangedText(state)}</p>
            <button type="button" style={BUTTON_STYLE} onClick={onAcknowledge}>
              {CONFIRMATION_TEXTS.acknowledge}
            </button>
          </div>
        ) : null}
        {state.requiresTypedName ? (
          <p>
            <label for={NAME_INPUT_ID}>
              Type <strong>{state.targetName}</strong> to confirm
            </label>
            <input
              id={NAME_INPUT_ID}
              type="text"
              autocomplete="off"
              spellcheck={false}
              style={INPUT_STYLE}
              value={state.typedName}
              onInput={(event) => onTypeName(event.currentTarget.value)}
            />
          </p>
        ) : null}
        <p style={MUTED_STYLE}>Escape cancels.</p>
        <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
          <button type="button" style={BUTTON_STYLE} onClick={onCancel}>
            {CONFIRMATION_TEXTS.cancel}
          </button>
          <button
            type="button"
            style={state.confirmEnabled ? BUTTON_STYLE : DISABLED_BUTTON}
            disabled={!state.confirmEnabled}
            onClick={onConfirm}
          >
            {CONFIRMATION_TEXTS.confirm}
          </button>
        </div>
      </div>
    </div>
  );
}
