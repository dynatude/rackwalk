// The tooltip of an Equipment item, a Component, or a Link that the User points at or focuses
// (hall-view tasks.md, task 14.3; Requirement 3, criteria 11, 20, and 21; Requirement 9,
// criterion 6).
//
// `Tooltip` renders the content of `panels/tooltip-content.ts` at a viewport point; `HallTooltip`
// reads that content from the store for the item that the shell reports under the pointer or
// keyboard focus, so it follows each State_Sync update while it is shown. The tooltip is dark text
// on the opaque light tooltip surface of the palette, and Health_States appear as palette badges,
// so every text style is one that Property 23 checks (9.6). It takes no pointer events and no
// focus; `id` lets a focused element name it through `aria-describedby`.
import type { ReadonlySignal } from "@preact/signals";
import type { HealthState, ItemKey } from "@rackwalk/contract";
import type { ComponentChildren, CSSProperties, JSX } from "preact";
import type { AppStore } from "../app/store.js";
import type { RecordedReason } from "../health/reasons.js";
import { fieldValueText } from "../panels/format.js";
import { NO_HOST_REPORTED_TEXT, type PanelField } from "../panels/panel-content.js";
import {
  type Pixel,
  TOOLTIP_MAX_WIDTH,
  tooltipAnchor,
  type ViewportSize,
} from "../panels/placement.js";
import { type TooltipContent, tooltipContent } from "../panels/tooltip-content.js";
import { HEALTH_BADGE_STYLE, overlayTextStyle } from "./palette.js";

export interface TooltipProps {
  content: TooltipContent | undefined;
  /** The pointer, or the projected position of the focused item. */
  at: Pixel;
  viewport: ViewportSize;
  id?: string;
}

/** The tooltip; nothing without content. */
export function Tooltip({ content, at, viewport, id }: TooltipProps): JSX.Element | null {
  if (content === undefined) return null;
  const anchor = tooltipAnchor(at, viewport);
  const px = (value: number | undefined) => (value === undefined ? undefined : `${value}px`);
  const position: CSSProperties = Object.fromEntries(
    (["left", "right", "top", "bottom"] as const)
      .map((edge) => [edge, px(anchor[edge])] as const)
      .filter(([, value]) => value !== undefined),
  );
  return (
    <div role="tooltip" id={id} style={{ ...BOX, ...position }}>
      <TooltipBody content={content} />
    </div>
  );
}

/** What the shell reports for the tooltip: the item and where to show it. */
export interface TooltipTarget {
  key: ItemKey;
  at: Pixel;
}

export interface HallTooltipProps {
  store: AppStore;
  target: ReadonlySignal<TooltipTarget | null>;
  viewport: ReadonlySignal<ViewportSize>;
  id?: string;
}

/** The tooltip of the pointed-at or focused item, read live from the store. */
export function HallTooltip({ store, target, viewport, id }: HallTooltipProps): JSX.Element | null {
  void store.hallVersion.value;
  const state = store.displayed.value;
  const current = target.value;
  if (state === null || current === null) return null;
  const content = tooltipContent(state, current.key, store.declarations.value);
  return (
    <Tooltip
      content={content}
      at={current.at}
      viewport={viewport.value}
      {...(id === undefined ? {} : { id })}
    />
  );
}

function TooltipBody({ content }: { content: TooltipContent }): JSX.Element {
  switch (content.type) {
    case "equipment":
      return (
        <>
          <Title kind={content.entityKind} name={content.name} />
          <Health state={content.health} reason={content.reason} />
          {content.vm !== undefined && (
            <>
              <Line>
                Power_State: <span aria-hidden="true">{content.vm.power.symbol}</span>{" "}
                {content.vm.power.label}
              </Line>
              <Line>
                {content.vm.host.type === "host"
                  ? `Host: ${content.vm.host.name}`
                  : NO_HOST_REPORTED_TEXT}
              </Line>
            </>
          )}
          <Fields fields={content.displayFields} />
        </>
      );
    case "component":
      return (
        <>
          <Title kind={content.componentKind} name={content.name} />
          <Line>Belongs to {content.entityName}</Line>
          <Health state={content.health} reason={content.reason} />
          <Fields fields={content.displayFields} />
        </>
      );
    case "link":
      return (
        <>
          <Title kind={content.linkKind} name="" />
          {content.endpoints.map((end) => (
            <Line key={end.componentKey}>
              {end.componentName} ({end.entityName})
            </Line>
          ))}
          <Health state={content.health} reason={content.reason} />
          <Fields fields={content.displayFields} />
        </>
      );
  }
}

function Title({ kind, name }: { kind: string; name: string }): JSX.Element {
  return <div style={TITLE}>{name === "" ? kind : `${kind}: ${name}`}</div>;
}

function Line({ children }: { children: ComponentChildren }): JSX.Element {
  return <div>{children}</div>;
}

function Health({
  state,
  reason,
}: {
  state: HealthState;
  reason: RecordedReason | undefined;
}): JSX.Element {
  const badge = overlayTextStyle(HEALTH_BADGE_STYLE[state]);
  return (
    <div>
      Health:{" "}
      <span style={{ ...BADGE, color: badge.text, background: badge.background }}>{state}</span>
      {reason !== undefined && <div>{reason.text}</div>}
    </div>
  );
}

function Fields({ fields }: { fields: readonly PanelField[] }): JSX.Element | null {
  if (fields.length === 0) return null;
  return (
    <>
      {fields.map((f) => (
        <div key={f.name}>
          {f.label}: {fieldValueText(f.value)}
        </div>
      ))}
    </>
  );
}

const tooltipText = overlayTextStyle("tooltip-text");

const BOX: CSSProperties = {
  position: "absolute",
  maxWidth: `${TOOLTIP_MAX_WIDTH}px`,
  boxSizing: "border-box",
  padding: "6px 8px",
  borderRadius: "4px",
  background: tooltipText.background,
  color: tooltipText.text,
  font: "13px/1.4 system-ui, sans-serif",
  pointerEvents: "none",
  zIndex: 10,
};
const TITLE: CSSProperties = { fontWeight: 600 };
const BADGE: CSSProperties = { padding: "0 6px", borderRadius: "3px" };
