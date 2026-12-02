// The details of an Extension entity without Equipment that is not a Group_Entity (hall-view
// tasks.md, task 14.4; design choice 23; Requirement 2, criterion 9): an Overlay_Panel that shows
// the entity's kind, identifier, name, and Health_State with its recorded reason, and the label and
// value of each field that the Extension_Declaration declares for the entity's kind. The camera
// does not move.
//
// The panel reads the entity from the displayed state of the current Data_Hall and follows
// `hallVersion`, so it stays current with State_Sync updates. While the entity's Data_Hall is still
// loading (a search result in another Data_Hall opens it first) the panel says so; once the
// Data_Hall no longer holds the entity, it says that instead.
//
// Operations (vm-operations tasks.md, task 9.9; Requirement 2, criteria 3, 7 to 9; Requirement 5,
// criterion 2; Requirement 7, criterion 8): with an `operations` context the details list the
// entity's offered and not-permitted Operations (`targetOperations`), the Cloud_Identity name, and
// the Cloud_Sign_In control (`operationAccess`); the name and elapsed time of each active Operation
// on the entity show whether or not a context is given.
//
// Copy identifier (hall-polish tasks.md, task 22.6; Requirement 19, criteria 1 to 3): beside the
// shown identifier, `CopyIdentifierControl` writes it through the injected `ClipboardLike`,
// announces COPY_IDENTIFIER_TEXTS.copied in the Screen_Reader_Live_Region, and shows the same
// statement beside the control for COPY_STATEMENT_MS on the injected timers. Where the clipboard
// is absent or refuses, the identifier's text is selected and the selected statement is announced
// and shown instead. The control is exported so the details of a Component can show it too.
//
// Open at the provider (hall-polish tasks.md, task 32.7; Requirement 19, criteria 4 and 11): with a
// `consoleLink` context, opening the details requests the item's Console_Link (`useConsoleLink`,
// over `GET /api/console-link`). Where an address returns, `ConsoleLinkControl` labelled "Open in
// the AWS console" or "Open in the Azure portal" checks it again with `allowedConsoleLink` and
// opens it with `window.open` and the features `noopener,noreferrer`. A failed request, an item
// without a Console_Link, and an address outside the rules show no control and no message. The
// hook and the control are exported for the details of the panel in Interactive_Mode.

import type { ReadonlySignal } from "@preact/signals";
import {
  allowedConsoleLink,
  type ComponentKey,
  type ConnectionId,
  type ConsoleLinkResponse,
  type DataHallId,
  type EntityKey,
  type ProductionAdapterType,
} from "@rackwalk/contract";
import { type ButtonHTMLAttributes, Fragment, type JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { ClipboardLike } from "../app/bootstrap.js";
import type { AppStore } from "../app/store.js";
import { itemHealth } from "../health/displayed-health.js";
import { itemReason } from "../health/reasons.js";
import {
  ActiveOperations,
  OperationButton,
  type OperationPick,
  RunsAs,
  useNow,
} from "../panels/OperationControls.js";
import { declaredFields, panelFields } from "../panels/panel-content.js";
import {
  OPERATION_TEXTS,
  type OperationContext,
  operationAccess,
  targetOperations,
} from "../panels/panel-model.js";
import { fieldValueText } from "../render-model/component-instances.js";
import { activeOperationsOn, type OperationTargetKey } from "../state/displayed-state.js";
import { HEALTH_BADGE_STYLE } from "./palette.js";
import {
  BUTTON_STYLE,
  FIELD_LABEL_STYLE,
  FIELD_LIST_STYLE,
  FIELD_VALUE_STYLE,
  HEADING_STYLE,
  MUTED_STYLE,
  OVERLAY_CLASS,
  PANEL_STYLE,
  SUBHEADING_STYLE,
  textStyle,
} from "./styles.js";

export interface EntityDetailsPanelProps {
  store: AppStore;
  /** The entity of the `details` route. */
  entity: EntityKey;
  /** The Data_Hall that holds the entity. */
  dataHall: DataHallId;
  onClose: () => void;
  /** What the details read to offer Operations (vm-operations Req 2); absent or null shows none. */
  operations?: ReadonlySignal<OperationContext | null>;
  /** The User picked an offered Operation. */
  onOperation?: (pick: OperationPick) => void;
  /** The User picked the Cloud_Sign_In control of the Cloud_Connection (Req 2.7, 7.8). */
  onCloudSignIn?: (connectionId: ConnectionId) => void;
  /** The entity is shown with Operations (Req 6.5); the returned function runs when it no longer is. */
  onOperationTargets?: (targets: readonly OperationTargetKey[]) => (() => void) | undefined;
  /** The clock of the elapsed times of active Operations (Req 5.2). Default `Date.now`. */
  now?: () => number;
  /** The clipboard, announcer, and timers of the Copy identifier control; absent shows none. */
  copy?: CopyIdentifierContext;
  /** The request and opener of the open-at-the-provider control (Req 19.4); absent shows none. */
  consoleLink?: ConsoleLinkContext;
}

/** What the Copy identifier control needs (hall-polish Req 19.1 to 19.3). */
export interface CopyIdentifierContext {
  /** Absent: the browser offers no clipboard, handled as a refusal (Req 19.3). */
  clipboard?: ClipboardLike;
  /** Speaks a text in the Screen_Reader_Live_Region. */
  announce(text: string): void;
  timers: {
    setTimeout(callback: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
}

/** The texts of the Copy identifier control; every value appears as text only. */
export const COPY_IDENTIFIER_TEXTS = {
  label: "Copy identifier",
  copied: "Identifier copied.",
  selected:
    "The browser did not allow copying. The identifier is selected, so you can copy it with the keyboard.",
} as const;

/** How long the statement shows beside the control (Req 19.2). */
export const COPY_STATEMENT_MS = 2000;

/**
 * Writes `identifier` to the clipboard: "copied" once the write succeeds, "refused" where the
 * clipboard is absent, throws, or rejects (Req 19.3).
 */
export async function copyIdentifier(
  identifier: string,
  clipboard: ClipboardLike | undefined,
): Promise<"copied" | "refused"> {
  if (clipboard === undefined) return "refused";
  try {
    await clipboard.writeText(identifier);
    return "copied";
  } catch {
    return "refused";
  }
}

/** The shown identifier with its Copy identifier control (Req 19.1 to 19.3). */
export function CopyIdentifierControl({
  identifier,
  copy,
  button,
}: {
  identifier: string;
  copy: CopyIdentifierContext;
  /**
   * Attributes for the button, such as the class, style, and focus attributes of the panel in
   * Interactive_Mode, so the button takes its place in that panel's tab order.
   */
  button?: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "type">;
}): JSX.Element {
  const [statement, setStatement] = useState<string | null>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const timer = useRef<unknown>(null);
  const live = useRef(true);
  const latest = useRef(copy);
  latest.current = copy;
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      if (timer.current !== null) latest.current.timers.clearTimeout(timer.current);
      timer.current = null;
    };
  }, []);

  const show = (text: string): void => {
    copy.announce(text);
    setStatement(text);
    if (timer.current !== null) copy.timers.clearTimeout(timer.current);
    timer.current = copy.timers.setTimeout(() => {
      timer.current = null;
      setStatement(null);
    }, COPY_STATEMENT_MS);
  };

  const onCopy = (): void => {
    void copyIdentifier(identifier, copy.clipboard).then((result) => {
      if (!live.current) return;
      if (result === "refused") selectText(textRef.current);
      show(result === "copied" ? COPY_IDENTIFIER_TEXTS.copied : COPY_IDENTIFIER_TEXTS.selected);
    });
  };

  return (
    <>
      <span ref={textRef} data-copy-identifier="text">
        {identifier}
      </span>{" "}
      <button
        style={COPY_STYLE}
        data-control="copy-identifier"
        {...button}
        type="button"
        onClick={onCopy}
      >
        {COPY_IDENTIFIER_TEXTS.label}
      </button>
      {statement === null ? null : (
        <span style={MUTED_STYLE} data-copy-identifier="statement">
          {" "}
          {statement}
        </span>
      )}
    </>
  );
}

// ---- Open at the provider (hall-polish Req 19.4, 19.11) -------------------------------------

/** The part of `window` that opens a Console_Link; the browser's `window` satisfies it. */
export interface WindowOpenerLike {
  open(url: string, target: string, features: string): unknown;
}

/** What the open-at-the-provider control needs (hall-polish Req 19.4, 19.11). */
export interface ConsoleLinkContext {
  /** Requests the Console_Link of the item, as `BackendClient.fetchConsoleLink` does. */
  request(key: EntityKey | ComponentKey): Promise<ConsoleLinkResponse>;
  /** Opens the address in a new browsing context, such as `window`. */
  opener: WindowOpenerLike;
}

/** A Console_Link that the backend returned. */
export type ConsoleLink = NonNullable<ConsoleLinkResponse["consoleLink"]>;

/** The label of the control for each Production_Adapter type (Req 19.4). */
export const CONSOLE_LINK_TEXTS: Readonly<Record<ProductionAdapterType, string>> = {
  aws: "Open in the AWS console",
  azure: "Open in the Azure portal",
};

/** The window features of the new browsing context: no opener and no referrer (Req 19.11). */
export const CONSOLE_LINK_WINDOW_FEATURES = "noopener,noreferrer";

/**
 * Checks the address against the rules of Requirement 19, criterion 6 again and, where it meets
 * them, opens it in a new browsing context without the opener and without a referrer. Returns
 * whether it opened the address.
 */
export function openConsoleLink(link: ConsoleLink, opener: WindowOpenerLike): boolean {
  if (!allowedConsoleLink(link.address, link.adapterType, link.region)) return false;
  opener.open(link.address, "_blank", CONSOLE_LINK_WINDOW_FEATURES);
  return true;
}

/**
 * Requests the Console_Link of `key` each time the key changes and returns it once it arrives, or
 * null: while no key or context is given, while the request runs, where the item has none, where
 * the address fails `allowedConsoleLink`, and where the request fails, which shows nothing.
 */
export function useConsoleLink(
  key: EntityKey | ComponentKey | undefined,
  context: ConsoleLinkContext | undefined,
): ConsoleLink | null {
  const [arrived, setArrived] = useState<{ key: string; link: ConsoleLink } | null>(null);
  const latest = useRef(context);
  latest.current = context;
  const enabled = context !== undefined;
  useEffect(() => {
    const current = latest.current;
    if (key === undefined || !enabled || current === undefined) return;
    let live = true;
    // A request that throws at once fails like one that rejects: no control, no message.
    new Promise<ConsoleLinkResponse>((resolve) => resolve(current.request(key))).then(
      (response) => {
        if (!live) return;
        const link = response.consoleLink;
        const allowed =
          link !== null && allowedConsoleLink(link.address, link.adapterType, link.region);
        setArrived(allowed ? { key, link } : null);
      },
      () => {
        if (live) setArrived(null);
      },
    );
    return () => {
      live = false;
    };
  }, [key, enabled]);
  return arrived !== null && arrived.key === key && enabled ? arrived.link : null;
}

/** The control that opens a Console_Link (Req 19.4, 19.11). */
export function ConsoleLinkControl({
  link,
  opener,
  button,
}: {
  link: ConsoleLink;
  opener: WindowOpenerLike;
  /** Attributes for the button, as for `CopyIdentifierControl`. */
  button?: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "type">;
}): JSX.Element {
  return (
    <button
      style={OPERATION_STYLE}
      data-control="console-link"
      {...button}
      type="button"
      onClick={() => {
        openConsoleLink(link, opener);
      }}
    >
      {CONSOLE_LINK_TEXTS[link.adapterType]}
    </button>
  );
}

/** Selects the text of `element` in its document, for a copy with the keyboard (Req 19.3). */
function selectText(element: HTMLElement | null): void {
  if (element === null) return;
  const doc = element.ownerDocument;
  const selection = doc.defaultView?.getSelection();
  if (selection === null || selection === undefined) return;
  const range = doc.createRange();
  range.selectNodeContents(element);
  selection.removeAllRanges();
  selection.addRange(range);
}

const HEADING_ID = "rw-entity-details-heading";

/** The entity details panel; see the file header. */
export function EntityDetailsPanel({
  store,
  entity: key,
  dataHall,
  onClose,
  operations,
  onOperation,
  onCloudSignIn,
  onOperationTargets,
  now: clock,
  copy,
  consoleLink,
}: EntityDetailsPanelProps): JSX.Element {
  void store.hallVersion.value;
  const state = store.displayed.value;
  const entity = state?.dataHallId === dataHall ? state.entities.get(key) : undefined;
  const link = useConsoleLink(entity === undefined ? undefined : key, consoleLink);
  const context = operations?.value ?? null;
  const active = state === null || entity === undefined ? [] : activeOperationsOn(state, key);
  const now = useNow(active.length > 0, clock);

  const asksPermissions = context !== null && entity !== undefined;
  useEffect(() => {
    if (!asksPermissions || onOperationTargets === undefined) return;
    return onOperationTargets([key]) ?? undefined;
  }, [asksPermissions, key, onOperationTargets]);

  const close = (
    <button type="button" style={BUTTON_STYLE} onClick={onClose}>
      Close details
    </button>
  );

  if (state === null || state.dataHallId !== dataHall || entity === undefined) {
    const loading = state === null || state.dataHallId !== dataHall;
    return (
      <section class={OVERLAY_CLASS} style={PANEL_STYLE} aria-labelledby={HEADING_ID}>
        <h2 id={HEADING_ID} style={HEADING_STYLE}>
          Details
        </h2>
        <p style={MUTED_STYLE}>
          {loading ? "Loading the details…" : "This item is no longer in the data hall."}
        </p>
        {close}
      </section>
    );
  }

  const health = itemHealth(state, key);
  const reason = itemReason(state, key);
  const decls = store.declarations.value;
  const fields = panelFields(entity.fields, declaredFields(decls, "entity", entity.kind), "all");
  const list = context === null ? undefined : targetOperations(state, key, decls, context);
  const access =
    context === null || list === undefined ? undefined : operationAccess(state, context, [list]);
  const showOperations =
    list !== undefined &&
    access !== undefined &&
    (list.entries.length > 0 || access.identityName !== undefined || access.signIn !== undefined);

  return (
    <section class={OVERLAY_CLASS} style={PANEL_STYLE} aria-labelledby={HEADING_ID}>
      <h2 id={HEADING_ID} style={HEADING_STYLE}>
        {entity.name}
      </h2>
      <dl style={FIELD_LIST_STYLE}>
        <dt style={FIELD_LABEL_STYLE}>Kind</dt>
        <dd style={FIELD_VALUE_STYLE}>{entity.kind}</dd>
        <dt style={FIELD_LABEL_STYLE}>Identifier</dt>
        <dd style={FIELD_VALUE_STYLE}>
          {copy === undefined ? (
            entity.providerId
          ) : (
            <CopyIdentifierControl key={key} identifier={entity.providerId} copy={copy} />
          )}
        </dd>
        <dt style={FIELD_LABEL_STYLE}>Name</dt>
        <dd style={FIELD_VALUE_STYLE}>{entity.name}</dd>
        <dt style={FIELD_LABEL_STYLE}>Health</dt>
        <dd style={FIELD_VALUE_STYLE}>
          <span
            style={{
              ...textStyle(HEALTH_BADGE_STYLE[health.state]),
              borderRadius: "3px",
              padding: "0 4px",
            }}
          >
            {health.state}
          </span>
        </dd>
        {reason === undefined ? null : (
          <>
            <dt style={FIELD_LABEL_STYLE}>Reason</dt>
            <dd style={FIELD_VALUE_STYLE}>{reason.text}</dd>
          </>
        )}
        {fields.map((field) => (
          <Fragment key={field.name}>
            <dt style={FIELD_LABEL_STYLE}>{field.label}</dt>
            <dd style={FIELD_VALUE_STYLE}>{fieldValueText(field.value)}</dd>
          </Fragment>
        ))}
      </dl>
      {link === null || consoleLink === undefined ? null : (
        <p>
          <ConsoleLinkControl link={link} opener={consoleLink.opener} />
        </p>
      )}
      <ActiveOperations active={active} now={now} style={MUTED_STYLE} />
      {showOperations && (
        <section aria-label={OPERATION_TEXTS.heading}>
          <h3 style={SUBHEADING_STYLE}>{OPERATION_TEXTS.heading}</h3>
          <RunsAs name={access.identityName} style={MUTED_STYLE} />
          {list.entries.map((entry) => (
            <OperationButton
              key={entry.controlId}
              entry={entry}
              style={OPERATION_STYLE}
              disabledStyle={NOT_PERMITTED_STYLE}
              onOperation={onOperation}
            />
          ))}
          {access.signIn !== undefined && (
            <button
              type="button"
              style={OPERATION_STYLE}
              data-control="cloud-sign-in"
              onClick={() => {
                if (access.signIn !== undefined) onCloudSignIn?.(access.signIn.connectionId);
              }}
            >
              {access.signIn.label}
            </button>
          )}
        </section>
      )}
      {close}
    </section>
  );
}

const OPERATION_STYLE = { ...BUTTON_STYLE, margin: "4px 4px 0 0" };
const COPY_STYLE = { ...BUTTON_STYLE, padding: "0 6px" };
const NOT_PERMITTED_STYLE = {
  ...OPERATION_STYLE,
  ...textStyle("panel-muted-text"),
  cursor: "not-allowed",
};
