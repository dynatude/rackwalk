// The pure model of the RecordsPanel (administration tasks.md, task 14.4; design choice 15; Req
// 1.11, 1.13, 1.14, 1.15, 1.18, 3.15, 3.16, 3.25, 5.13): the records of `GET /api/admin/records`
// grouped by Cloud_Connection, each turned into its source, kind, problem text, and the further
// fields of its problem (the keys, the Data_Hall, the reason, and so on) as label and value pairs.
//
// The rows are built generically from the JSON: every field of a problem other than `kind`,
// `connectionId`, and `problem` becomes one field row, so a record kind that a later backend adds
// shows without a change here. The records hold no credential value (design choice 15); a
// `secret-reference` error names its Secret_Reference only, and that name is what the row shows.
// No DOM access.
import type { AdminRecordsResponse } from "@rackwalk/contract";

/** The fixed texts of the RecordsPanel. */
export const RECORDS_PANEL_TEXTS = Object.freeze({
  heading: "Administrator records",
  reload: "Reload records",
  loading: "Loading records.",
  noConnections: "No Cloud_Connections.",
  noRecords: "No records for this Cloud_Connection.",
  sourceLabel: "Source",
  failedPrefix: "The records could not be loaded:",
});

/** The name of the component that holds each record source (design choice 15). */
export const RECORD_SOURCE_NAMES: Readonly<Record<string, string>> = Object.freeze({
  inventory: "Inventory_Service",
  health: "Health_Aggregator",
  layout: "Layout_Mapper",
  "stored-layout": "Stored Layout",
  "state-sync": "State_Sync",
  "console-link": "Console_Link route",
  "re-placed": "Layout_Mapper re-placement",
  activity: "Inventory_Service activity reads",
});

/** One further field of a record's problem. */
export interface RecordField {
  label: string;
  value: string;
}

/** One record as the panel shows it. */
export interface RecordRow {
  source: string;
  kind: string;
  problem: string;
  fields: RecordField[];
}

/** The records of one Cloud_Connection. */
export interface RecordGroup {
  connectionId: string;
  connectionName: string;
  records: RecordRow[];
}

/** The fields of a problem that the row shows apart, or not at all (the group names the connection). */
const SHOWN_APART: ReadonlySet<string> = new Set(["kind", "connectionId", "problem"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isScalar(value: unknown): value is string | number | boolean {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

/** A field name as a label: `componentKey` becomes "Component key". */
export function fieldLabel(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .trim()
    .toLowerCase();
  return words === "" ? name : words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * A JSON value as text: a scalar as itself, a list of scalars joined by commas, an object of
 * scalars as `name: value` pairs, and anything else as compact JSON.
 */
export function fieldValue(value: unknown): string {
  if (isScalar(value)) return String(value);
  if (value === null || value === undefined) return "";
  if (Array.isArray(value) && value.every(isScalar)) return value.map(String).join(", ");
  if (isRecord(value) && Object.values(value).every(isScalar)) {
    return Object.entries(value)
      .map(([name, item]) => `${name}: ${String(item)}`)
      .join(", ");
  }
  return JSON.stringify(value);
}

function textOr(value: unknown, fallback: string): string {
  return typeof value === "string" && value !== "" ? value : fallback;
}

/** One record of the response as a row; tolerant of fields the client does not know. */
export function recordRow(record: unknown): RecordRow {
  const wrapper = isRecord(record) ? record : {};
  const source = textOr(wrapper.source, "unknown");
  const problem = isRecord(wrapper.problem) ? wrapper.problem : {};
  const fields: RecordField[] = [];
  for (const [name, value] of Object.entries(problem)) {
    if (SHOWN_APART.has(name) || value === undefined) continue;
    fields.push({ label: fieldLabel(name), value: fieldValue(value) });
  }
  return {
    source: RECORD_SOURCE_NAMES[source] ?? source,
    kind: textOr(problem.kind, "unknown"),
    problem: textOr(problem.problem, ""),
    fields,
  };
}

/** The response as groups, one per Cloud_Connection in the backend's order. Pure. */
export function recordGroups(response: AdminRecordsResponse): RecordGroup[] {
  const groups: unknown = (response as Partial<AdminRecordsResponse>).byConnection;
  if (!Array.isArray(groups)) return [];
  return groups.filter(isRecord).map((group) => ({
    connectionId: textOr(group.connectionId, ""),
    connectionName: textOr(group.connectionName, textOr(group.connectionId, "")),
    records: Array.isArray(group.records) ? group.records.map(recordRow) : [],
  }));
}

/** The text announced when the records have loaded. */
export function loadedAnnouncement(groups: readonly RecordGroup[]): string {
  const records = groups.reduce((sum, group) => sum + group.records.length, 0);
  const recordWord = records === 1 ? "record" : "records";
  const connectionWord = groups.length === 1 ? "Cloud_Connection" : "Cloud_Connections";
  return `Records loaded: ${records} ${recordWord} in ${groups.length} ${connectionWord}.`;
}

/** The heading of a group: the Cloud_Connection's name and identifier. */
export function groupHeading(group: RecordGroup): string {
  return group.connectionName === group.connectionId || group.connectionId === ""
    ? group.connectionName
    : `${group.connectionName} (${group.connectionId})`;
}
