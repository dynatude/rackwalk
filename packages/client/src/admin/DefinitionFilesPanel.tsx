// The Layout_Definition and Topology_Definition file panel (administration tasks.md, task 14.3;
// design.md, design choices 4 and 6; Req 3.1, 3.11, 3.13, 5.1, 5.11, 5.18). The shell uses it once
// per kind: `kind: "layout"` and `kind: "topology"`.
//
// - Upload: a file control reads the chosen file as text and posts it through `uploadDefinition`.
//   The panel shows either that the file is valid or every error that the backend reports, each
//   with its field path or its line and column where the error gives them (Req 3.1, 5.1). An
//   upload changes nothing in effect (design choice 4).
// - Apply: a valid upload offers one apply control, which posts the upload's token through
//   `applyDefinition` (Req 3.13, 5.11). A rejected apply, such as an upload whose time-to-live ran
//   out (design choice 6), shows the backend's message, and the Administrator uploads again.
// - Export: one control per Data_Hall of the Data_Hall list, grouped by Cloud_Connection as the
//   Hall_Selector groups them, downloads the file through `exportDefinition` (Req 3.11, 5.18).
//
// The panel shows only the messages of `admin-api.ts` and the backend's upload errors, which name
// fields and rules and never quote the file. Status changes are spoken through `announce`, which
// the shell connects to the Screen_Reader_Live_Region (task 14.5); the panel's own texts carry no
// live-region role, so nothing is spoken twice. Its controls are native inputs and buttons in the
// Overlay_Panels' tab order (hall-view design choice 10).
import type { AdminUploadError, ConnectionId, DataHallId } from "@rackwalk/contract";
import type { JSX } from "preact";
import { useRef, useState } from "preact/hooks";
import { groupDataHalls } from "../hall-selector/model.js";
import {
  BUTTON_STYLE,
  ERROR_STYLE,
  HEADING_STYLE,
  LIST_STYLE,
  MUTED_STYLE,
  OVERLAY_CLASS,
  PANEL_STYLE,
  SUBHEADING_STYLE,
  textStyle,
} from "../overlays/styles.js";
import type { DataHallListState } from "../state/data-hall-list.js";
import type { DefinitionKind } from "../transport/backend-client.js";
import type { AdminApi, AdminApiFailure, DownloadedDefinition } from "./admin-api.js";

export interface DefinitionFilesPanelProps {
  kind: DefinitionKind;
  api: Pick<AdminApi, "uploadDefinition" | "applyDefinition" | "exportDefinition">;
  /** The Data_Hall list of the store, null until the first list response. */
  dataHalls: Pick<DataHallListState, "dataHalls"> | null;
  /** Speaks a status change in the Screen_Reader_Live_Region. */
  announce: (text: string) => void;
  /** Saves an exported file; defaults to a browser download (`downloadFile`). */
  download?: (file: DownloadedDefinition) => void;
}

/** The fixed texts of the panel for each kind. */
export const DEFINITION_PANEL_TEXTS = Object.freeze({
  layout: Object.freeze({
    heading: "Layout definition files",
    fileLabel: "Layout definition file",
  }),
  topology: Object.freeze({
    heading: "Topology definition files",
    fileLabel: "Topology definition file",
  }),
  uploadHeading: "Upload",
  uploading: "Checking the file…",
  valid: "The file is valid. Apply it to put it in effect.",
  invalid: "The file is not valid.",
  apply: "Apply",
  applying: "Applying…",
  applied: "The file is in effect. Every connected client receives the change at the next update.",
  exportHeading: "Export",
  loadingHalls: "Loading the data halls…",
  noHalls: "No data halls are available.",
  exporting: "Exporting…",
  exported: "The file was downloaded.",
  readFailed: "The file could not be read.",
});

/** One upload error as a line: where the error is, then what is wrong. Pure. */
export function uploadErrorText(error: AdminUploadError): string {
  if (error.line !== undefined) {
    const at =
      error.column === undefined
        ? `Line ${error.line}`
        : `Line ${error.line}, column ${error.column}`;
    return `${at}: ${error.reason}`;
  }
  if (error.path !== undefined && error.path.length > 0) {
    return `${error.path.join(".")}: ${error.reason}`;
  }
  return error.reason;
}

/** Saves a file through a temporary object URL and a clicked link. */
export function downloadFile(file: DownloadedDefinition): void {
  const url = URL.createObjectURL(new Blob([file.text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = file.fileName;
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

type UploadState =
  | { status: "idle" }
  | { status: "uploading"; fileName: string }
  | { status: "valid"; fileName: string; token: string }
  | { status: "invalid"; fileName: string; errors: AdminUploadError[] }
  | { status: "failed"; fileName: string; failure: AdminApiFailure }
  | { status: "applying"; fileName: string; token: string }
  | { status: "applied"; fileName: string }
  | { status: "apply-failed"; fileName: string; failure: AdminApiFailure };

type ExportState =
  | { status: "idle" }
  | { status: "exporting"; id: DataHallId }
  | { status: "exported"; id: DataHallId; fileName: string }
  | { status: "failed"; id: DataHallId; failure: AdminApiFailure };

function FailureText({ failure }: { failure: AdminApiFailure }): JSX.Element {
  return (
    <>
      <p style={ERROR_STYLE}>{failure.message}</p>
      {failure.details.length === 0 ? null : (
        <ul style={{ ...LIST_STYLE, ...ERROR_STYLE }}>
          {failure.details.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      )}
    </>
  );
}

function failureAnnouncement(failure: AdminApiFailure): string {
  return [failure.message, ...failure.details].join(" ");
}

/** The panel; see the file header. */
export function DefinitionFilesPanel({
  kind,
  api,
  dataHalls,
  announce,
  download = downloadFile,
}: DefinitionFilesPanelProps): JSX.Element {
  const texts = DEFINITION_PANEL_TEXTS[kind];
  const [upload, setUpload] = useState<UploadState>({ status: "idle" });
  const [exportState, setExportState] = useState<ExportState>({ status: "idle" });
  // Only the latest upload or apply sets the state, so a slow earlier response cannot replace it.
  const uploadRun = useRef(0);

  const headingId = `rw-${kind}-definitions-heading`;
  const fileInputId = `rw-${kind}-definitions-file`;
  const resultId = `rw-${kind}-definitions-result`;
  const exportHeadingId = `rw-${kind}-definitions-export-heading`;

  const onFileChosen = async (input: HTMLInputElement): Promise<void> => {
    const file = input.files?.[0];
    if (file === undefined) return;
    const run = ++uploadRun.current;
    const fileName = file.name;
    setUpload({ status: "uploading", fileName });
    let text: string;
    try {
      text = await file.text();
    } catch {
      if (run !== uploadRun.current) return;
      const failure: AdminApiFailure = { message: DEFINITION_PANEL_TEXTS.readFailed, details: [] };
      setUpload({ status: "failed", fileName, failure });
      announce(failure.message);
      return;
    } finally {
      // Clearing the control lets the same file be chosen again after it was corrected.
      input.value = "";
    }
    const result = await api.uploadDefinition(kind, text);
    if (run !== uploadRun.current) return;
    if (!result.ok) {
      setUpload({ status: "failed", fileName, failure: result.failure });
      announce(failureAnnouncement(result.failure));
    } else if (result.value.valid) {
      setUpload({ status: "valid", fileName, token: result.value.token });
      announce(DEFINITION_PANEL_TEXTS.valid);
    } else {
      setUpload({ status: "invalid", fileName, errors: result.value.errors });
      const count = result.value.errors.length;
      announce(
        `${DEFINITION_PANEL_TEXTS.invalid} ${count} ${count === 1 ? "error" : "errors"} reported.`,
      );
    }
  };

  const onApply = async (fileName: string, token: string): Promise<void> => {
    const run = ++uploadRun.current;
    setUpload({ status: "applying", fileName, token });
    const result = await api.applyDefinition(kind, token);
    if (run !== uploadRun.current) return;
    if (result.ok) {
      setUpload({ status: "applied", fileName });
      announce(DEFINITION_PANEL_TEXTS.applied);
    } else {
      setUpload({ status: "apply-failed", fileName, failure: result.failure });
      announce(failureAnnouncement(result.failure));
    }
  };

  const onExport = async (
    id: DataHallId,
    connectionId: ConnectionId,
    regionName: string,
  ): Promise<void> => {
    setExportState({ status: "exporting", id });
    const result = await api.exportDefinition(kind, connectionId, regionName);
    if (result.ok) {
      download(result.value);
      setExportState({ status: "exported", id, fileName: result.value.fileName });
      announce(`${DEFINITION_PANEL_TEXTS.exported} ${result.value.fileName}`);
    } else {
      setExportState({ status: "failed", id, failure: result.failure });
      announce(failureAnnouncement(result.failure));
    }
  };

  const busy = upload.status === "uploading" || upload.status === "applying";
  const groups = dataHalls === null ? [] : groupDataHalls(dataHalls);

  return (
    <section class={OVERLAY_CLASS} style={PANEL_STYLE} aria-labelledby={headingId}>
      <h2 id={headingId} style={HEADING_STYLE}>
        {texts.heading}
      </h2>

      <h3 style={SUBHEADING_STYLE}>{DEFINITION_PANEL_TEXTS.uploadHeading}</h3>
      <label for={fileInputId} style={{ ...textStyle("panel-text"), display: "block" }}>
        {texts.fileLabel}
      </label>
      <input
        id={fileInputId}
        type="file"
        accept=".json,application/json"
        style={{ ...BUTTON_STYLE, display: "block" }}
        disabled={busy}
        aria-describedby={upload.status === "idle" ? undefined : resultId}
        onChange={(event) => {
          void onFileChosen(event.currentTarget);
        }}
      />
      <div id={resultId}>
        {upload.status === "idle" ? null : (
          <p style={{ ...textStyle("panel-text"), margin: "4px 0", fontWeight: 600 }}>
            {upload.fileName}
          </p>
        )}
        {upload.status === "uploading" ? (
          <p style={MUTED_STYLE}>{DEFINITION_PANEL_TEXTS.uploading}</p>
        ) : null}
        {upload.status === "valid" || upload.status === "applying" ? (
          <>
            <p style={{ ...textStyle("panel-text"), margin: "4px 0" }}>
              {DEFINITION_PANEL_TEXTS.valid}
            </p>
            <button
              type="button"
              style={BUTTON_STYLE}
              aria-disabled={upload.status === "applying"}
              onClick={() => {
                if (upload.status === "valid") void onApply(upload.fileName, upload.token);
              }}
            >
              {upload.status === "applying"
                ? DEFINITION_PANEL_TEXTS.applying
                : DEFINITION_PANEL_TEXTS.apply}
            </button>
          </>
        ) : null}
        {upload.status === "invalid" ? (
          <>
            <p style={ERROR_STYLE}>{DEFINITION_PANEL_TEXTS.invalid}</p>
            <ul style={{ ...LIST_STYLE, ...ERROR_STYLE }}>
              {upload.errors.map((error, index) => (
                <li key={index}>{uploadErrorText(error)}</li>
              ))}
            </ul>
          </>
        ) : null}
        {upload.status === "failed" || upload.status === "apply-failed" ? (
          <FailureText failure={upload.failure} />
        ) : null}
        {upload.status === "applied" ? (
          <p style={{ ...textStyle("panel-text"), margin: "4px 0" }}>
            {DEFINITION_PANEL_TEXTS.applied}
          </p>
        ) : null}
      </div>

      <h3 id={exportHeadingId} style={SUBHEADING_STYLE}>
        {DEFINITION_PANEL_TEXTS.exportHeading}
      </h3>
      {dataHalls === null ? (
        <p style={MUTED_STYLE}>{DEFINITION_PANEL_TEXTS.loadingHalls}</p>
      ) : groups.length === 0 ? (
        <p style={MUTED_STYLE}>{DEFINITION_PANEL_TEXTS.noHalls}</p>
      ) : (
        groups.map((group, groupIndex) => {
          const groupHeadingId = `${exportHeadingId}-${groupIndex}`;
          return (
            // No landmark: the layout and the topology panels list the same Cloud_Connections,
            // and two landmarks of one name fail axe's landmark-unique. The h4 heads the group,
            // and each export button names it through aria-describedby.
            <div key={group.connectionId}>
              <h4 id={groupHeadingId} style={{ ...SUBHEADING_STYLE, margin: "4px 0 2px" }}>
                {`${group.connectionName} (${group.connectionId})`}
              </h4>
              <ul style={LIST_STYLE}>
                {group.dataHalls.map((hall) => {
                  const state = exportState.status !== "idle" && exportState.id === hall.id;
                  const exporting = state && exportState.status === "exporting";
                  return (
                    <li key={hall.id} style={{ margin: "2px 0" }}>
                      <button
                        type="button"
                        style={BUTTON_STYLE}
                        aria-describedby={groupHeadingId}
                        aria-disabled={exporting}
                        onClick={() => {
                          if (!exporting)
                            void onExport(hall.id, group.connectionId, hall.regionName);
                        }}
                      >
                        {exporting ? DEFINITION_PANEL_TEXTS.exporting : `Export ${hall.regionName}`}
                      </button>
                      {state && exportState.status === "exported" ? (
                        <p style={MUTED_STYLE}>
                          {`${DEFINITION_PANEL_TEXTS.exported} ${exportState.fileName}`}
                        </p>
                      ) : null}
                      {state && exportState.status === "failed" ? (
                        <FailureText failure={exportState.failure} />
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })
      )}
    </section>
  );
}
