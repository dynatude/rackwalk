// The Notification_Center (hall-view tasks.md, task 14.5; Requirement 3, criteria 12 and 13): the
// Critical notifications that the store adds from each State_Sync update (`criticalNotifications`,
// task 8.2), newest first. A notification names the Equipment_Kind, the entity, the Data_Hall, the
// Rack, and the recorded reason, or, for an update with more than 10 Equipment items turned
// Critical, the count and the affected Data_Halls (`notificationText`).
//
// Operations (vm-operations tasks.md, task 9.12; Requirement 5, criteria 5, 7, 10, 11, and 26;
// Requirement 6, criterion 8): with the operations controller, the Notification_Center also shows
// the notices of requests that the Rackwalk_Backend did not accept, the success, failure, and
// timeout notification of each Operation of the Session (`operationNotificationText`) with the
// provider's request identifier, and the list of every Operation of the Session
// (`operationListRows`).
//
// The notifications sit in a polite `role="log"` region, so screen readers announce each new
// notification without moving focus. Each entry has a Dismiss button.
//
// Overlay hierarchy (hall-polish tasks.md, task 21.1; Requirement 11, criteria 1 and 2): with
// `newestOnly`, the shell pins the newest notification in view and folds the older ones behind one
// control of this panel, whose open list scrolls on its own. With `showOperationList` false, the
// shell folds the Operation list into a control of its own (`OperationListPanel`).
//
// Toasts and the unread count (hall-polish tasks.md, task 21.5; Requirement 11, criteria 11 to
// 13): `NotificationToasts` shows each Critical notification that a State_Sync update adds as a
// toast at the top of the Hall_View for `TOAST_MS`, at most `TOAST_LIMIT` at a time, newest first,
// with a Go_To_Control on the toast of a per-item notification whose Equipment item the open
// Data_Hall holds (a grouped notification has none). Nothing moves keyboard focus, and the toasts
// are no live region, because the log of the Notification_Center already announces each
// notification. The slide and fade are CSS animations of overlay DOM, so they force no
// Hall_Renderer frame (decisions item 48); under reduced motion, from the Rackwalk_Settings or the
// operating system, the toasts appear and go without them. The clock is injected. With
// `newestOnly`, the control that shows the older notifications also shows how many notifications
// arrived since the User last opened them.
//
// The notification body (hall-polish tasks.md, task 32.4; Requirement 11, criteria 8 to 10): each
// per-item Critical notification, in the list and as a toast, shows the body of `notificationBody`:
// the Health_State badge, the kind and the name on one line (cut with an ellipsis), the
// Short_Row_Name with the Zone_Label of its Row beside it (hall-polish Requirement 41, criterion 6),
// the Short_Rack_Name, and Rack_Slot, the plain reason, and the time since it arrived.
// A Details control of each per-item entry shows the Health_Rule identifier and the input
// Health_Signal values (criterion 9). The store records no arrival time, so the
// Notification_Center takes the time at which it first holds a notification, and re-renders each
// minute while it shows a per-item notification so that the time since arrival stays current.
import type {
  ComponentKey,
  EntityKey,
  ExtensionDeclarationPublic,
  ItemKey,
} from "@rackwalk/contract";
import type { ComponentChildren, CSSProperties, JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { AppStore } from "../app/store.js";
import type { CriticalEquipmentNotification, Notification } from "../health/notifications.js";
import { itemName, recordedRule } from "../health/reasons.js";
import {
  OPERATION_LIST_HEADING,
  operationListRows,
  requestIdText,
} from "../operations/notification-center-model.js";
import type { OperationsController } from "../operations/operations-controller.js";
import {
  type OperationNotification,
  operationNotificationText,
} from "../operations/operations-store.js";
import { equipmentLocation } from "../panels/panel-content.js";
import { zoneLabel } from "../render-model/zone-label.js";
import type { GoToTarget } from "../selection/association-panel.js";
import type { DisplayedState } from "../state/displayed-state.js";
import { BROWSER_CHANGE_MARK_CLOCK, type ChangeMarkClock } from "./change-marks.js";
import {
  detailsInputText,
  detailsRuleText,
  type NotificationBody,
  type NotificationDetails,
  type NotificationTextInput,
  notificationBody,
  notificationDetails,
  notificationPlaceText,
  notificationText,
} from "./overlay-text.js";
import type { OverlayTextStyleName } from "./palette.js";
import {
  BUTTON_STYLE,
  HEADING_STYLE,
  LIST_STYLE,
  MUTED_STYLE,
  NOTICE_STYLE,
  OVERLAY_CLASS,
  OVERLAY_REGION_ATTRIBUTE,
  PANEL_STYLE,
  textStyle,
} from "./styles.js";

export interface NotificationCenterProps {
  store: AppStore;
  /** The Operation notifications and list; absent shows the hall notifications only. */
  operations?: OperationsController;
  /** Show the newest notification only, and the older ones behind one control (default false). */
  newestOnly?: boolean;
  /** Show the Operation list in this panel (default true). */
  showOperationList?: boolean;
  /** The clock of the arrival times; the browser's when absent. */
  clock?: ChangeMarkClock;
}

/**
 * What the body and details of a per-item notification are written from (Req 11.8 to 11.10): the
 * public declarations, and, where the notification's Data_Hall is the open one, the Health_Rule of
 * the determining item's own reason, the Row, Rack, and Rack_Slots of the Equipment item, and the
 * names of the items of the reason's inputs.
 */
export function notificationTextInput(
  state: DisplayedState | null,
  declarations: readonly ExtensionDeclarationPublic[],
  notification: CriticalEquipmentNotification,
  arrivedAt: number,
  now: number,
): NotificationTextInput {
  const input: NotificationTextInput = { declarations, arrivedAt, now };
  const open = state !== null && state.dataHallId === notification.dataHall.id ? state : null;
  const rule = recordedRule(open, notification.reason);
  if (rule !== undefined) input.rule = rule;
  if (open !== null) {
    input.nameOf = (key: ItemKey) => itemName(open, key);
    const target = toastGoToTarget(open, notification);
    const location = target === null ? undefined : equipmentLocation(open, target.equipment);
    if (location !== undefined) {
      input.location = location;
      const row = open.layout.rows.find((r) => r.id === location.row);
      if (row !== undefined) {
        input.zoneLabel = zoneLabel(open.layout.regionName, row.availabilityZone);
      }
    }
  }
  return input;
}

/** One line of the body: the kind and name stay on one line, and the rest wraps. */
const NAME_LINE_STYLE: CSSProperties = {
  margin: 0,
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
};
const BODY_LINE_STYLE: CSSProperties = { margin: 0 };

/** The body of a per-item Critical notification (Req 11.8), shared by the list and the toasts. */
function NotificationBodyView({
  body,
  children,
}: {
  body: NotificationBody;
  children?: ComponentChildren;
}): JSX.Element {
  return (
    <>
      <p style={NAME_LINE_STYLE} title={body.name === body.fullName ? undefined : body.fullName}>
        <span style={tagStyle("health-badge-critical-text")}>{body.badge}</span>
        {body.kind} <strong>{body.name}</strong>
      </p>
      <p style={BODY_LINE_STYLE}>{notificationPlaceText(body)}</p>
      <p style={BODY_LINE_STYLE}>{body.reason}</p>
      <p style={BODY_LINE_STYLE}>
        <span style={textStyle("notification-muted-text")}>{body.age}</span>
        {children}
      </p>
    </>
  );
}

/** The details of a per-item notification (Req 11.9): the Health_Rule and the input values. */
function NotificationDetailsView({
  id,
  details,
}: {
  id: string;
  details: NotificationDetails;
}): JSX.Element {
  return (
    <div id={id} style={textStyle("notification-muted-text")}>
      <p style={BODY_LINE_STYLE}>{detailsRuleText(details)}</p>
      {details.inputs.length === 0 ? (
        <p style={BODY_LINE_STYLE}>No input Health_Signal values recorded.</p>
      ) : (
        <dl style={{ margin: 0 }}>
          <dt>Input Health_Signal values</dt>
          {details.inputs.map((input) => (
            <dd key={`${input.itemKey}|${input.signal}`} style={{ margin: "0 0 0 12px" }}>
              {detailsInputText(input)}
            </dd>
          ))}
        </dl>
      )}
    </div>
  );
}

const HEADING_ID = "rw-notification-center-heading";
const LIST_HEADING_ID = "rw-operation-list-heading";
/** The id of the list of older notifications that `newestOnly` folds. */
export const OLDER_NOTIFICATIONS_ID = "rw-older-notifications";

/**
 * The text of the control that shows or folds the older notifications, with the count of the
 * notifications that arrived since the User last opened them (Req 11.13).
 */
export function olderNotificationsText(count: number, open: boolean, unread = 0): string {
  if (open) return "Show only the newest notification";
  const older = `Show ${count} older ${count === 1 ? "notification" : "notifications"}`;
  return unread > 0 ? `${older} (${unread} new)` : older;
}

/** The older notifications scroll on their own, so the pinned controls stay in view (Req 11.6). */
const OLDER_LIST_STYLE: CSSProperties = { ...LIST_STYLE, maxHeight: "40vh", overflowY: "auto" };

const ENTRY_STYLE: CSSProperties = NOTICE_STYLE;

/**
 * The Dismiss control follows the text on its last line, so the text takes the entry's whole
 * width and the pinned newest notification stays short (hall-polish task 22.11; Req 11.5).
 */
const DISMISS_STYLE: CSSProperties = {
  ...BUTTON_STYLE,
  padding: "0 6px",
  margin: "0 0 0 6px",
  verticalAlign: "baseline",
};

function tagStyle(name: OverlayTextStyleName): CSSProperties {
  return {
    ...textStyle(name),
    borderRadius: "3px",
    padding: "0 4px",
    marginRight: "6px",
    fontWeight: 600,
  };
}

const OPERATION_TAGS: Readonly<
  Record<OperationNotification["kind"], { text: string; style: OverlayTextStyleName }>
> = {
  "operation-succeeded": { text: "Succeeded", style: "health-badge-healthy-text" },
  "operation-failed": { text: "Failed", style: "health-badge-critical-text" },
  "operation-timed-out": { text: "Timed out", style: "health-badge-degraded-text" },
};

interface Entry {
  key: string;
  tag: { text: string; style: OverlayTextStyleName };
  text: string;
  detail: string | null;
  /** The body and details of a per-item Critical notification. */
  notification?: { body: NotificationBody; details: NotificationDetails };
  dismiss(): void;
}

function entryDomId(key: string): string {
  return `rw-notification-details-${key.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

function EntryItem({ entry }: { entry: Entry }): JSX.Element {
  const [detailsOpen, setDetailsOpen] = useState(false);
  if (entry.notification !== undefined) {
    const { body, details } = entry.notification;
    const detailsId = entryDomId(entry.key);
    return (
      <li style={ENTRY_STYLE}>
        <NotificationBodyView body={body}>
          <button
            type="button"
            style={DISMISS_STYLE}
            aria-expanded={detailsOpen}
            aria-controls={detailsOpen ? detailsId : undefined}
            aria-label={`Details: ${entry.text}`}
            onClick={() => setDetailsOpen(!detailsOpen)}
          >
            {detailsOpen ? "Hide details" : "Details"}
          </button>
          <button
            type="button"
            style={DISMISS_STYLE}
            aria-label={`Dismiss: ${entry.text}`}
            onClick={entry.dismiss}
          >
            Dismiss
          </button>
        </NotificationBodyView>
        {detailsOpen ? <NotificationDetailsView id={detailsId} details={details} /> : null}
      </li>
    );
  }
  return (
    <li style={ENTRY_STYLE}>
      <p style={{ margin: 0 }}>
        <span style={tagStyle(entry.tag.style)}>{entry.tag.text}</span>
        {entry.text}
        {entry.detail === null ? null : (
          <>
            {" "}
            <span style={textStyle("notification-muted-text")}>{entry.detail}</span>
          </>
        )}
        <button
          type="button"
          style={DISMISS_STYLE}
          aria-label={`Dismiss: ${entry.text}`}
          onClick={entry.dismiss}
        >
          Dismiss
        </button>
      </p>
    </li>
  );
}

/** The Operation list of Req 5.11, newest first. */
export function OperationListPanel({
  operations,
}: {
  operations: OperationsController;
}): JSX.Element {
  const rows = operationListRows(operations.operationsStore.state.value.operations);
  return (
    <section aria-labelledby={LIST_HEADING_ID}>
      <h3 id={LIST_HEADING_ID} style={HEADING_STYLE}>
        {OPERATION_LIST_HEADING}
      </h3>
      {rows.length === 0 ? (
        <p style={MUTED_STYLE}>No Operations submitted in this Session.</p>
      ) : (
        <ul style={LIST_STYLE}>
          {rows.map((row) => (
            <li key={row.id} style={NOTICE_STYLE} class="rw-operation-entry">
              <strong>{row.operation}</strong> on {row.target}: {row.status}
              <br />
              <span style={textStyle("notification-muted-text")}>
                Submitted {row.submitted} · Completed {row.completed}
                {row.note === null ? "" : ` · ${row.note}`}
                {row.requestId === null ? "" : ` · ${row.requestId}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The Notification_Center; see the file header. */
export function NotificationCenter({
  store,
  operations,
  newestOnly = false,
  showOperationList = true,
  clock = BROWSER_CHANGE_MARK_CLOCK,
}: NotificationCenterProps): JSX.Element {
  const [olderOpen, setOlderOpen] = useState(false);
  const [, setTick] = useState(0);
  const notifications = store.notifications.value;
  const declarations = store.declarations.value;
  const state = store.displayed.value;
  void store.hallVersion.value;

  // The time at which this panel first held each notification (Req 11.8).
  const arrivals = useRef<Map<string, number>>(new Map());
  const now = clock.now();
  const present = new Set(notifications.map((notification) => notification.id));
  for (const id of arrivals.current.keys()) if (!present.has(id)) arrivals.current.delete(id);
  for (const id of present) if (!arrivals.current.has(id)) arrivals.current.set(id, now);

  // Re-render when the time since arrival of a shown per-item notification next changes minute.
  let wakeAt: number | undefined;
  for (const notification of notifications) {
    if (notification.kind !== "critical-equipment") continue;
    const arrivedAt = arrivals.current.get(notification.id) ?? now;
    const at = arrivedAt + (Math.floor((now - arrivedAt) / 60_000) + 1) * 60_000;
    if (wakeAt === undefined || at < wakeAt) wakeAt = at;
  }
  useEffect(() => {
    if (wakeAt === undefined) return;
    const handle = clock.setTimeout(() => setTick((tick) => tick + 1), Math.max(0, wakeAt - now));
    return () => clock.clearTimeout(handle);
  }, [wakeAt, now, clock]);

  const entries: Entry[] = [];
  if (operations !== undefined) {
    for (const notice of [...operations.notices.value].reverse()) {
      entries.push({
        key: notice.id,
        tag: { text: "Not started", style: "health-badge-critical-text" },
        text: notice.text,
        detail: null,
        dismiss: () => operations.dismissNotice(notice.id),
      });
    }
    const opNotifications = operations.operationsStore.state.value.notifications;
    for (const notification of [...opNotifications].reverse()) {
      entries.push({
        key: notification.id,
        tag: OPERATION_TAGS[notification.kind],
        text: operationNotificationText(notification),
        detail: requestIdText(notification.requestId),
        dismiss: () => operations.operationsStore.dismissNotification(notification.id),
      });
    }
  }
  for (const notification of [...notifications].reverse()) {
    const arrivedAt = arrivals.current.get(notification.id) ?? now;
    const entry: Entry = {
      key: notification.id,
      tag: { text: "Critical", style: "health-badge-critical-text" },
      text: "",
      detail: null,
      dismiss: () => store.dismissNotification(notification.id),
    };
    if (notification.kind === "critical-equipment") {
      const input = notificationTextInput(state, declarations, notification, arrivedAt, now);
      entry.text = notificationText(notification, input);
      entry.notification = {
        body: notificationBody(notification, input),
        details: notificationDetails(notification, input),
      };
    } else {
      entry.text = notificationText(notification, { declarations, arrivedAt, now });
    }
    entries.push(entry);
  }

  // The notifications that the User has seen in the open list (Req 11.13): every entry shown while
  // the older notifications are open counts as seen, and the rest arrived since the last opening.
  const seen = useRef<ReadonlySet<string>>(new Set());
  if (olderOpen) seen.current = new Set(entries.map((entry) => entry.key));
  const unread = entries.filter((entry) => !seen.current.has(entry.key)).length;

  return (
    <section class={OVERLAY_CLASS} style={PANEL_STYLE} aria-labelledby={HEADING_ID}>
      <h2 id={HEADING_ID} style={HEADING_STYLE}>
        Notifications
      </h2>
      <div role="log" aria-live="polite" aria-relevant="additions">
        {entries.length === 0 ? (
          <p style={MUTED_STYLE}>No notifications.</p>
        ) : newestOnly ? (
          <>
            <ul style={LIST_STYLE}>
              {entries.slice(0, 1).map((entry) => (
                <EntryItem key={entry.key} entry={entry} />
              ))}
            </ul>
            {entries.length > 1 && olderOpen ? (
              <ul id={OLDER_NOTIFICATIONS_ID} style={OLDER_LIST_STYLE}>
                {entries.slice(1).map((entry) => (
                  <EntryItem key={entry.key} entry={entry} />
                ))}
              </ul>
            ) : null}
          </>
        ) : (
          <ul style={LIST_STYLE}>
            {entries.map((entry) => (
              <EntryItem key={entry.key} entry={entry} />
            ))}
          </ul>
        )}
      </div>
      {newestOnly && entries.length > 1 ? (
        <button
          type="button"
          style={BUTTON_STYLE}
          aria-expanded={olderOpen}
          aria-controls={olderOpen ? OLDER_NOTIFICATIONS_ID : undefined}
          onClick={() => setOlderOpen(!olderOpen)}
        >
          {olderNotificationsText(entries.length - 1, olderOpen, unread)}
        </button>
      ) : null}
      {operations === undefined || !showOperationList ? null : (
        <OperationListPanel operations={operations} />
      )}
    </section>
  );
}

// ---- Toasts (hall-polish task 21.5; Requirement 11, criteria 11 and 12) ------------------------

/** How long each toast shows (Req 11.11). */
export const TOAST_MS = 8_000;
/** The most toasts at a time (Req 11.11). */
export const TOAST_LIMIT = 3;
/** The length of the slide and fade at each end of a toast, outside reduced motion. */
export const TOAST_MOTION_MS = 250;
/** The id of the toast region and the classes of the toasts' motion. */
export const TOASTS_ID = "rw-notification-toasts";
export const TOAST_CLASS = "rw-toast";
export const TOAST_ENTER_CLASS = "rw-toast-enter";
export const TOAST_LEAVE_CLASS = "rw-toast-leave";

/** The slide and fade; none under `prefers-reduced-motion` either way. */
const TOAST_CSS = `
@keyframes rw-toast-in {
  from { opacity: 0; transform: translateY(-12px); }
  to { opacity: 1; transform: none; }
}
@keyframes rw-toast-out {
  from { opacity: 1; transform: none; }
  to { opacity: 0; transform: translateY(-12px); }
}
.${TOAST_ENTER_CLASS} { animation: rw-toast-in ${TOAST_MOTION_MS}ms ease-out; }
.${TOAST_LEAVE_CLASS} { animation: rw-toast-out ${TOAST_MOTION_MS}ms ease-in forwards; }
@media (prefers-reduced-motion: reduce) {
  .${TOAST_ENTER_CLASS}, .${TOAST_LEAVE_CLASS} { animation: none; }
}
`;

/** At the top of the open hall, over the administration panel's cell of the grid. */
const TOAST_REGION_STYLE: CSSProperties = {
  gridColumn: "2",
  gridRow: "2",
  alignSelf: "start",
  justifySelf: "center",
  display: "flex",
  flexDirection: "column",
  gap: "6px",
  width: "min(440px, 100%)",
  zIndex: 1,
};

const TOAST_STYLE: CSSProperties = {
  ...ENTRY_STYLE,
  margin: 0,
  boxShadow: "0 2px 8px rgba(0, 0, 0, 0.5)",
};

/**
 * The Go_To_Control target of a per-item notification: its Equipment item in the open Data_Hall,
 * facing the Rear_Panel where a Component whose Panel_Face is rear determined the Critical state.
 * Null where the notification's Data_Hall is not open or the open one does not hold the item.
 */
export function toastGoToTarget(
  state: DisplayedState | null,
  notification: CriticalEquipmentNotification,
): GoToTarget | null {
  if (state === null || state.dataHallId !== notification.dataHall.id) return null;
  const determinedBy = notification.reason.determinedBy as string | undefined;
  if (determinedBy !== undefined) {
    const entityKey = determinedBy as EntityKey;
    if (state.placements.has(entityKey)) return { equipment: entityKey, face: "front" };
    const component = state.components.get(determinedBy as ComponentKey);
    if (component !== undefined && state.placements.has(component.entityKey)) {
      return {
        equipment: component.entityKey,
        face: component.panelFace === "rear" ? "rear" : "front",
      };
    }
  }
  // No determining item that the state places: the entity of that name in the notification's Rack.
  for (const [key, placement] of state.placements) {
    if (placement.rack !== notification.rack) continue;
    if (state.entities.get(key)?.name === notification.entityName) {
      return { equipment: key, face: "front" };
    }
  }
  return null;
}

interface ToastRecord {
  id: string;
  shownAt: number;
}

interface ToastTracking {
  /** The notification list of the last render, or null before the first. */
  list: readonly Notification[] | null;
  /** The ids of that list. */
  known: ReadonlySet<string>;
  /** The toasts, newest first. */
  toasts: ToastRecord[];
}

export interface NotificationToastsProps {
  store: AppStore;
  /** A toast's Go_To_Control (the Association_Panel's action). */
  onGoTo(target: GoToTarget): void;
  /** Whether the Rackwalk_Settings or the operating system ask for reduced motion (Req 11.12). */
  reducedMotion(): boolean;
  /** The clock of the toasts' durations; the browser's when absent. */
  clock?: ChangeMarkClock;
}

/** The toasts of new Critical notifications; see the file header. */
export function NotificationToasts({
  store,
  onGoTo,
  reducedMotion,
  clock = BROWSER_CHANGE_MARK_CLOCK,
}: NotificationToastsProps): JSX.Element {
  const notifications = store.notifications.value;
  const state = store.displayed.value;
  void store.hallVersion.value;
  const tracking = useRef<ToastTracking>({ list: null, known: new Set(), toasts: [] });
  const [, setTick] = useState(0);
  const now = clock.now();
  const track = tracking.current;
  if (track.list !== notifications) {
    const present = new Set(notifications.map((notification) => notification.id));
    // The notifications held at the first render were not added while the toasts showed.
    const added =
      track.list === null
        ? []
        : notifications.filter((notification) => !track.known.has(notification.id));
    const fresh = added.reverse().map((notification) => ({ id: notification.id, shownAt: now }));
    track.toasts = [...fresh, ...track.toasts.filter((toast) => present.has(toast.id))].slice(
      0,
      TOAST_LIMIT,
    );
    track.known = present;
    track.list = notifications;
  }
  track.toasts = track.toasts.filter((toast) => now < toast.shownAt + TOAST_MS);
  const motion = !reducedMotion();

  // Re-render when the next toast starts leaving or goes.
  let wakeAt: number | undefined;
  for (const toast of track.toasts) {
    const leaveAt = toast.shownAt + TOAST_MS - TOAST_MOTION_MS;
    const at = motion && now < leaveAt ? leaveAt : toast.shownAt + TOAST_MS;
    if (wakeAt === undefined || at < wakeAt) wakeAt = at;
  }
  useEffect(() => {
    if (wakeAt === undefined) return;
    const handle = clock.setTimeout(() => setTick((tick) => tick + 1), Math.max(0, wakeAt - now));
    return () => clock.clearTimeout(handle);
  }, [wakeAt, now, clock]);

  const byId = new Map(notifications.map((notification) => [notification.id, notification]));
  const declarations = store.declarations.value;

  return (
    <div id={TOASTS_ID} style={TOAST_REGION_STYLE} {...{ [OVERLAY_REGION_ATTRIBUTE]: "toasts" }}>
      <style>{TOAST_CSS}</style>
      {track.toasts.map((toast) => {
        const notification = byId.get(toast.id);
        if (notification === undefined) return null;
        // The toast shows from the notification's arrival, so its time since arrival starts there.
        const body =
          notification.kind === "critical-equipment"
            ? notificationBody(
                notification,
                notificationTextInput(state, declarations, notification, toast.shownAt, now),
              )
            : null;
        const target =
          notification.kind === "critical-equipment" ? toastGoToTarget(state, notification) : null;
        const leaving = now >= toast.shownAt + TOAST_MS - TOAST_MOTION_MS;
        const motionClass = motion ? (leaving ? TOAST_LEAVE_CLASS : TOAST_ENTER_CLASS) : null;
        return (
          <div
            key={toast.id}
            class={`${OVERLAY_CLASS} ${TOAST_CLASS}${motionClass === null ? "" : ` ${motionClass}`}`}
            style={TOAST_STYLE}
          >
            {body === null ? (
              <p style={{ margin: 0 }}>
                <span style={tagStyle("health-badge-critical-text")}>Critical</span>
                {notificationText(notification, {
                  declarations,
                  arrivedAt: toast.shownAt,
                  now,
                })}
              </p>
            ) : (
              <NotificationBodyView body={body} />
            )}
            {target === null || notification.kind !== "critical-equipment" ? null : (
              <button
                type="button"
                style={BUTTON_STYLE}
                aria-label={`Go to ${notification.entityName}`}
                onClick={() => onGoTo(target)}
              >
                Go to
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
