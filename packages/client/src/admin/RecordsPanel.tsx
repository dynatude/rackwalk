// The RecordsPanel Overlay_Panel (administration tasks.md, task 14.4; design choice 15; Req 1.11,
// 1.13, 1.14, 1.15, 1.18, 3.15, 3.16, 3.25, 5.13): the records that the Rackwalk_Backend holds for
// Administrators, from `GET /api/admin/records`, grouped by Cloud_Connection. Each record shows
// its source, its kind, its problem text, and the further fields of its problem, such as the keys
// concerned, as `records-model.ts` builds them generically from the JSON.
//
// The panel loads the records when it mounts and again on its reload control. A failed request
// shows the `AdminApiFailure` message of `admin-api.ts` with its details.
//
// Focus: the panel is an Overlay_Panel of hall-view design choice 10. Its only control is a native
// button in the Overlay_Panels' tab order, and it stays in place while the records load, so
// keyboard focus stays on it. Results are spoken through the injected `announce`, which the shell
// connects to the Screen_Reader_Live_Region (task 14.5); the panel's own texts carry no live-region
// role, so nothing is spoken twice.
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import {
  BUTTON_STYLE,
  ERROR_STYLE,
  FIELD_LABEL_STYLE,
  FIELD_LIST_STYLE,
  FIELD_VALUE_STYLE,
  HEADING_STYLE,
  LIST_STYLE,
  MUTED_STYLE,
  OVERLAY_CLASS,
  PANEL_STYLE,
  SUBHEADING_STYLE,
  textStyle,
} from "../overlays/styles.js";
import type { AdminApi, AdminApiFailure } from "./admin-api.js";
import {
  groupHeading,
  loadedAnnouncement,
  RECORDS_PANEL_TEXTS,
  type RecordGroup,
  type RecordRow,
  recordGroups,
} from "./records-model.js";

export interface RecordsPanelProps {
  api: Pick<AdminApi, "records">;
  /** Speaks a result in the Screen_Reader_Live_Region. */
  announce?: (text: string) => void;
}

type LoadState =
  | { status: "loading"; groups?: RecordGroup[] }
  | { status: "loaded"; groups: RecordGroup[] }
  | { status: "failed"; failure: AdminApiFailure; groups?: RecordGroup[] };

const HEADING_ID = "rw-admin-records-heading";

function groupHeadingId(index: number): string {
  return `rw-admin-records-connection-${index}`;
}

function RecordItem({ record }: { record: RecordRow }): JSX.Element {
  return (
    <li style={{ margin: "6px 0" }}>
      <p style={{ ...textStyle("panel-text"), margin: 0, fontWeight: 600 }}>{record.kind}</p>
      {record.problem === "" ? null : (
        <p style={{ ...textStyle("panel-text"), margin: "2px 0" }}>{record.problem}</p>
      )}
      <dl style={FIELD_LIST_STYLE}>
        <dt style={FIELD_LABEL_STYLE}>{RECORDS_PANEL_TEXTS.sourceLabel}</dt>
        <dd style={FIELD_VALUE_STYLE}>{record.source}</dd>
        {record.fields.map((field) => [
          <dt key={`${field.label}-label`} style={FIELD_LABEL_STYLE}>
            {field.label}
          </dt>,
          <dd key={`${field.label}-value`} style={FIELD_VALUE_STYLE}>
            {field.value}
          </dd>,
        ])}
      </dl>
    </li>
  );
}

/** The RecordsPanel; see the file header. */
export function RecordsPanel({ api, announce }: RecordsPanelProps): JSX.Element {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  // Each load gets a number, so only the latest answer, and none after unmount, takes effect.
  const latest = useRef(0);

  const load = (): void => {
    const request = ++latest.current;
    setState((previous) =>
      previous.groups === undefined
        ? { status: "loading" }
        : { status: "loading", groups: previous.groups },
    );
    void api.records().then((result) => {
      if (request !== latest.current) return;
      if (result.ok) {
        const groups = recordGroups(result.value);
        setState({ status: "loaded", groups });
        announce?.(loadedAnnouncement(groups));
      } else {
        setState((previous) =>
          previous.groups === undefined
            ? { status: "failed", failure: result.failure }
            : { status: "failed", failure: result.failure, groups: previous.groups },
        );
        announce?.(`${RECORDS_PANEL_TEXTS.failedPrefix} ${result.failure.message}`);
      }
    });
  };

  // Loads once on mount; the reload control loads again.
  useEffect(() => {
    load();
    return () => {
      latest.current += 1;
    };
  }, []);

  const groups = state.groups;
  return (
    <section class={OVERLAY_CLASS} style={PANEL_STYLE} aria-labelledby={HEADING_ID}>
      <h2 id={HEADING_ID} style={HEADING_STYLE}>
        {RECORDS_PANEL_TEXTS.heading}
      </h2>
      <button
        type="button"
        style={BUTTON_STYLE}
        aria-disabled={state.status === "loading"}
        onClick={() => {
          if (state.status !== "loading") load();
        }}
      >
        {RECORDS_PANEL_TEXTS.reload}
      </button>
      {state.status === "loading" ? <p style={MUTED_STYLE}>{RECORDS_PANEL_TEXTS.loading}</p> : null}
      {state.status === "failed" ? (
        <div>
          <p
            style={ERROR_STYLE}
          >{`${RECORDS_PANEL_TEXTS.failedPrefix} ${state.failure.message}`}</p>
          {state.failure.details.map((line) => (
            <p key={line} style={ERROR_STYLE}>
              {line}
            </p>
          ))}
        </div>
      ) : null}
      {groups === undefined ? null : groups.length === 0 ? (
        <p style={MUTED_STYLE}>{RECORDS_PANEL_TEXTS.noConnections}</p>
      ) : (
        groups.map((group, index) => {
          const headingId = groupHeadingId(index);
          return (
            <div key={group.connectionId === "" ? index : group.connectionId}>
              <h3 id={headingId} style={SUBHEADING_STYLE}>
                {groupHeading(group)}
              </h3>
              {group.records.length === 0 ? (
                <p style={MUTED_STYLE}>{RECORDS_PANEL_TEXTS.noRecords}</p>
              ) : (
                <ul style={LIST_STYLE} aria-labelledby={headingId}>
                  {group.records.map((record, recordIndex) => (
                    // Records carry no identifier of their own; their order is the backend's.
                    <RecordItem key={recordIndex} record={record} />
                  ))}
                </ul>
              )}
            </div>
          );
        })
      )}
    </section>
  );
}
