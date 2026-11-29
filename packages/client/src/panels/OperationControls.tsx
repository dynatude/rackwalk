// The Operation entries, the Cloud_Identity line, and the active Operations that the panel in
// Interactive_Mode and the entity details show (vm-operations tasks.md, task 9.9; Requirement 2;
// Requirement 5, criterion 2). The content comes from `panel-model.ts`; these views only render it.
//
// An offered Operation is a button that reports the pick with its own element, so the
// Confirmation_Dialog can return focus to it. A not-permitted Operation is a button marked
// `aria-disabled` with the text "Not permitted by the provider" (Req 2.9): it keeps its place in
// the tab order (Req 8.2), so keyboard and screen reader Users learn why the Operation is not
// offered, and a click does nothing.
import type { ActiveOperation, OperationName } from "@rackwalk/contract";
import type { CSSProperties, JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { OperationTargetKey } from "../state/displayed-state.js";
import {
  activeOperationTexts,
  OPERATION_TEXTS,
  type OperationEntry,
  runsAsText,
} from "./panel-model.js";

/** The User picked an offered Operation. */
export interface OperationPick {
  readonly target: OperationTargetKey;
  readonly operation: OperationName;
  /** The control that the User used, to return focus to after the Confirmation_Dialog. */
  readonly invoker: HTMLElement | null;
}

/** The time between two updates of the elapsed times. */
export const ELAPSED_TICK_MS = 1000;

/** The current time from `now`, updated every second while `ticking`. */
export function useNow(ticking: boolean, now: () => number = Date.now): number {
  const [time, setTime] = useState(now);
  useEffect(() => {
    if (!ticking) return;
    setTime(now());
    const handle = setInterval(() => setTime(now()), ELAPSED_TICK_MS);
    return () => clearInterval(handle);
  }, [ticking, now]);
  return ticking ? time : now();
}

export interface OperationButtonProps {
  entry: OperationEntry;
  style: CSSProperties;
  disabledStyle: CSSProperties;
  onOperation: ((pick: OperationPick) => void) | undefined;
  /** Extra attributes, such as the panel's `data-focus-id` and `onFocus`. */
  extra?: Record<string, unknown>;
}

/** One Operation entry; see the file header. */
export function OperationButton(props: OperationButtonProps): JSX.Element {
  const { entry, onOperation } = props;
  if (entry.status === "not-permitted") {
    return (
      <button
        type="button"
        class="rw-control rw-operation"
        aria-disabled="true"
        data-operation={entry.operation}
        style={props.disabledStyle}
        {...props.extra}
      >
        {entry.label}: {OPERATION_TEXTS.notPermitted}
      </button>
    );
  }
  return (
    <button
      type="button"
      class="rw-control rw-operation"
      data-operation={entry.operation}
      style={props.style}
      onClick={(event) =>
        onOperation?.({
          target: entry.target,
          operation: entry.operation,
          invoker: event.currentTarget,
        })
      }
      {...props.extra}
    >
      {entry.label}
    </button>
  );
}

/** The Cloud_Identity line of Req 2.8. */
export function RunsAs({
  name,
  style,
}: {
  name: string | undefined;
  style: CSSProperties;
}): JSX.Element | null {
  return name === undefined ? null : <p style={style}>{runsAsText(name)}</p>;
}

/** The name and elapsed time of each active Operation (Req 5.2); nothing where none is active. */
export function ActiveOperations({
  active,
  now,
  style,
}: {
  active: readonly ActiveOperation[];
  now: number;
  style: CSSProperties;
}): JSX.Element | null {
  if (active.length === 0) return null;
  return (
    <ul aria-label={OPERATION_TEXTS.activeHeading} style={{ ...LIST, ...style }}>
      {activeOperationTexts(active, now).map((op) => (
        <li key={op.id} class="rw-active-operation">
          {op.label} in progress · {op.elapsed}
        </li>
      ))}
    </ul>
  );
}

const LIST: CSSProperties = { listStyle: "none", margin: "2px 0", padding: "0" };
