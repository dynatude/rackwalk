// The Cloud_Connection management Overlay_Panel (administration tasks.md, task 14.2; design
// choices 4, 5, and 18; Req 1.1 to 1.5, 1.8, 1.10, 1.16, 1.17, 1.19).
//
// The panel lists every Cloud_Connection with its identifier (Req 1.17) and the names of the
// credentials it holds, never a value, which the ConnectionView does not carry (Req 1.10). A saved
// Cloud_Connection offers change, test, and delete; a Backend_Configuration Cloud_Connection is
// shown read-only and offers the test only (Req 1.8; design choice 5). The create and change forms
// come from the pure model of `connection-form.ts`, state on screen that every signed-in User sees
// everything that the credentials of the Cloud_Connection can read (Req 1.16), check ranges before
// sending (Req 1.12), and send only the changed values of a change, so a blank credential keeps
// the stored one (Req 1.3). Save reports the authentication result that the backend answers with
// (Req 1.4), and the test control authenticates with the values in the form, saving nothing
// (Req 1.5). Delete asks for confirmation in the panel first.
//
// Requests go through the `AdminApi` of `admin-api.ts` (`createAdminApi`), which resolves each
// with a value or a failure message. Results are spoken through `announce`, which the shell
// connects to the Screen_Reader_Live_Region; the panel's own texts carry no live-region role, so
// nothing is spoken twice. Controls are native buttons and fields in the Overlay_Panels' tab order
// (hall-view design choice 10).
import type {
  AdminConnectionRequestBody,
  AdminTestResult,
  CloudAdapterType,
  ConnectionId,
  ConnectionView,
} from "@rackwalk/contract";
import type { CSSProperties, JSX } from "preact";
import { useCallback, useEffect, useState } from "preact/hooks";
import {
  BUTTON_STYLE,
  ERROR_STYLE,
  FIELD_LABEL_STYLE,
  FIELD_LIST_STYLE,
  FIELD_VALUE_STYLE,
  HEADING_STYLE,
  LIST_STYLE,
  MUTED_STYLE,
  NOTICE_STYLE,
  OVERLAY_CLASS,
  PANEL_STYLE,
  SUBHEADING_STYLE,
  textStyle,
} from "../overlays/styles.js";
import type { AdminApi, AdminApiFailure } from "./admin-api.js";
import {
  ADAPTER_FIELDS,
  ADAPTER_TYPES,
  activityIntervalLabel,
  type ConnectionForm,
  CREDENTIALS_FIELD,
  changeConnectionForm,
  countFieldId,
  countFieldLabel,
  type ExtensionSimulationCounts,
  type FormIssue,
  formIssues,
  hasChanges,
  newConnectionForm,
  SIM_NUMBER_FIELDS,
  saveRequest,
  setCount,
  setHideHosts,
  setText,
  simFieldLabel,
  type TextFieldId,
  type TextFieldSpec,
  withAdapterType,
} from "./connection-form.js";

export interface ConnectionsPanelProps {
  /** The admin API, as `createAdminApi` builds it over the BackendClient. */
  api: Pick<
    AdminApi,
    | "listConnections"
    | "createConnection"
    | "changeConnection"
    | "deleteConnection"
    | "testNewConnection"
    | "testExistingConnection"
  >;
  /** The simulation counts that each enabled Extension's simulation definition declares. */
  simulationCounts?: readonly ExtensionSimulationCounts[];
  /** Speaks a result in the Screen_Reader_Live_Region. */
  announce: (message: string) => void;
}

/** The fixed texts of the panel. */
export const CONNECTIONS_PANEL_TEXTS = {
  heading: "Cloud_Connections",
  loading: "Loading Cloud_Connections…",
  none: "No Cloud_Connection is defined.",
  create: "New Cloud_Connection",
  change: "Change",
  test: "Test",
  testing: "Testing…",
  delete: "Delete",
  confirmDelete: "Delete permanently",
  cancel: "Cancel",
  save: "Save",
  saving: "Saving…",
  reload: "Reload",
  readNotice:
    "Every signed-in User sees everything that the credentials of this Cloud_Connection can read.",
  configured:
    "Defined in the Backend_Configuration. It is shown read-only and cannot be changed or deleted here.",
  noCredentials: "No credentials stored",
  storedHint: "A value is stored. Leave blank to keep it.",
  unchanged: "Nothing to save: no value was changed.",
  fixIssues: "The form has problems. Fix them and try again.",
} as const;

/** What the last action resulted in. */
type Outcome =
  | { kind: "saved"; name: string; authentication: AdminTestResult }
  | { kind: "tested"; name: string; authentication: AdminTestResult }
  | { kind: "deleted"; name: string }
  | { kind: "unchanged" }
  | { kind: "failed"; failure: AdminApiFailure };

type Busy = "save" | "test" | "delete" | null;

const HEADING_ID = "rw-connections-heading";
const FORM_HEADING_ID = "rw-connection-form-heading";
const STATUS_ID = "rw-connections-status";

/** The DOM id of a form field. */
function domId(field: string): string {
  return `rw-connection-${field.replace(/[^A-Za-z0-9_-]/g, "-")}`;
}

function adapterLabel(type: CloudAdapterType): string {
  return ADAPTER_FIELDS[type].label;
}

function authenticationText(prefix: string, result: AdminTestResult): string {
  return result.ok
    ? `${prefix}: authentication with the provider succeeded.`
    : `${prefix}: authentication with the provider failed. ${result.providerError}`;
}

/** The one-line text of an outcome, as shown and announced. */
export function outcomeText(outcome: Outcome): string {
  switch (outcome.kind) {
    case "saved":
      return authenticationText(`Saved ${outcome.name}`, outcome.authentication);
    case "tested":
      return authenticationText(`Test of ${outcome.name}`, outcome.authentication);
    case "deleted":
      return `Deleted ${outcome.name}.`;
    case "unchanged":
      return CONNECTIONS_PANEL_TEXTS.unchanged;
    case "failed":
      return outcome.failure.message;
  }
}

function isError(outcome: Outcome): boolean {
  return (
    outcome.kind === "failed" ||
    ((outcome.kind === "saved" || outcome.kind === "tested") && !outcome.authentication.ok)
  );
}

const INPUT_STYLE: CSSProperties = {
  ...textStyle("control-text"),
  font: "inherit",
  boxSizing: "border-box",
  width: "100%",
};

const FIELD_STYLE: CSSProperties = { margin: "4px 0" };
const FIELDSET_STYLE: CSSProperties = { border: "none", margin: "6px 0", padding: 0 };
const LEGEND_STYLE: CSSProperties = { ...SUBHEADING_STYLE, padding: 0 };

interface TextInputProps {
  field: string;
  label: string;
  value: string;
  onInput: (value: string) => void;
  secret?: boolean;
  multiline?: boolean;
  numeric?: boolean;
  hint?: string;
  issue?: string;
}

/** One labelled field, with its hint and its issue tied to it for screen readers. */
function TextInput(props: TextInputProps): JSX.Element {
  const id = domId(props.field);
  const hintId = `${id}-hint`;
  const issueId = `${id}-issue`;
  const described =
    [props.hint === undefined ? "" : hintId, props.issue === undefined ? "" : issueId]
      .filter((part) => part !== "")
      .join(" ") || undefined;
  const common = {
    id,
    value: props.value,
    style: INPUT_STYLE,
    ...(described === undefined ? {} : { "aria-describedby": described }),
    ...(props.issue === undefined ? {} : { "aria-invalid": true }),
  };
  return (
    <div style={FIELD_STYLE}>
      <label for={id} style={{ ...textStyle("panel-text"), display: "block" }}>
        {props.label}
      </label>
      {props.multiline === true ? (
        <textarea
          {...common}
          rows={3}
          onInput={(event) => props.onInput(event.currentTarget.value)}
        />
      ) : props.secret === true ? (
        <input
          {...common}
          type="password"
          autocomplete="new-password"
          onInput={(event) => props.onInput(event.currentTarget.value)}
        />
      ) : (
        <input
          {...common}
          type="text"
          autocomplete="off"
          {...(props.numeric === true ? { inputMode: "decimal" as const } : {})}
          onInput={(event) => props.onInput(event.currentTarget.value)}
        />
      )}
      {props.hint === undefined ? null : (
        <p id={hintId} style={MUTED_STYLE}>
          {props.hint}
        </p>
      )}
      {props.issue === undefined ? null : (
        <p id={issueId} style={ERROR_STYLE}>
          {props.issue}
        </p>
      )}
    </div>
  );
}

/** The read-only details of a listed Cloud_Connection: no credential value (Req 1.10). */
function ConnectionDetails({ view }: { view: ConnectionView }): JSX.Element {
  const rows: [string, string][] = [
    ["Identifier", view.id],
    ["Adapter type", adapterLabel(view.adapterType)],
  ];
  if (view.endpoint !== undefined) rows.push(["Endpoint", view.endpoint]);
  rows.push([
    "Credentials",
    view.credentialNames.length === 0
      ? CONNECTIONS_PANEL_TEXTS.noCredentials
      : `Stored: ${view.credentialNames.join(", ")}`,
  ]);
  if (view.cloudSignIn !== undefined) {
    const options = Object.entries(view.cloudSignIn.options).map(
      ([name, value]) => `${name} ${String(value)}`,
    );
    rows.push(["Cloud_Sign_In", options.length === 0 ? "No options" : options.join(", ")]);
    if (view.cloudSignIn.secretNames.length > 0) {
      rows.push(["Cloud_Sign_In secrets", `Stored: ${view.cloudSignIn.secretNames.join(", ")}`]);
    }
  }
  if (view.simSettings !== undefined) {
    const sim = view.simSettings;
    rows.push([
      "Simulation",
      `${sim.regionCount} Regions, ${sim.availabilityZonesPerRegion} Availability_Zones per Region, ${sim.hostsPerAvailabilityZone} Hosts and ${sim.vmsPerAvailabilityZone} VMs per Availability_Zone`,
    ]);
  }
  rows.push([
    "Left out",
    view.excludedResourceTypes.length === 0 ? "None" : view.excludedResourceTypes.join(", "),
  ]);
  return (
    <dl style={FIELD_LIST_STYLE}>
      {rows.map(([label, value]) => [
        <dt key={`${label}-label`} style={FIELD_LABEL_STYLE}>
          {label}
        </dt>,
        <dd key={`${label}-value`} style={FIELD_VALUE_STYLE}>
          {value}
        </dd>,
      ])}
    </dl>
  );
}

/** The Cloud_Connection management panel; see the file header. */
export function ConnectionsPanel({
  api,
  simulationCounts = [],
  announce,
}: ConnectionsPanelProps): JSX.Element {
  const [connections, setConnections] = useState<ConnectionView[] | null>(null);
  const [listFailure, setListFailure] = useState<AdminApiFailure | null>(null);
  const [form, setForm] = useState<ConnectionForm | null>(null);
  const [issues, setIssues] = useState<FormIssue[]>([]);
  const [busy, setBusy] = useState<Busy>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [confirming, setConfirming] = useState<ConnectionId | null>(null);

  const reload = useCallback(async (): Promise<void> => {
    const result = await api.listConnections();
    if (result.ok) {
      setConnections(result.value);
      setListFailure(null);
    } else {
      setListFailure(result.failure);
    }
  }, [api]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const report = (next: Outcome): void => {
    setOutcome(next);
    announce(outcomeText(next));
  };

  const openForm = (next: ConnectionForm): void => {
    setForm(next);
    setIssues([]);
    setOutcome(null);
    setConfirming(null);
  };

  /** The form's issues; announces and shows them where there are any. */
  const checked = (current: ConnectionForm): boolean => {
    const found = formIssues(current, simulationCounts);
    setIssues(found);
    if (found.length > 0) {
      setOutcome(null);
      announce(CONNECTIONS_PANEL_TEXTS.fixIssues);
      return false;
    }
    return true;
  };

  const save = async (): Promise<void> => {
    if (form === null || busy !== null || !checked(form)) return;
    if (!hasChanges(form)) {
      report({ kind: "unchanged" });
      return;
    }
    const body = saveRequest(form);
    setBusy("save");
    const result =
      form.mode === "create" || form.id === undefined
        ? await api.createConnection(body)
        : await api.changeConnection(form.id, body);
    setBusy(null);
    if (!result.ok) {
      report({ kind: "failed", failure: result.failure });
      return;
    }
    setForm(null);
    setIssues([]);
    report({
      kind: "saved",
      name: result.value.connection.name,
      authentication: result.value.authentication,
    });
    await reload();
  };

  const runTest = async (
    name: string,
    id: ConnectionId | undefined,
    body: AdminConnectionRequestBody,
  ): Promise<void> => {
    setBusy("test");
    const result =
      id === undefined
        ? await api.testNewConnection(body)
        : await api.testExistingConnection(id, body);
    setBusy(null);
    report(
      result.ok
        ? { kind: "tested", name, authentication: result.value }
        : { kind: "failed", failure: result.failure },
    );
  };

  const testForm = async (): Promise<void> => {
    if (form === null || busy !== null || !checked(form)) return;
    const name = form.values.name.trim();
    await runTest(name, form.id, saveRequest(form));
  };

  const testListed = async (view: ConnectionView): Promise<void> => {
    if (busy !== null) return;
    setConfirming(null);
    // An existing Cloud_Connection is tested with its stored values (design choice 5).
    await runTest(view.name, view.id, { adapterType: view.adapterType });
  };

  const remove = async (view: ConnectionView): Promise<void> => {
    if (busy !== null) return;
    setBusy("delete");
    const result = await api.deleteConnection(view.id);
    setBusy(null);
    setConfirming(null);
    report(
      result.ok
        ? { kind: "deleted", name: view.name }
        : { kind: "failed", failure: result.failure },
    );
    if (result.ok) await reload();
  };

  return (
    <section class={OVERLAY_CLASS} style={PANEL_STYLE} aria-labelledby={HEADING_ID}>
      <h2 id={HEADING_ID} style={HEADING_STYLE}>
        {CONNECTIONS_PANEL_TEXTS.heading}
      </h2>

      {outcome === null ? null : (
        <div id={STATUS_ID}>
          <p style={isError(outcome) ? ERROR_STYLE : MUTED_STYLE}>{outcomeText(outcome)}</p>
          {outcome.kind === "failed" && outcome.failure.details.length > 0 ? (
            <ul style={{ ...LIST_STYLE, ...ERROR_STYLE }}>
              {outcome.failure.details.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
        </div>
      )}

      {form === null ? (
        <ConnectionList
          connections={connections}
          listFailure={listFailure}
          busy={busy}
          confirming={confirming}
          onReload={() => void reload()}
          onCreate={() => openForm(newConnectionForm("simulated", simulationCounts))}
          onChange={(view) => openForm(changeConnectionForm(view, simulationCounts))}
          onTest={(view) => void testListed(view)}
          onAskDelete={(view) => {
            setOutcome(null);
            setConfirming(view.id);
          }}
          onCancelDelete={() => setConfirming(null)}
          onDelete={(view) => void remove(view)}
        />
      ) : (
        <ConnectionFormView
          form={form}
          issues={issues}
          busy={busy}
          simulationCounts={simulationCounts}
          onForm={setForm}
          onSave={() => void save()}
          onTest={() => void testForm()}
          onCancel={() => {
            setForm(null);
            setIssues([]);
          }}
        />
      )}
    </section>
  );
}

interface ConnectionListProps {
  connections: ConnectionView[] | null;
  listFailure: AdminApiFailure | null;
  busy: Busy;
  confirming: ConnectionId | null;
  onReload: () => void;
  onCreate: () => void;
  onChange: (view: ConnectionView) => void;
  onTest: (view: ConnectionView) => void;
  onAskDelete: (view: ConnectionView) => void;
  onCancelDelete: () => void;
  onDelete: (view: ConnectionView) => void;
}

function ConnectionList(props: ConnectionListProps): JSX.Element {
  const T = CONNECTIONS_PANEL_TEXTS;
  const { connections, listFailure, busy } = props;
  return (
    <div>
      <button type="button" style={BUTTON_STYLE} onClick={props.onCreate}>
        {T.create}
      </button>{" "}
      <button type="button" style={BUTTON_STYLE} onClick={props.onReload}>
        {T.reload}
      </button>
      {listFailure === null ? null : <p style={ERROR_STYLE}>{listFailure.message}</p>}
      {connections === null ? (
        listFailure === null ? (
          <p style={MUTED_STYLE}>{T.loading}</p>
        ) : null
      ) : connections.length === 0 ? (
        <p style={MUTED_STYLE}>{T.none}</p>
      ) : (
        <ul style={LIST_STYLE} aria-labelledby={HEADING_ID}>
          {connections.map((view) => {
            const nameId = domId(`name-${view.id}`);
            return (
              <li key={view.id} style={{ margin: "8px 0" }}>
                <h3 id={nameId} style={{ ...SUBHEADING_STYLE, ...textStyle("panel-text") }}>
                  {view.name}
                </h3>
                <ConnectionDetails view={view} />
                {view.definedInConfiguration ? <p style={MUTED_STYLE}>{T.configured}</p> : null}
                <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                  {view.definedInConfiguration ? null : (
                    <button
                      type="button"
                      style={BUTTON_STYLE}
                      aria-describedby={nameId}
                      onClick={() => props.onChange(view)}
                    >
                      {T.change}
                    </button>
                  )}
                  <button
                    type="button"
                    style={BUTTON_STYLE}
                    aria-describedby={nameId}
                    aria-disabled={busy !== null}
                    onClick={() => props.onTest(view)}
                  >
                    {busy === "test" ? T.testing : T.test}
                  </button>
                  {view.definedInConfiguration ? null : (
                    <button
                      type="button"
                      style={BUTTON_STYLE}
                      aria-describedby={nameId}
                      aria-disabled={busy !== null}
                      onClick={() => props.onAskDelete(view)}
                    >
                      {T.delete}
                    </button>
                  )}
                </div>
                {props.confirming === view.id ? (
                  <fieldset style={FIELDSET_STYLE}>
                    <legend style={{ ...ERROR_STYLE, padding: 0 }}>
                      {`Delete ${view.name}? This removes its stored credentials, its Inventory, the stored Layouts of its Data_Halls, and every Layout_Definition and Topology_Definition that names them.`}
                    </legend>
                    <button
                      type="button"
                      style={BUTTON_STYLE}
                      aria-disabled={busy !== null}
                      onClick={() => props.onDelete(view)}
                    >
                      {T.confirmDelete}
                    </button>{" "}
                    <button type="button" style={BUTTON_STYLE} onClick={props.onCancelDelete}>
                      {T.cancel}
                    </button>
                  </fieldset>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

interface ConnectionFormViewProps {
  form: ConnectionForm;
  issues: readonly FormIssue[];
  busy: Busy;
  simulationCounts: readonly ExtensionSimulationCounts[];
  onForm: (form: ConnectionForm) => void;
  onSave: () => void;
  onTest: () => void;
  onCancel: () => void;
}

function ConnectionFormView(props: ConnectionFormViewProps): JSX.Element {
  const T = CONNECTIONS_PANEL_TEXTS;
  const { form, issues, busy } = props;
  const v = form.values;
  const fields = ADAPTER_FIELDS[v.adapterType];
  const issueOf = (field: string): string | undefined =>
    issues.find((issue) => issue.field === field)?.message;
  const text = (field: TextFieldId) => (value: string) => props.onForm(setText(form, field, value));

  const secretField = (
    spec: TextFieldSpec,
    field: TextFieldId,
    value: string,
    stored: readonly string[],
  ): JSX.Element => {
    const hint = stored.includes(spec.name) ? T.storedHint : spec.hint;
    return (
      <TextInput
        key={field}
        field={field}
        label={spec.label}
        value={value}
        secret={spec.secret}
        onInput={text(field)}
        {...(hint === undefined ? {} : { hint })}
        {...optionalIssue(issueOf(field))}
      />
    );
  };

  const credentialsIssue = issueOf(CREDENTIALS_FIELD);

  return (
    <form
      aria-labelledby={FORM_HEADING_ID}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        props.onSave();
      }}
    >
      <h3 id={FORM_HEADING_ID} style={{ ...SUBHEADING_STYLE, ...textStyle("panel-text") }}>
        {form.mode === "create" ? T.create : `Change ${form.initial.name}`}
      </h3>
      <p style={NOTICE_STYLE}>{T.readNotice}</p>
      {issues.length > 0 ? <p style={ERROR_STYLE}>{T.fixIssues}</p> : null}

      {form.mode === "change" && form.id !== undefined ? (
        <p style={MUTED_STYLE}>{`Identifier: ${form.id}`}</p>
      ) : null}

      {form.mode === "create" ? (
        <div style={FIELD_STYLE}>
          <label
            for={domId("adapterType")}
            style={{ ...textStyle("panel-text"), display: "block" }}
          >
            Adapter type
          </label>
          <select
            id={domId("adapterType")}
            value={v.adapterType}
            style={INPUT_STYLE}
            onChange={(event) =>
              props.onForm(
                withAdapterType(
                  form,
                  event.currentTarget.value as CloudAdapterType,
                  props.simulationCounts,
                ),
              )
            }
          >
            {ADAPTER_TYPES.map((type) => (
              <option key={type} value={type}>
                {adapterLabel(type)}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <p style={MUTED_STYLE}>{`Adapter type: ${adapterLabel(v.adapterType)}`}</p>
      )}

      <TextInput
        field="name"
        label="Name"
        value={v.name}
        onInput={text("name")}
        {...optionalIssue(issueOf("name"))}
      />
      {fields.endpoint === null ? null : (
        <TextInput
          field="endpoint"
          label={fields.endpoint.label}
          value={v.endpoint}
          hint={fields.endpoint.hint}
          onInput={text("endpoint")}
          {...optionalIssue(issueOf("endpoint"))}
        />
      )}

      {fields.credentials.length === 0 ? null : (
        <fieldset style={FIELDSET_STYLE}>
          <legend style={LEGEND_STYLE}>Read credentials</legend>
          {credentialsIssue === undefined ? null : <p style={ERROR_STYLE}>{credentialsIssue}</p>}
          {fields.credentials.map((spec) =>
            secretField(
              spec,
              `credential.${spec.name}`,
              v.credentials[spec.name] ?? "",
              form.storedCredentials,
            ),
          )}
        </fieldset>
      )}

      {fields.signInOptions.length + fields.signInSecrets.length === 0 ? null : (
        <fieldset style={FIELDSET_STYLE}>
          <legend style={LEGEND_STYLE}>Cloud_Sign_In settings</legend>
          {fields.signInOptions.map((spec) => {
            const field: TextFieldId = `signInOption.${spec.name}`;
            return (
              <TextInput
                key={field}
                field={field}
                label={spec.label}
                value={v.signInOptions[spec.name] ?? ""}
                onInput={text(field)}
                {...optionalIssue(issueOf(field))}
              />
            );
          })}
          {fields.signInSecrets.map((spec) =>
            secretField(
              spec,
              `signInSecret.${spec.name}`,
              v.signInSecrets[spec.name] ?? "",
              form.storedSecrets,
            ),
          )}
        </fieldset>
      )}

      {v.adapterType === "simulated" ? (
        <fieldset style={FIELDSET_STYLE}>
          <legend style={LEGEND_STYLE}>Simulated_Adapter settings</legend>
          <div style={FIELD_STYLE}>
            <label style={textStyle("panel-text")}>
              <input
                type="checkbox"
                checked={v.sim.hideHosts}
                onChange={(event) => props.onForm(setHideHosts(form, event.currentTarget.checked))}
              />{" "}
              Hide Hosts
            </label>
          </div>
          {SIM_NUMBER_FIELDS.map((spec) => {
            const field: TextFieldId = `sim.${spec.key}`;
            return (
              <TextInput
                key={field}
                field={field}
                label={simFieldLabel(spec)}
                value={v.sim.numbers[spec.key]}
                numeric
                onInput={text(field)}
                {...optionalIssue(issueOf(field))}
              />
            );
          })}
          <TextInput
            field="operationPermittedGroups"
            label="Identity_Provider groups permitted to run Operations, one per line"
            value={v.sim.operationPermittedGroups}
            multiline
            onInput={text("operationPermittedGroups")}
          />
          {props.simulationCounts.map(({ extension, counts }) =>
            counts.length === 0 ? null : (
              <fieldset key={extension} style={FIELDSET_STYLE}>
                <legend style={LEGEND_STYLE}>{`${extension} simulation counts`}</legend>
                {counts.map((decl) => {
                  const field = countFieldId(extension, decl.name);
                  return (
                    <TextInput
                      key={field}
                      field={field}
                      label={countFieldLabel(extension, decl)}
                      value={v.sim.extensionCounts[extension]?.[decl.name] ?? ""}
                      numeric
                      hint="Leave blank for the default."
                      onInput={(value) => props.onForm(setCount(form, extension, decl.name, value))}
                      {...optionalIssue(issueOf(field))}
                    />
                  );
                })}
              </fieldset>
            ),
          )}
        </fieldset>
      ) : null}

      <TextInput
        field="activityIntervalSeconds"
        label={activityIntervalLabel(v.adapterType)}
        value={v.activityIntervalSeconds}
        numeric
        hint={
          form.mode === "change" && v.adapterType !== "simulated"
            ? "The seconds between two reads of the measured activity. Leave blank to keep the stored value."
            : "The seconds between two reads of the measured activity. Leave blank for the default."
        }
        onInput={text("activityIntervalSeconds")}
        {...optionalIssue(issueOf("activityIntervalSeconds"))}
      />

      <TextInput
        field="excludedResourceTypes"
        label="Types of resources to leave out, one per line, as the provider names them"
        value={v.excludedResourceTypes}
        multiline
        onInput={text("excludedResourceTypes")}
      />

      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginTop: "6px" }}>
        <button type="submit" style={BUTTON_STYLE} aria-disabled={busy !== null}>
          {busy === "save" ? T.saving : T.save}
        </button>
        <button
          type="button"
          style={BUTTON_STYLE}
          aria-disabled={busy !== null}
          onClick={props.onTest}
        >
          {busy === "test" ? T.testing : T.test}
        </button>
        <button type="button" style={BUTTON_STYLE} onClick={props.onCancel}>
          {T.cancel}
        </button>
      </div>
    </form>
  );
}

/** The `issue` prop where there is one, for `exactOptionalPropertyTypes`. */
function optionalIssue(issue: string | undefined): { issue?: string } {
  return issue === undefined ? {} : { issue };
}
