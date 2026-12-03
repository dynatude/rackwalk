// The Front_Panel or Rear_Panel in Interactive_Mode (hall-view design.md, design choices 10 and
// 22; tasks.md, task 14.3; Requirement 4, criteria 1, 8, 15, and 17; Requirement 5, criterion 18;
// Requirement 9, criterion 6).
//
// The panel is DOM docked to one side of the viewport, clear of the Overlay_Panels in `avoid`,
// joined by a leader line to the projected centre of the Equipment face (`placement.ts`). It renders the content of task 14.2 through the
// model of `panel-model.ts` and reads the store's signals, so every value and Component it shows
// follows each State_Sync update while it is open (4.8). Its text sits on the opaque panel surface
// of `overlays/palette.ts` (9.6).
//
// Focus: the panel belongs to the Hall_View focus region, not to the Overlay_Panels (design choice
// 10). Its Components, its controls, and, after each Component, the drawn Links that end at it are
// buttons in the order of `panelTabOrder` (Req 9.14), so the browser's Tab walks them in that order
// and leaves the panel past either end (no keyboard trap). Each focus move is reported through
// `onFocusTarget`, so the shell can record it in the focus model, announce it, and show the
// tooltip; `focusRequest` lets the shell put focus back on an entry (Focus_Switch_Key, Req 9.8).
//
// Selecting a Component makes it the Selected_Item (5.18) and shows its details on the panel
// (4.15); the details' Group_Entities select the Group_Entity. The control of 4.16 asks the shell
// to move the camera to the Rear_Panel (4.17), which then puts the Rear_Panel in Interactive_Mode.
//
// Operations (vm-operations task 9.9): with an `operations` context, the panel shows the entries of
// `panel-model.ts` (offered controls and not-permitted entries, the Cloud_Identity name, and the
// Cloud_Sign_In control) and, in the details and with each Component, the name and elapsed time of
// active Operations. A pick is reported through `onOperation` and `onCloudSignIn`; the panel sends
// no request itself.
//
// Copy identifier (hall-polish task 22.6; Req 19.1 to 19.3): with a `copy` context, a selected
// Component's details show the identifier with the `CopyIdentifierControl` of
// `overlays/EntityDetailsPanel.tsx`. The control is a panel control (`PANEL_CONTROLS.copyIdentifier`)
// in the tab order of `panel-model.ts`, first in the Component's details.
//
// Open at the provider (hall-polish task 32.7; Req 19.4, 19.11): with a `consoleLink` context, the
// open View_Details request the Console_Link of the Equipment item's entity and a selected
// Component's details request that of the Component (`useConsoleLink`). Where an address returns,
// `ConsoleLinkControl` shows first in the View_Details (`PANEL_CONTROLS.entityConsoleLink`) or
// after the Copy identifier control (`PANEL_CONTROLS.componentConsoleLink`), in the tab order.
import type { ReadonlySignal } from "@preact/signals";
import { useComputed } from "@preact/signals";
import {
  type ComponentKey,
  type ConnectionId,
  type EntityKey,
  type HealthState,
  type LinkKey,
  SEVERITY_ORDER,
} from "@rackwalk/contract";
import type { ButtonHTMLAttributes, ComponentChildren, CSSProperties, JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type {
  InteractivePanel as FocusPanel,
  HallFocusTarget,
  PanelEntryFocus,
} from "../a11y/focus-order.js";
import type { AppStore } from "../app/store.js";
import type { RecordedReason } from "../health/reasons.js";
import { itemName } from "../health/reasons.js";
import {
  type ConsoleLinkContext,
  ConsoleLinkControl,
  type CopyIdentifierContext,
  CopyIdentifierControl,
  useConsoleLink,
} from "../overlays/EntityDetailsPanel.js";
import {
  HEALTH_BADGE_STYLE,
  HEALTH_TEXT_STYLE,
  overlayTextStyle,
  SURFACES,
  TEXT_COLOURS,
} from "../overlays/palette.js";
import type { DisplayedState, OperationTargetKey } from "../state/displayed-state.js";
import {
  bytesText,
  fieldValueText,
  locationText,
  NOT_REPORTED_TEXT,
  percentText,
  timeText,
} from "./format.js";
import {
  ActiveOperations,
  OperationButton,
  type OperationPick,
  RunsAs,
  useNow,
} from "./OperationControls.js";
import {
  type ComponentDetails,
  type EquipmentDetails,
  type FrontPanelContent,
  MAINTENANCE_MODE_TEXT,
  NO_HOST_REPORTED_TEXT,
  NO_SINGLE_ZONE_TEXT,
  type PanelComponent,
  type PanelField,
  POWER_STATES,
  type PowerIndicator,
} from "./panel-content.js";
import {
  focusEntryId,
  groupControlId,
  interactivePanelModel,
  OPERATION_TEXTS,
  type OperationContext,
  type OperationEntry,
  PANEL_CONTROLS,
  panelOrder,
} from "./panel-model.js";
import {
  type DockSide,
  dockRect,
  dockSide,
  leaderLine,
  PANEL_MARGIN,
  PANEL_WIDTH,
  type Pixel,
  type ScreenRect,
  type ViewportSize,
} from "./placement.js";

export interface InteractivePanelProps {
  store: AppStore;
  /** The projected centre of the Equipment face, which the Hall_Renderer shell sets each frame. */
  anchor: ReadonlySignal<Pixel | null>;
  /** The viewport size in CSS pixels. */
  viewport: ReadonlySignal<ViewportSize>;
  /**
   * The rectangles of the Overlay_Panels over the Hall_View, in its CSS pixels, that the panel
   * docks clear of (`dockRect`); absent or empty docks at the viewport's edge.
   */
  avoid?: ReadonlySignal<readonly ScreenRect[]>;
  /** The Links that the Hall_Renderer draws, for the tab order (Req 9.14). */
  drawnLinks: ReadonlySignal<ReadonlySet<LinkKey>>;
  /** An entry of the panel to move keyboard focus to, such as on the Focus_Switch_Key. */
  focusRequest?: ReadonlySignal<HallFocusTarget | null>;
  /** Keyboard focus moved onto an entry of the panel. */
  onFocusTarget?: (target: PanelEntryFocus) => void;
  /** The panel's tab order changed, or the panel closed (null). */
  onTabOrder?: (panel: FocusPanel | null) => void;
  /** The control of Req 4.16: move the camera to the Rear_Panel of the Equipment item (4.17). */
  onGoToRearPanel: (entityKey: EntityKey) => void;
  /**
   * What the panel reads to offer Operations (vm-operations Req 2); absent or null shows no
   * Operations. A new value re-renders the panel, so the caller replaces it when a Cloud_Identity,
   * an Operation_Permission, or the Session's Operations change.
   */
  operations?: ReadonlySignal<OperationContext | null>;
  /** The User picked an offered Operation (the Confirmation_Dialog or the request follows). */
  onOperation?: (pick: OperationPick) => void;
  /** The User picked the Cloud_Sign_In control of the Cloud_Connection (Req 2.7, 7.8). */
  onCloudSignIn?: (connectionId: ConnectionId) => void;
  /**
   * The User pressed the Power_Button control of a VM_Server's Front_Panel, by Enter or a click,
   * which counts as a pointer press within Interaction_Distance (hall-polish Req 36.10).
   */
  onPowerButton?: (entityKey: EntityKey) => void;
  /**
   * The targets whose Operation_Permissions the panel shows, on entering Interactive_Mode and on
   * each change (Req 6.5); the returned function runs when they change again or the panel closes.
   */
  onOperationTargets?: (targets: readonly OperationTargetKey[]) => (() => void) | undefined;
  /** The clock of the elapsed times of active Operations (Req 5.2). Default `Date.now`. */
  now?: () => number;
  /**
   * The clipboard, announcer, and timers of the Copy identifier control in a selected Component's
   * details (hall-polish Req 19.1 to 19.3); absent shows none.
   */
  copy?: CopyIdentifierContext;
  /**
   * The request and opener of the open-at-the-provider control in the View_Details and in a
   * selected Component's details (hall-polish Req 19.4, 19.11); absent shows none.
   */
  consoleLink?: ConsoleLinkContext;
}

/** The panel in Interactive_Mode, or nothing while no panel is in Interactive_Mode. */
export function InteractivePanel(props: InteractivePanelProps): JSX.Element | null {
  const panel = props.store.interactive.value;
  const { onTabOrder } = props;
  const open = panel !== null;
  useEffect(() => {
    if (!open) onTabOrder?.(null);
  }, [open, onTabOrder]);
  if (panel === null) return null;
  // A new panel starts with View_Details closed and its own dock side.
  return <PanelFrame key={`${panel.face}:${panel.equipment}`} {...props} />;
}

const NO_AVOID: readonly ScreenRect[] = [];

function sameRect(a: ScreenRect, b: ScreenRect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function PanelFrame(props: InteractivePanelProps): JSX.Element | null {
  const { store, anchor, viewport, avoid } = props;
  const sideRef = useRef<DockSide>("right");
  const placementRef = useRef<{ side: DockSide; rect: ScreenRect; moved: boolean } | null>(null);
  // The same object while the side and the rectangle stay, so only the leader line re-renders as
  // the anchor follows the camera.
  const placement = useComputed(() => {
    const size = viewport.value;
    const blocks = avoid?.value ?? NO_AVOID;
    const side = dockSide(anchor.value, size, sideRef.current, blocks);
    sideRef.current = side;
    const rect = dockRect(side, size, blocks);
    const last = placementRef.current;
    if (last !== null && last.side === side && sameRect(last.rect, rect)) return last;
    const next = { side, rect, moved: !sameRect(rect, dockRect(side, size)) };
    placementRef.current = next;
    return next;
  });
  const { side: dock, rect, moved } = placement.value;
  const edge = `${PANEL_MARGIN}px`;
  // At the viewport's edge the box sizes itself from its container; placed clear of the
  // Overlay_Panels it takes the rectangle of `dockRect`.
  const position: CSSProperties = moved
    ? {
        left: `${rect.x}px`,
        top: `${rect.y}px`,
        width: `${rect.width}px`,
        maxHeight: `${rect.height}px`,
      }
    : dock === "left"
      ? { left: edge }
      : { right: edge };
  return (
    <div class="rw-interactive" data-focus-region="hall">
      <style>{PANEL_CSS}</style>
      <Leader anchor={anchor} viewport={viewport} side={dock} rect={rect} />
      <div style={{ ...PANEL_BOX, ...position }}>
        <PanelBody {...props} store={store} />
      </div>
    </div>
  );
}

/** The leader line; only it follows the anchor each frame. */
function Leader(props: {
  anchor: ReadonlySignal<Pixel | null>;
  viewport: ReadonlySignal<ViewportSize>;
  side: DockSide;
  rect: ScreenRect;
}): JSX.Element | null {
  const size = props.viewport.value;
  const line = leaderLine(props.anchor.value, props.side, props.rect);
  if (line === null) return null;
  return (
    <svg
      aria-hidden="true"
      width={size.width}
      height={size.height}
      style={LEADER_SVG}
      data-testid="leader-line"
    >
      <line
        x1={line.from.x}
        y1={line.from.y}
        x2={line.to.x}
        y2={line.to.y}
        stroke={TEXT_COLOURS.primary}
        stroke-width={2}
      />
      <circle cx={line.from.x} cy={line.from.y} r={4} fill={TEXT_COLOURS.primary} />
    </svg>
  );
}

function PanelBody(props: InteractivePanelProps): JSX.Element | null {
  const { store, drawnLinks, focusRequest, onFocusTarget, onTabOrder, onGoToRearPanel } = props;
  const { onOperation, onCloudSignIn, onOperationTargets, copy, consoleLink } = props;
  const { onPowerButton } = props;
  const [detailsOpen, setDetailsOpen] = useState(false);
  const rootRef = useRef<HTMLElement>(null);

  void store.hallVersion.value;
  const state = store.displayed.value;
  const decls = store.declarations.value;
  const panel = store.interactive.value;
  const selection = store.selection.value;
  const drawn = drawnLinks.value;
  const request = focusRequest?.value ?? null;
  const context = props.operations?.value ?? undefined;

  // The Console_Links of the open View_Details and of the selected Component (Req 19.4).
  const detailsEntity =
    panel !== null && panel.face === "front" && detailsOpen && state?.entities.has(panel.equipment)
      ? panel.equipment
      : undefined;
  const selectedComponentKey =
    panel !== null && selection.kind === "item"
      ? state?.components.get(selection.key as ComponentKey)?.entityKey === panel.equipment
        ? (selection.key as ComponentKey)
        : undefined
      : undefined;
  const entityLink = useConsoleLink(detailsEntity, consoleLink);
  const componentLink = useConsoleLink(selectedComponentKey, consoleLink);

  const model =
    state === null
      ? undefined
      : interactivePanelModel(state, panel, selection, detailsOpen, decls, context, {
          copyIdentifier: copy !== undefined,
          consoleLink: { entity: entityLink !== null, component: componentLink !== null },
        });
  const order =
    state === null || model === undefined ? [] : panelOrder(state, model, (key) => drawn.has(key));
  const signature = order.map(focusEntryId).join("\n");
  const entityKey = model?.entityKey;
  const face = model?.face;
  const ticking =
    model !== undefined &&
    (model.entityActive.length > 0 ||
      [...model.componentActive.values()].some((list) => list.length > 0));
  const now = useNow(ticking, props.now);

  // The permission requests of the targets shown (Req 6.5). `targetsKey` stands for the targets.
  const targetsKey = (model?.operations?.targets ?? []).join("\n");
  useEffect(() => {
    if (targetsKey === "" || onOperationTargets === undefined) return;
    return onOperationTargets(targetsKey.split("\n") as OperationTargetKey[]) ?? undefined;
  }, [targetsKey, onOperationTargets]);

  // The shell keeps the tab order for `tabInHall` and `isHallTargetShown`.
  // `signature` stands for `order` in the dependencies.
  useEffect(() => {
    if (entityKey === undefined || face === undefined) onTabOrder?.(null);
    else onTabOrder?.({ panel: { entityKey, face }, order });
  }, [signature, entityKey, face, onTabOrder]);

  // Focus requested by the shell, on an entry that this panel shows.
  useEffect(() => {
    if (request === null || request.kind === "panel" || entityKey === undefined) return;
    if (request.entityKey !== entityKey || request.face !== face) return;
    const id = focusEntryId(request);
    const target = rootRef.current?.querySelector<HTMLElement>(
      `[data-focus-id="${cssEscape(id)}"]`,
    );
    target?.focus();
  }, [request, entityKey, face]);

  if (state === null || model === undefined) return null;

  const linksAfter = new Map<ComponentKey, PanelEntryFocus[]>();
  for (const entry of order) {
    if (entry.kind !== "link") continue;
    const list = linksAfter.get(entry.after) ?? [];
    list.push(entry);
    linksAfter.set(entry.after, list);
  }
  const ref = { entityKey: model.entityKey, face: model.face };
  const focusProps = (target: PanelEntryFocus) => ({
    "data-focus-id": focusEntryId(target),
    onFocus: () => onFocusTarget?.(target),
  });
  const componentButton = (
    key: ComponentKey,
    label: JSX.Element,
    tabbable: boolean,
  ): JSX.Element => {
    const target: PanelEntryFocus = { ...ref, kind: "component", key };
    const selected = model.selectedComponent === key;
    return (
      <>
        <button
          type="button"
          class="rw-entry"
          aria-pressed={selected}
          tabIndex={tabbable ? 0 : -1}
          style={selected ? SELECTED_ENTRY : ENTRY}
          onClick={() => store.selectItem(key)}
          {...(tabbable ? focusProps(target) : {})}
        >
          {label}
        </button>
        {tabbable &&
          (linksAfter.get(key) ?? []).map((link) =>
            link.kind === "link" ? (
              <button
                key={focusEntryId(link)}
                type="button"
                class="rw-entry rw-link"
                style={LINK_ENTRY}
                onClick={() => store.selectItem(link.key)}
                {...focusProps(link)}
              >
                {linkLabel(state, link.key)}
              </button>
            ) : null,
          )}
        {tabbable && (
          <ActiveOperations active={model.componentActive.get(key) ?? []} now={now} style={MUTED} />
        )}
        {tabbable && (model.operations?.components.get(key) ?? []).map(operationButton)}
      </>
    );
  };
  // Operation controls carry their place in the tab order (`entry.controlId`).
  const operationButton = (entry: OperationEntry): JSX.Element => (
    <OperationButton
      key={entry.controlId}
      entry={entry}
      style={CONTROL}
      disabledStyle={DISABLED_CONTROL}
      onOperation={onOperation}
      extra={focusProps({ ...ref, kind: "control", id: entry.controlId })}
    />
  );
  const control = (
    id: string,
    text: string,
    onClick: () => void,
    extra: ButtonHTMLAttributes<HTMLButtonElement> = {},
  ) => (
    <button
      type="button"
      class="rw-control"
      style={CONTROL}
      onClick={onClick}
      {...extra}
      {...focusProps({ ...ref, kind: "control", id })}
    >
      {text}
    </button>
  );

  const ops = model.operations;
  const signIn = ops?.access.signIn;
  const content = model.faceContent.content;
  const faceName = model.face === "front" ? "Front_Panel" : "Rear_Panel";
  const headingId = `rw-panel-heading-${cssId(model.entityKey)}-${model.face}`;

  return (
    <section ref={rootRef} aria-labelledby={headingId} style={PANEL_INNER}>
      <header style={HEADER}>
        <h2 id={headingId} style={HEADING}>
          {content.name}
        </h2>
        <div style={MUTED}>
          {content.entityKind} · {faceName}
        </div>
      </header>

      {model.faceContent.face === "front" ? (
        <FrontSummary content={model.faceContent.content} />
      ) : (
        <section>
          <p>
            Status_LED: <HealthBadge state={model.faceContent.content.statusLed} />
          </p>
          <Fields fields={model.faceContent.content.displayFields} />
        </section>
      )}

      {content.components.length > 0 && (
        <section aria-label={`Components on the ${faceName}`}>
          <h3 style={SUBHEADING}>Components</h3>
          <ul style={LIST}>
            {content.components.map((component) => (
              <li key={component.key}>
                {componentButton(
                  component.key,
                  <PanelComponentLabel component={component} />,
                  true,
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {ops !== undefined &&
        (model.powerButton ||
          ops.entity.length > 0 ||
          ops.access.identityName !== undefined ||
          ops.access.signIn !== undefined) && (
          <section aria-label={OPERATION_TEXTS.heading}>
            <h3 style={SUBHEADING}>{OPERATION_TEXTS.heading}</h3>
            <RunsAs name={ops.access.identityName} style={MUTED} />
            {model.powerButton &&
              model.faceContent.face === "front" &&
              model.faceContent.content.type === "vm" &&
              control(
                PANEL_CONTROLS.powerButton,
                powerButtonLabel(model.faceContent.content.power.label),
                () => onPowerButton?.(model.entityKey),
              )}
            {ops.entity.map(operationButton)}
            {signIn !== undefined &&
              control(PANEL_CONTROLS.cloudSignIn, signIn.label, () =>
                onCloudSignIn?.(signIn.connectionId),
              )}
          </section>
        )}

      {model.face === "front" &&
        control(
          PANEL_CONTROLS.viewDetails,
          detailsOpen ? "Hide details" : "View details",
          () => setDetailsOpen((open) => !open),
          { "aria-expanded": detailsOpen },
        )}

      {model.details !== undefined && (
        <DetailsView details={model.details}>
          {entityLink !== null && consoleLink !== undefined && (
            <ConsoleLinkControl
              link={entityLink}
              opener={consoleLink.opener}
              button={{
                class: "rw-control",
                style: CONTROL,
                ...focusProps({ ...ref, kind: "control", id: PANEL_CONTROLS.entityConsoleLink }),
              }}
            />
          )}
          <ActiveOperations active={model.entityActive} now={now} style={MUTED} />
          {model.details.components.length > 0 && (
            <section aria-label="Components">
              <h3 style={SUBHEADING}>Components</h3>
              <ul style={LIST}>
                {model.details.components.map((component) => (
                  <li key={component.key}>
                    {componentButton(
                      component.key,
                      <span>
                        {component.name} · {component.componentKind} ·{" "}
                        <HealthBadge state={component.health} />
                      </span>,
                      model.detailsTabComponents.has(component.key),
                    )}
                  </li>
                ))}
              </ul>
              {model.details.rearPanelControl &&
                control(PANEL_CONTROLS.rearPanel, "Go to the Rear_Panel", () =>
                  onGoToRearPanel(model.entityKey),
                )}
            </section>
          )}
        </DetailsView>
      )}

      {model.componentDetails !== undefined && (
        <ComponentDetailsView
          details={model.componentDetails}
          identifier={
            copy === undefined ? undefined : (
              <CopyIdentifierControl
                key={model.componentDetails.key}
                identifier={model.componentDetails.identifier}
                copy={copy}
                button={{
                  class: "rw-control",
                  style: COPY_CONTROL,
                  ...focusProps({ ...ref, kind: "control", id: PANEL_CONTROLS.copyIdentifier }),
                }}
              />
            )
          }
        >
          {componentLink !== null && consoleLink !== undefined && (
            <ConsoleLinkControl
              link={componentLink}
              opener={consoleLink.opener}
              button={{
                class: "rw-control",
                style: CONTROL,
                ...focusProps({ ...ref, kind: "control", id: PANEL_CONTROLS.componentConsoleLink }),
              }}
            />
          )}
          {model.componentDetails.groupEntities.length > 0 && (
            <ul style={LIST} aria-label="Groups">
              {model.componentDetails.groupEntities.map((group) => (
                <li key={group.key}>
                  {control(groupControlId(group.key), `${group.name} (${group.kind})`, () =>
                    store.selectGroupEntity(group.key),
                  )}
                </li>
              ))}
            </ul>
          )}
          {model.selectedComponent !== undefined && (
            <ActiveOperations
              active={model.componentActive.get(model.selectedComponent) ?? []}
              now={now}
              style={MUTED}
            />
          )}
          {(ops?.selectedComponent ?? []).map(operationButton)}
        </ComponentDetailsView>
      )}

      {control(PANEL_CONTROLS.close, "Close panel", () => store.exitInteractive())}
    </section>
  );
}

// ---- Content sections -----------------------------------------------------------------------

function FrontSummary({ content }: { content: FrontPanelContent }): JSX.Element {
  return (
    <section>
      <p>
        Health: <HealthText state={content.health} />
      </p>
      {content.type === "vm" && (
        <p>
          Power_State: <Power power={content.power} />
        </p>
      )}
      {content.type === "host" && (
        <>
          <p>VMs: {content.vmCount}</p>
          {content.maintenanceMode !== undefined && (
            <p>{MAINTENANCE_MODE_TEXT[content.maintenanceMode]}</p>
          )}
        </>
      )}
      {content.type === "extension" && <Fields fields={content.displayFields} />}
    </section>
  );
}

function DetailsView({
  details,
  children,
}: {
  details: EquipmentDetails;
  children?: ComponentChildren;
}): JSX.Element {
  const rows: [string, JSX.Element | string][] = [
    ["Identifier", details.identifier],
    ["Name", details.name],
    ["Kind", details.entityKind],
  ];
  switch (details.type) {
    case "vm":
      rows.push(
        ["Host", details.host.type === "host" ? details.host.name : NO_HOST_REPORTED_TEXT],
        ["Availability_Zone", details.availabilityZone ?? NOT_REPORTED_TEXT],
        ["Location", locationText(details.location)],
        ["Power_State", <Power key="power" power={details.power} />],
        [
          "Health",
          <HealthWithReason key="health" state={details.health} reason={details.reason} />,
        ],
        ["vCPUs", details.vcpuCount === undefined ? NOT_REPORTED_TEXT : String(details.vcpuCount)],
        ["Memory", bytesText(details.memoryBytes)],
        [
          "IP addresses",
          details.ipAddresses.length === 0 ? "None" : details.ipAddresses.join(", "),
        ],
        ["Last Power_State change", timeText(details.lastPowerChange)],
      );
      break;
    case "host":
      rows.push(
        ["Availability_Zone", details.availabilityZone ?? NOT_REPORTED_TEXT],
        ["Location", locationText(details.location)],
        [
          "Health",
          <HealthWithReason key="health" state={details.health} reason={details.reason} />,
        ],
        ["VMs", String(details.vmCount)],
        [
          "VMs by Power_State",
          POWER_STATES.map((s) => `${s} ${details.vmPowerStates[s]}`).join(", "),
        ],
        [
          "VM_Servers by Health_State",
          SEVERITY_ORDER.map((s) => `${s} ${details.vmHealthStates[s]}`).join(", "),
        ],
      );
      if (details.utilization !== undefined) {
        rows.push(
          ["CPU utilization", percentText(details.utilization.cpu)],
          ["Memory utilization", percentText(details.utilization.memory)],
        );
      }
      if (details.maintenanceMode !== undefined) {
        rows.push(["Maintenance_Mode", MAINTENANCE_MODE_TEXT[details.maintenanceMode]]);
      }
      break;
    case "extension":
      rows.push(
        [
          "Availability_Zone",
          details.zone.type === "zone" ? details.zone.name : NO_SINGLE_ZONE_TEXT,
        ],
        ["Location", locationText(details.location)],
        [
          "Health",
          <HealthWithReason key="health" state={details.health} reason={details.reason} />,
        ],
        ...details.fields.map((f): [string, string] => [f.label, fieldValueText(f.value)]),
      );
      break;
  }
  return (
    <section aria-label="Details" style={SECTION}>
      <h3 style={SUBHEADING}>Details</h3>
      <Rows rows={rows} />
      {children}
    </section>
  );
}

function ComponentDetailsView({
  details,
  identifier,
  children,
}: {
  details: ComponentDetails;
  /** The identifier with its Copy identifier control (hall-polish Req 19.1); absent: the text. */
  identifier?: JSX.Element | undefined;
  children?: ComponentChildren;
}): JSX.Element {
  const rows: [string, JSX.Element | string][] = [
    ["Identifier", identifier ?? details.identifier],
    ["Name", details.name],
    ["Component_Kind", details.componentKind],
    ["Belongs to", details.entityName],
    ...details.fields.map((f): [string, string] => [f.label, fieldValueText(f.value)]),
    ["Health", <HealthWithReason key="health" state={details.health} reason={details.reason} />],
  ];
  return (
    <section aria-label={`Details of ${details.name}`} style={SECTION}>
      <h3 style={SUBHEADING}>{details.name}</h3>
      <Rows rows={rows} />
      {children}
    </section>
  );
}

function PanelComponentLabel({ component }: { component: PanelComponent }): JSX.Element {
  return (
    <span>
      {component.name} · <HealthBadge state={component.health} />
      {component.displayFields.map((f) => (
        <span key={f.name}>
          {" "}
          · {f.label}: {fieldValueText(f.value)}
        </span>
      ))}
    </span>
  );
}

function Rows({ rows }: { rows: readonly [string, JSX.Element | string][] }): JSX.Element {
  return (
    <dl style={DL}>
      {rows.map(([label, value]) => (
        <div key={label} style={DL_ROW}>
          <dt style={MUTED}>{label}</dt>
          <dd style={DD}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Fields({ fields }: { fields: readonly PanelField[] }): JSX.Element | null {
  if (fields.length === 0) return null;
  return <Rows rows={fields.map((f) => [f.label, fieldValueText(f.value)])} />;
}

/** The text of the Power_Button control: the button with the displayed Power_State. */
export function powerButtonLabel(powerLabel: string): string {
  return `Power_Button (${powerLabel})`;
}

function Power({ power }: { power: PowerIndicator }): JSX.Element {
  return (
    <span>
      <span aria-hidden="true">{power.symbol}</span> {power.label}
    </span>
  );
}

function HealthText({ state }: { state: HealthState }): JSX.Element {
  const style = overlayTextStyle(HEALTH_TEXT_STYLE[state]);
  return <span style={{ color: style.text }}>{state}</span>;
}

function HealthBadge({ state }: { state: HealthState }): JSX.Element {
  const style = overlayTextStyle(HEALTH_BADGE_STYLE[state]);
  return <span style={{ ...BADGE, color: style.text, background: style.background }}>{state}</span>;
}

function HealthWithReason({
  state,
  reason,
}: {
  state: HealthState;
  reason: RecordedReason | undefined;
}): JSX.Element {
  return (
    <span>
      <HealthText state={state} />
      {reason !== undefined && <span style={MUTED}> ({reason.text})</span>}
    </span>
  );
}

function linkLabel(state: DisplayedState, key: LinkKey): string {
  const link = state.links.get(key);
  return `${link?.kind ?? "Link"}: ${itemName(state, key)}`;
}

// ---- Helpers and styles ---------------------------------------------------------------------

/** The identifier escaped for an attribute selector. */
function cssEscape(value: string): string {
  return value.replace(/["\\]/g, "\\$&");
}

/** A string usable inside an `id` attribute. */
function cssId(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, "_");
}

const panelText = overlayTextStyle("panel-text");
const panelMuted = overlayTextStyle("panel-muted-text");
const controlText = overlayTextStyle("control-text");
const selectedText = overlayTextStyle("selected-row-text");
const linkText = overlayTextStyle("panel-link-text");

const PANEL_CSS = `.rw-interactive button:focus-visible{outline:2px solid ${TEXT_COLOURS.focus};outline-offset:2px}
.rw-interactive p{margin:4px 0}`;

const PANEL_BOX: CSSProperties = {
  position: "absolute",
  top: `${PANEL_MARGIN}px`,
  width: `min(${PANEL_WIDTH}px, calc(100% - ${2 * PANEL_MARGIN}px))`,
  maxHeight: `calc(100% - ${2 * PANEL_MARGIN}px)`,
  overflowY: "auto",
  boxSizing: "border-box",
  background: panelText.background,
  color: panelText.text,
  borderRadius: "6px",
  padding: "12px",
  font: "14px/1.4 system-ui, sans-serif",
};
const PANEL_INNER: CSSProperties = { display: "flex", flexDirection: "column", gap: "8px" };
const LEADER_SVG: CSSProperties = {
  position: "absolute",
  left: "0",
  top: "0",
  pointerEvents: "none",
  overflow: "visible",
};
const HEADER: CSSProperties = { minHeight: "32px" };
const HEADING: CSSProperties = { margin: "0", fontSize: "16px", color: panelText.text };
const SUBHEADING: CSSProperties = { margin: "8px 0 4px", fontSize: "14px", color: panelText.text };
const MUTED: CSSProperties = { color: panelMuted.text };
const SECTION: CSSProperties = { borderTop: `1px solid ${SURFACES.control}`, paddingTop: "4px" };
const LIST: CSSProperties = { listStyle: "none", margin: "0", padding: "0" };
const DL: CSSProperties = { margin: "0" };
const DL_ROW: CSSProperties = { display: "flex", gap: "8px" };
const DD: CSSProperties = { margin: "0" };
const BADGE: CSSProperties = { padding: "0 6px", borderRadius: "3px" };
const ENTRY: CSSProperties = {
  display: "block",
  width: "100%",
  textAlign: "left",
  margin: "2px 0",
  padding: "4px 6px",
  border: "0",
  borderRadius: "3px",
  background: panelText.background,
  color: panelText.text,
  font: "inherit",
  cursor: "pointer",
};
const SELECTED_ENTRY: CSSProperties = {
  ...ENTRY,
  background: selectedText.background,
  color: selectedText.text,
};
const LINK_ENTRY: CSSProperties = { ...ENTRY, paddingLeft: "20px", color: linkText.text };
const CONTROL: CSSProperties = {
  ...ENTRY,
  display: "inline-block",
  width: "auto",
  background: controlText.background,
  color: controlText.text,
  margin: "4px 4px 0 0",
};
/** The Copy identifier control, inline beside the identifier. */
const COPY_CONTROL: CSSProperties = { ...CONTROL, margin: "0", padding: "0 6px" };
/** A not-permitted Operation (vm-operations Req 2.9): muted text on the panel, not clickable. */
const DISABLED_CONTROL: CSSProperties = {
  ...CONTROL,
  background: panelMuted.background,
  color: panelMuted.text,
  border: `1px dashed ${panelMuted.text}`,
  cursor: "not-allowed",
};
