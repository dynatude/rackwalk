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
//
// The Connection_Kind (keyless-connections design choice 16; Req 2.5, 2.6, 2.7, 2.9, 2.16, 2.18,
// 2.19, 2.21, 2.22): an AWS or Azure create form, and the change form of a saved Cloud_Connection
// with a Connection_Kind, loads the `ConnectionSetupView` and starts with the kind choice among
// `offeredKinds`; the fields of the chosen kind follow, with the who-sees text of the kind in place
// of the Stored_Key notice.
// - Quick_Connect: "Sign in" creates a ConnectionDraft and runs its Cloud_Sign_In popup through
//   the injected `DraftSignInRunner`; the panel shows the user code, the choices of the `choose`
//   stage, and the account and role or subscription chosen. Save is enabled once it completed.
// - AWS Always_On: the ExternalId, the trust and read policies as text, the quick-create link, the
//   `roleArn` field, Test, and Save.
// - Azure Always_On: the admin consent link, the `az role assignment create` command, the tenant
//   and subscription fields, "Verify with a sign-in", and Save, enabled once verified. A change of
//   a field that the draft's sign-in used drops the completed sign-in.
// Both Azure kinds show the admin consent link, because Entra ID can stop at its own approval page
// without returning (design choice 13). A listed row with `storedKeysRefused` tells the
// Administrator to change its Connection_Kind or delete it (design choice 14).
import type {
  AdminConnectionRequestBody,
  AdminTestResult,
  CloudAdapterType,
  ConnectionId,
  ConnectionKind,
  ConnectionSetupView,
  ConnectionView,
} from "@rackwalk/contract";
import type { CSSProperties, JSX } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import {
  approvalTexts,
  type ChoiceResult,
  type CloudSignInProgress,
  type DraftSignInOutcome,
} from "../access/cloud-sign-in.js";
import { ACCOUNT_PANEL_TEXTS } from "../overlays/account-panel-model.js";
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
import { ADMIN_STATUS_MESSAGES, type AdminApi, type AdminApiFailure } from "./admin-api.js";
import {
  ADAPTER_FIELDS,
  ADAPTER_TYPES,
  type AwsQuickConnectSelection,
  activityIntervalLabel,
  CONNECTION_KIND_FIELD,
  CONNECTION_KIND_LABELS,
  type ConnectionForm,
  CREDENTIALS_FIELD,
  changeConnectionForm,
  countFieldId,
  countFieldLabel,
  draftIssues,
  draftRequest,
  type ExtensionSimulationCounts,
  type FormIssue,
  formIssues,
  hasChanges,
  type KindFieldSpecs,
  kindFieldSpecs,
  newConnectionForm,
  offeredKinds,
  SIGN_IN_FIELD,
  SIM_NUMBER_FIELDS,
  saveRequest,
  setCount,
  setHideHosts,
  setText,
  simFieldLabel,
  type TextFieldId,
  type TextFieldSpec,
  whoSeesText,
  withAdapterType,
  withConnectionKind,
  withDraft,
} from "./connection-form.js";

/**
 * Runs the Cloud_Sign_In of a ConnectionDraft (keyless-connections design choice 5): the bootstrap
 * builds it over `startDraftSignIn` and `submitCloudSignInChoice`, tests over fakes.
 */
export interface DraftSignInRunner {
  /** Opens the popup of the draft and follows it; `onOutcome` is called once. */
  start(
    draftId: string,
    handlers: {
      onOutcome(outcome: DraftSignInOutcome): void;
      onProgress(progress: CloudSignInProgress): void;
    },
  ): { cancel(): void };
  /** Posts the choice of a `choose` stage; the outcome arrives through `onOutcome`. */
  choose(pendingId: string, choiceId: string): Promise<ChoiceResult>;
}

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
    | "connectionSetup"
    | "createDraft"
  >;
  /** The simulation counts that each enabled Extension's simulation definition declares. */
  simulationCounts?: readonly ExtensionSimulationCounts[];
  /** Speaks a result in the Screen_Reader_Live_Region. */
  announce: (message: string) => void;
  /** Runs the sign-in of a ConnectionDraft; without it the sign-in controls are disabled. */
  draftSignIn?: DraftSignInRunner;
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
  kindLegend: "Connection_Kind",
  kindLoading: "Loading the Connection_Kinds of this deployment…",
  kindNone: "This deployment offers no Connection_Kind for this adapter type.",
  kindChoose: "Choose a Connection_Kind to continue.",
  retry: "Try again",
  signIn: "Sign in",
  verify: "Verify with a sign-in",
  signingIn: "Starting the sign-in…",
  signInWaiting: "Waiting for the sign-in at the provider.",
  signInUnavailable: "The cloud sign-in is not available in this window.",
  signedIn: "The sign-in completed.",
  verified: "Verified: your sign-in can read this subscription.",
  chooseAws: "Choose the account and role to connect:",
  chooseAzure: "Choose the subscription to connect:",
  consentLink: "Grant admin consent to Rackwalk's app in your tenant",
  consentHint:
    "Where Entra ID asks for admin approval, an administrator of the tenant grants consent through this link.",
  quickCreateLink: "Create the RackwalkReader role with CloudFormation",
  externalIdLabel: "ExternalId",
  trustPolicyLabel: "Trust policy of the RackwalkReader role",
  readPolicyLabel: "Read policy of the RackwalkReader role",
  roleCommandLabel: "Give Rackwalk's app the Reader role on the subscription:",
  storedKeysRefused:
    "This Cloud_Connection holds a stored key, which this deployment no longer accepts. Change its Connection_Kind or delete the Cloud_Connection.",
} as const;

/** The text of what a draft's sign-in chose, as the panel shows and announces it. */
export function chosenText(selectionLabel: string): string {
  return `Chosen: ${selectionLabel}.`;
}

/** The admin consent link of the Rackwalk_Entra_App for the tenant, or for any organization. */
export function adminConsentLink(clientId: string, tenantId: string): string {
  const tenant = tenantId.trim() === "" ? "organizations" : tenantId.trim();
  return `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/adminconsent?client_id=${encodeURIComponent(clientId)}`;
}

/** The command that gives the Rackwalk_Entra_App the Reader role on the subscription. */
export function readerRoleCommand(clientId: string, subscriptionId: string): string {
  const subscription = subscriptionId.trim() === "" ? "<subscription-id>" : subscriptionId.trim();
  return `az role assignment create --assignee ${clientId} --role Reader --scope /subscriptions/${subscription}`;
}

/** The AWS account and role of a draft's `selectionLabel`, "<role> in AWS account <id>". */
function awsSelectionOf(label: string | undefined): AwsQuickConnectSelection | undefined {
  const match = label === undefined ? null : /^(.+) in AWS account (\d{12})$/.exec(label);
  return match?.[1] === undefined || match[2] === undefined
    ? undefined
    : { roleName: match[1], accountId: match[2] };
}

/** The state of the form's sign-in of one ConnectionDraft. */
interface SignInState {
  draftId: string;
  /** Whether the attempt is still open. */
  running: boolean;
  progress?: CloudSignInProgress;
  choosing?: boolean;
  choiceError?: string;
  /** Set once the sign-in completed. */
  completed?: boolean;
  selectionLabel?: string;
  failure?: string;
  adminConsentUrl?: string;
  blockedUrl?: string;
}

/** What the last action resulted in. */
type Outcome =
  | { kind: "saved"; name: string; authentication: AdminTestResult }
  | { kind: "tested"; name: string; authentication: AdminTestResult }
  | { kind: "deleted"; name: string }
  | { kind: "unchanged" }
  | { kind: "failed"; failure: AdminApiFailure };

type Busy = "save" | "test" | "delete" | "sign-in" | null;

/** Whether the form starts with the Connection_Kind (file header). */
function choosesKind(form: ConnectionForm): boolean {
  return (
    form.values.adapterType !== "simulated" &&
    (form.mode === "create" || form.initial.connectionKind !== undefined)
  );
}

/** What the draft's sign-in depends on, apart from the name; undefined without a sign-in. */
function draftKey(form: ConnectionForm): string | undefined {
  const request = draftRequest(form);
  return request === undefined ? undefined : JSON.stringify({ ...request, name: "" });
}

/** The form without its ConnectionDraft. */
function withoutDraft(form: ConnectionForm): ConnectionForm {
  const { draftId: _dropped, ...values } = form.values;
  return { ...form, values };
}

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
  if (view.connectionKind !== undefined) {
    rows.push(["Connection_Kind", CONNECTION_KIND_LABELS[view.connectionKind]]);
  }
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
  draftSignIn,
}: ConnectionsPanelProps): JSX.Element {
  const [connections, setConnections] = useState<ConnectionView[] | null>(null);
  const [listFailure, setListFailure] = useState<AdminApiFailure | null>(null);
  const [form, setForm] = useState<ConnectionForm | null>(null);
  const [issues, setIssues] = useState<FormIssue[]>([]);
  const [busy, setBusy] = useState<Busy>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [confirming, setConfirming] = useState<ConnectionId | null>(null);
  const [setup, setSetup] = useState<ConnectionSetupView | null>(null);
  const [setupFailure, setSetupFailure] = useState<AdminApiFailure | null>(null);
  const [signIn, setSignIn] = useState<SignInState | null>(null);
  /** The open attempt; a replaced or cancelled attempt's callbacks are ignored. */
  const attemptRef = useRef<{ token: number; cancel?: () => void } | null>(null);
  const tokenRef = useRef(0);

  const cancelSignIn = (): void => {
    const attempt = attemptRef.current;
    attemptRef.current = null;
    attempt?.cancel?.();
    setSignIn(null);
  };

  useEffect(
    () => () => {
      const attempt = attemptRef.current;
      attemptRef.current = null;
      attempt?.cancel?.();
    },
    [],
  );

  const needsSetup = form !== null && choosesKind(form);
  const setupLoading = useRef(false);
  const loadSetup = useCallback(async (): Promise<void> => {
    if (setupLoading.current) return;
    setupLoading.current = true;
    const result = await api.connectionSetup();
    setupLoading.current = false;
    if (result.ok) {
      setSetup(result.value);
      setSetupFailure(null);
    } else {
      setSetupFailure(result.failure);
    }
  }, [api]);

  useEffect(() => {
    if (needsSetup && setup === null && setupFailure === null) void loadSetup();
  }, [needsSetup, setup, setupFailure, loadSetup]);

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
    cancelSignIn();
    setForm(next);
    setIssues([]);
    setOutcome(null);
    setConfirming(null);
  };

  const closeForm = (): void => {
    cancelSignIn();
    setForm(null);
    setIssues([]);
  };

  /**
   * Sets the edited form. A change of the adapter type, the Connection_Kind, or what the draft's
   * sign-in used drops the sign-in and its ConnectionDraft (file header).
   */
  const editForm = (next: ConnectionForm): void => {
    const current = form;
    const replaced =
      current !== null &&
      (current.values.adapterType !== next.values.adapterType ||
        current.values.connectionKind !== next.values.connectionKind ||
        draftKey(current) !== draftKey(next));
    if (replaced && (signIn !== null || next.values.draftId !== undefined)) {
      cancelSignIn();
      setForm(withoutDraft(next));
      return;
    }
    setForm(next);
  };

  const chooseKind = (kind: ConnectionKind): void => {
    if (form === null || setup === null) return;
    editForm(withConnectionKind(form, kind, setup));
  };

  const onSignInOutcome = (draftId: string, result: DraftSignInOutcome): void => {
    switch (result.kind) {
      case "connected": {
        setForm((current) => (current === null ? current : withDraft(current, draftId)));
        setIssues((current) => current.filter((issue) => issue.field !== SIGN_IN_FIELD));
        setSignIn({
          draftId,
          running: false,
          completed: true,
          ...(result.selectionLabel === undefined ? {} : { selectionLabel: result.selectionLabel }),
        });
        announce(
          result.selectionLabel === undefined
            ? CONNECTIONS_PANEL_TEXTS.signedIn
            : `${CONNECTIONS_PANEL_TEXTS.signedIn} ${chosenText(result.selectionLabel)}`,
        );
        return;
      }
      case "failed":
        setSignIn({
          draftId,
          running: false,
          failure: result.reason,
          ...(result.adminConsentUrl === undefined
            ? {}
            : { adminConsentUrl: result.adminConsentUrl }),
        });
        announce(result.reason);
        return;
      case "window-closed":
      case "expired":
        setSignIn({ draftId, running: false, failure: result.reason });
        announce(result.reason);
        return;
      case "blocked":
        setSignIn({ draftId, running: false, blockedUrl: result.startUrl });
        announce(
          `${ACCOUNT_PANEL_TEXTS.blocked} Use the link to ${ACCOUNT_PANEL_TEXTS.openInNewTab.toLowerCase()}.`,
        );
        return;
      case "cancelled":
        setSignIn(null);
        return;
    }
  };

  const onSignInProgress = (progress: CloudSignInProgress, adapterType: CloudAdapterType): void => {
    setSignIn((current) => {
      if (current === null) return current;
      const { choosing: _c, choiceError: _e, ...rest } = current;
      return { ...rest, running: true, progress };
    });
    if (progress.stage === "approve") {
      const texts = approvalTexts(progress.userCode);
      announce(
        `${texts.waiting} ${ACCOUNT_PANEL_TEXTS.userCodeLabel} ${texts.userCode}. ${texts.instruction}`,
      );
    } else {
      announce(
        adapterType === "aws"
          ? CONNECTIONS_PANEL_TEXTS.chooseAws
          : CONNECTIONS_PANEL_TEXTS.chooseAzure,
      );
    }
  };

  /** Creates the ConnectionDraft and runs its sign-in (design choice 5). */
  const startSignIn = async (): Promise<void> => {
    if (form === null || busy !== null || draftSignIn === undefined) return;
    const found = draftIssues(form, simulationCounts);
    setIssues(found);
    if (found.length > 0) {
      setOutcome(null);
      announce(CONNECTIONS_PANEL_TEXTS.fixIssues);
      return;
    }
    const request = draftRequest(form);
    if (request === undefined) return;
    cancelSignIn();
    setForm(withoutDraft(form));
    setOutcome(null);
    setBusy("sign-in");
    const created = await api.createDraft(request);
    setBusy(null);
    if (!created.ok) {
      report({ kind: "failed", failure: created.failure });
      return;
    }
    const { draftId } = created.value;
    const token = ++tokenRef.current;
    const adapterType = form.values.adapterType;
    attemptRef.current = { token };
    setSignIn({ draftId, running: true });
    const attempt = draftSignIn.start(draftId, {
      onProgress: (progress) => {
        if (attemptRef.current?.token === token) onSignInProgress(progress, adapterType);
      },
      onOutcome: (result) => {
        if (attemptRef.current?.token !== token) return;
        attemptRef.current = null;
        onSignInOutcome(draftId, result);
      },
    });
    // A blocked popup settles inside `start`, which has already ended the attempt.
    if (attemptRef.current?.token === token) attemptRef.current.cancel = () => attempt.cancel();
  };

  /** Posts the choice of the `choose` stage. */
  const chooseSignIn = async (choiceId: string): Promise<void> => {
    const current = signIn;
    const progress = current?.progress;
    if (
      draftSignIn === undefined ||
      current === null ||
      progress?.stage !== "choose" ||
      current.choosing === true
    ) {
      return;
    }
    const { choiceError: _e, ...rest } = current;
    setSignIn({ ...rest, choosing: true });
    const result = await draftSignIn.choose(progress.pendingId, choiceId);
    if (result.kind === "submitted") return;
    const reason =
      result.kind === "session-ended" ? (ADMIN_STATUS_MESSAGES[401] ?? "") : result.reason;
    setSignIn((latest) =>
      latest === null || latest.progress !== progress
        ? latest
        : { ...latest, choosing: false, choiceError: reason },
    );
    announce(reason);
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
    closeForm();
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
          setup={setup}
          setupFailure={setupFailure}
          signIn={signIn}
          signInAvailable={draftSignIn !== undefined}
          onForm={editForm}
          onKind={chooseKind}
          onRetrySetup={() => {
            setSetupFailure(null);
            void loadSetup();
          }}
          onSignIn={() => void startSignIn()}
          onChoose={(choiceId) => void chooseSignIn(choiceId)}
          onSave={() => void save()}
          onTest={() => void testForm()}
          onCancel={closeForm}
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
                {view.storedKeysRefused === true ? (
                  <p style={ERROR_STYLE}>{T.storedKeysRefused}</p>
                ) : null}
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
  setup: ConnectionSetupView | null;
  setupFailure: AdminApiFailure | null;
  signIn: SignInState | null;
  signInAvailable: boolean;
  onForm: (form: ConnectionForm) => void;
  onKind: (kind: ConnectionKind) => void;
  onRetrySetup: () => void;
  onSignIn: () => void;
  onChoose: (choiceId: string) => void;
  onSave: () => void;
  onTest: () => void;
  onCancel: () => void;
}

const LINK_STYLE: CSSProperties = { ...textStyle("panel-text"), textDecoration: "underline" };
const PRE_STYLE: CSSProperties = {
  ...textStyle("panel-text"),
  whiteSpace: "pre-wrap",
  wordBreak: "break-all",
  margin: "2px 0 6px",
  fontFamily: "monospace",
};

/** The kind choice of an AWS or Azure form (design choice 16). */
function KindChoice(props: {
  form: ConnectionForm;
  setup: ConnectionSetupView | null;
  setupFailure: AdminApiFailure | null;
  issue: string | undefined;
  onKind: (kind: ConnectionKind) => void;
  onRetry: () => void;
}): JSX.Element {
  const T = CONNECTIONS_PANEL_TEXTS;
  const { form, setup } = props;
  const v = form.values;
  if (setup === null) {
    return props.setupFailure === null ? (
      <p style={MUTED_STYLE}>{T.kindLoading}</p>
    ) : (
      <div>
        <p style={ERROR_STYLE}>{props.setupFailure.message}</p>
        <button type="button" style={BUTTON_STYLE} onClick={props.onRetry}>
          {T.retry}
        </button>
      </div>
    );
  }
  const kinds = offeredKinds(v.adapterType, setup);
  // A saved kind that the deployment no longer offers stays shown, so the choice reflects it.
  const saved = form.initial.connectionKind;
  if (saved !== undefined && !kinds.includes(saved)) kinds.push(saved);
  if (kinds.length === 0) return <p style={ERROR_STYLE}>{T.kindNone}</p>;
  const issueId = `${domId(CONNECTION_KIND_FIELD)}-issue`;
  return (
    <fieldset
      style={FIELDSET_STYLE}
      {...(props.issue === undefined ? {} : { "aria-describedby": issueId })}
    >
      <legend style={LEGEND_STYLE}>{T.kindLegend}</legend>
      {kinds.map((kind) => {
        const id = domId(`${CONNECTION_KIND_FIELD}-${kind}`);
        return (
          <div key={kind} style={FIELD_STYLE}>
            <input
              id={id}
              type="radio"
              name={domId(CONNECTION_KIND_FIELD)}
              value={kind}
              checked={v.connectionKind === kind}
              onChange={() => props.onKind(kind)}
            />{" "}
            <label for={id} style={textStyle("panel-text")}>
              {CONNECTION_KIND_LABELS[kind]}
            </label>
          </div>
        );
      })}
      {props.issue === undefined ? null : (
        <p id={issueId} style={ERROR_STYLE}>
          {props.issue}
        </p>
      )}
    </fieldset>
  );
}

/** The setup texts of AWS Always_On: the ExternalId, the link, and the two policies. */
function AwsAlwaysOnSetup({ setup }: { setup: ConnectionSetupView }): JSX.Element | null {
  const T = CONNECTIONS_PANEL_TEXTS;
  const alwaysOn = setup.aws.alwaysOn;
  if (alwaysOn === null) return null;
  return (
    <div>
      <p style={textStyle("panel-text")}>
        {`${T.externalIdLabel}: `}
        <code>{alwaysOn.externalId}</code>
      </p>
      <p style={MUTED_STYLE}>
        <a href={alwaysOn.quickCreateLink} target="_blank" rel="noreferrer" style={LINK_STYLE}>
          {T.quickCreateLink}
        </a>
      </p>
      <p style={textStyle("panel-text")}>{T.trustPolicyLabel}</p>
      <pre style={PRE_STYLE}>{alwaysOn.trustPolicy}</pre>
      <p style={textStyle("panel-text")}>{T.readPolicyLabel}</p>
      <pre style={PRE_STYLE}>{alwaysOn.readPolicy}</pre>
    </div>
  );
}

/** The setup texts of Azure: the admin consent link and, for Always_On, the role command. */
function AzureSetup(props: {
  form: ConnectionForm;
  setup: ConnectionSetupView;
}): JSX.Element | null {
  const T = CONNECTIONS_PANEL_TEXTS;
  const app = props.setup.azure.entraApp;
  if (app === null) return null;
  const v = props.form.values;
  const alwaysOn = v.connectionKind === "always-on";
  const tenant = alwaysOn ? (v.credentials.tenantId ?? "") : "";
  return (
    <div>
      <p style={MUTED_STYLE}>
        <a
          href={adminConsentLink(app.clientId, tenant)}
          target="_blank"
          rel="noreferrer"
          style={LINK_STYLE}
        >
          {T.consentLink}
        </a>
      </p>
      <p style={MUTED_STYLE}>{T.consentHint}</p>
      {alwaysOn ? (
        <>
          <p style={textStyle("panel-text")}>{T.roleCommandLabel}</p>
          <pre style={PRE_STYLE}>
            {readerRoleCommand(app.clientId, v.credentials.subscriptionId ?? "")}
          </pre>
        </>
      ) : null}
    </div>
  );
}

/** The sign-in control of Quick_Connect and Azure Always_On, and its progress. */
function SignInSection(props: {
  form: ConnectionForm;
  fields: KindFieldSpecs;
  signIn: SignInState | null;
  available: boolean;
  busy: Busy;
  issue: string | undefined;
  onSignIn: () => void;
  onChoose: (choiceId: string) => void;
}): JSX.Element {
  const T = CONNECTIONS_PANEL_TEXTS;
  const { signIn, busy } = props;
  const progress = signIn?.progress;
  const running = signIn?.running === true;
  const disabled = !props.available || busy !== null || running;
  const label = props.fields.signIn === "verify" ? T.verify : T.signIn;
  const issueId = `${domId(SIGN_IN_FIELD)}-issue`;
  return (
    <div style={FIELD_STYLE}>
      <button
        id={domId(SIGN_IN_FIELD)}
        type="button"
        style={BUTTON_STYLE}
        disabled={disabled}
        {...(props.issue === undefined ? {} : { "aria-describedby": issueId })}
        onClick={props.onSignIn}
      >
        {busy === "sign-in" ? T.signingIn : label}
      </button>
      {props.available ? null : <p style={MUTED_STYLE}>{T.signInUnavailable}</p>}
      {props.issue === undefined ? null : (
        <p id={issueId} style={ERROR_STYLE}>
          {props.issue}
        </p>
      )}
      {running && progress === undefined ? <p style={MUTED_STYLE}>{T.signInWaiting}</p> : null}
      {running && progress?.stage === "approve"
        ? (() => {
            const texts = approvalTexts(progress.userCode);
            return (
              <div>
                <p style={MUTED_STYLE}>{texts.waiting}</p>
                <p style={textStyle("panel-text")}>
                  {`${ACCOUNT_PANEL_TEXTS.userCodeLabel} `}
                  <code>{texts.userCode}</code>
                </p>
                <p style={NOTICE_STYLE}>{texts.instruction}</p>
              </div>
            );
          })()
        : null}
      {running && progress?.stage === "choose" ? (
        <fieldset style={FIELDSET_STYLE}>
          <legend style={LEGEND_STYLE}>
            {props.form.values.adapterType === "aws" ? T.chooseAws : T.chooseAzure}
          </legend>
          {progress.choices.map((choice) => (
            <div key={choice.id} style={FIELD_STYLE}>
              <button
                type="button"
                style={BUTTON_STYLE}
                disabled={signIn?.choosing === true}
                onClick={() => props.onChoose(choice.id)}
              >
                {choice.label}
              </button>
            </div>
          ))}
          {signIn?.choosing === true ? (
            <p style={MUTED_STYLE}>{ACCOUNT_PANEL_TEXTS.choosing}</p>
          ) : null}
          {signIn?.choiceError === undefined ? null : (
            <p style={ERROR_STYLE}>{signIn.choiceError}</p>
          )}
        </fieldset>
      ) : null}
      {signIn?.completed === true ? (
        <div>
          <p style={MUTED_STYLE}>{props.fields.signIn === "verify" ? T.verified : T.signedIn}</p>
          {signIn.selectionLabel === undefined ? null : (
            <p style={textStyle("panel-text")}>{chosenText(signIn.selectionLabel)}</p>
          )}
        </div>
      ) : null}
      {signIn?.failure === undefined ? null : <p style={ERROR_STYLE}>{signIn.failure}</p>}
      {signIn?.adminConsentUrl === undefined ? null : (
        <p style={MUTED_STYLE}>
          <a href={signIn.adminConsentUrl} target="_blank" rel="noreferrer" style={LINK_STYLE}>
            {T.consentLink}
          </a>
        </p>
      )}
      {signIn?.blockedUrl === undefined ? null : (
        <p style={MUTED_STYLE}>
          {`${ACCOUNT_PANEL_TEXTS.blocked} `}
          <a href={signIn.blockedUrl} target="_blank" rel="noreferrer" style={LINK_STYLE}>
            {ACCOUNT_PANEL_TEXTS.openInNewTab}
          </a>
        </p>
      )}
    </div>
  );
}

function ConnectionFormView(props: ConnectionFormViewProps): JSX.Element {
  const T = CONNECTIONS_PANEL_TEXTS;
  const { form, issues, busy } = props;
  const v = form.values;
  const kindMode = choosesKind(form);
  const kind = v.connectionKind;
  const setup = form.setup ?? props.setup ?? undefined;
  const fields = kindFieldSpecs(v.adapterType, kind, setup);
  const issueOf = (field: string): string | undefined =>
    issues.find((issue) => issue.field === field)?.message;
  // The fields of the kind follow only once a kind is chosen (file header).
  const showFields = !kindMode || kind !== undefined;
  const showSignIn =
    showFields && fields.signIn !== null && (fields.signIn === "verify" || form.mode === "create");
  const signInMissing =
    showSignIn &&
    formIssues(form, props.simulationCounts).some((issue) => issue.field === SIGN_IN_FIELD);
  const offersTest =
    kind === undefined ||
    kind === "stored-key" ||
    (v.adapterType === "aws" && kind === "always-on");
  const notice = whoSeesText(
    v.adapterType,
    kind,
    v.adapterType === "aws" && kind === "quick-connect"
      ? awsSelectionOf(props.signIn?.selectionLabel)
      : undefined,
  );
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
      {showFields ? <p style={NOTICE_STYLE}>{notice}</p> : null}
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

      {kindMode ? (
        <KindChoice
          form={form}
          setup={props.setup}
          setupFailure={props.setupFailure}
          issue={issueOf(CONNECTION_KIND_FIELD)}
          onKind={props.onKind}
          onRetry={props.onRetrySetup}
        />
      ) : null}
      {showFields ? null : <p style={MUTED_STYLE}>{T.kindChoose}</p>}

      {showFields ? (
        <>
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

          {setup !== undefined && v.adapterType === "aws" && kind === "always-on" ? (
            <AwsAlwaysOnSetup setup={setup} />
          ) : null}
          {setup !== undefined &&
          v.adapterType === "azure" &&
          (kind === "quick-connect" || kind === "always-on") ? (
            <AzureSetup form={form} setup={setup} />
          ) : null}

          {fields.credentials.length === 0 ? null : (
            <fieldset style={FIELDSET_STYLE}>
              <legend style={LEGEND_STYLE}>
                {v.adapterType === "azure" && kind === "always-on"
                  ? "Tenant and subscription"
                  : "Read credentials"}
              </legend>
              {credentialsIssue === undefined ? null : (
                <p style={ERROR_STYLE}>{credentialsIssue}</p>
              )}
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

          {showSignIn ? (
            <SignInSection
              form={form}
              fields={fields}
              signIn={props.signIn}
              available={props.signInAvailable}
              busy={busy}
              issue={issueOf(SIGN_IN_FIELD)}
              onSignIn={props.onSignIn}
              onChoose={props.onChoose}
            />
          ) : null}

          {v.adapterType === "simulated" ? (
            <fieldset style={FIELDSET_STYLE}>
              <legend style={LEGEND_STYLE}>Simulated_Adapter settings</legend>
              <div style={FIELD_STYLE}>
                <label style={textStyle("panel-text")}>
                  <input
                    type="checkbox"
                    checked={v.sim.hideHosts}
                    onChange={(event) =>
                      props.onForm(setHideHosts(form, event.currentTarget.checked))
                    }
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
                          onInput={(value) =>
                            props.onForm(setCount(form, extension, decl.name, value))
                          }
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
        </>
      ) : null}

      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginTop: "6px" }}>
        {showFields ? (
          <button
            type="submit"
            style={BUTTON_STYLE}
            aria-disabled={busy !== null}
            disabled={signInMissing}
          >
            {busy === "save" ? T.saving : T.save}
          </button>
        ) : null}
        {showFields && offersTest ? (
          <button
            type="button"
            style={BUTTON_STYLE}
            aria-disabled={busy !== null}
            onClick={props.onTest}
          >
            {busy === "test" ? T.testing : T.test}
          </button>
        ) : null}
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
