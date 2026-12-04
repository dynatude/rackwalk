// The pure form model of Cloud_Connection management (administration tasks.md, task 14.2;
// design choices 4 and 18; Req 1.1, 1.2, 1.3, 1.12, 1.19).
//
// A form holds every value as the Administrator types it: text for each field, a flag for the
// hide-Hosts setting. `ADAPTER_FIELDS` names the endpoint, read credentials, and Cloud_Sign_In
// fields of each adapter type as design choice 18 fixes them, and `SIM_NUMBER_FIELDS` the
// Simulated_Adapter settings with the ranges of the shared glossary (`CORE_SETTING_RANGES`). The
// simulation counts of each enabled Extension come from the caller, with the range and default
// that each simulation definition declares; a blank count takes the declared default.
//
// `saveRequest` builds the body of a create, change, or test request. A create sends every value
// given. A change sends only what differs from the Cloud_Connection as loaded (Req 1.3): a blank
// credential or Cloud_Sign_In secret is left out, so the stored one is kept, and the
// Simulated_Adapter settings, which the request schema takes whole, are sent whole when any of
// them changed. The same body tests unsaved changes (Req 1.5).
//
// `formIssues` flags what the backend would reject before the request is sent: a required field
// left empty, a value outside its range, with the setting and the range (Req 1.12), and an
// Activity_Interval that is neither 0 nor within the range of the adapter type (hall-polish
// Req 26.2). The backend still checks every request. A secret value never appears in an issue.
//
// The Connection_Kind (keyless-connections design choice 16; Req 2.5, 2.9, 2.22): an AWS or Azure
// form starts with the kind, chosen among `offeredKinds(adapterType, setup)` from the
// `ConnectionSetupView`. `kindFieldSpecs` gives the fields of each kind, `whoSeesText` the
// statement of what every signed-in User sees, and `formIssues` the issues of each kind: a
// Quick_Connect create and an Azure Always_On create or change of its tenant or subscription
// need a completed sign-in (`draftId`), an AWS Always_On needs a `roleArn` that is an IAM role
// ARN, and a Stored_Key form is refused where the deployment refuses stored keys. A form without
// a Connection_Kind, which every simulated form and every form of before is, keeps the fields,
// issues, and requests of before.
import {
  ACTIVITY_INTERVAL_DEFAULT_SECONDS,
  type AdminConnectionRequestBody,
  activityIntervalAllowed,
  activityIntervalMessage,
  activityIntervalRangeOf,
  type CloudAdapterType,
  CORE_SETTING_RANGES,
  type ConnectionId,
  type ConnectionKind,
  type ConnectionSetupView,
  type ConnectionView,
  type SettingRange,
  SIMULATION_SEED_RANGE,
  type SimulationCountDecl,
  settingRangeMessage,
  settingRangeText,
} from "@rackwalk/contract";
import type { ConnectionDraftRequest } from "./admin-api.js";

// ---------------------------------------------------------------------------------------------
// Fields per adapter type (design choice 18)
// ---------------------------------------------------------------------------------------------

/** One text field of an adapter type. */
export interface TextFieldSpec {
  /** The setting name in the request body. */
  name: string;
  label: string;
  /** Whether the field holds a secret, typed in a password field and never shown. */
  secret: boolean;
  /** Whether a Cloud_Connection of the adapter type needs the field (design choice 18). */
  required: boolean;
  hint?: string;
}

/** The endpoint, credentials, and Cloud_Sign_In fields of one adapter type. */
export interface AdapterFieldSpecs {
  label: string;
  /** The endpoint field, or null where the adapter type takes no endpoint (AWS). */
  endpoint: { label: string; hint: string; url: boolean } | null;
  credentials: readonly TextFieldSpec[];
  signInOptions: readonly TextFieldSpec[];
  signInSecrets: readonly TextFieldSpec[];
}

const AWS_ACCESS_KEY = ["accessKeyId", "secretAccessKey", "sessionToken"] as const;

/** The fields of each adapter type (design choice 18). */
export const ADAPTER_FIELDS: Readonly<Record<CloudAdapterType, AdapterFieldSpecs>> = {
  simulated: {
    label: "Simulated_Adapter",
    endpoint: {
      label: "Endpoint",
      hint: "Optional. The Simulated_Adapter contacts no endpoint.",
      url: false,
    },
    credentials: [],
    signInOptions: [],
    signInSecrets: [],
  },
  aws: {
    label: "AWS",
    endpoint: null,
    credentials: [
      {
        name: "accessKeyId",
        label: "Access key ID",
        secret: true,
        required: false,
        hint: "An IAM access key, or a roleArn below, not both.",
      },
      { name: "secretAccessKey", label: "Secret access key", secret: true, required: false },
      { name: "sessionToken", label: "Session token (optional)", secret: true, required: false },
      { name: "roleArn", label: "Role ARN to assume", secret: true, required: false },
    ],
    signInOptions: [
      { name: "region", label: "IAM Identity Center Region", secret: false, required: true },
      {
        name: "issuerUrl",
        label: "IAM Identity Center start URL",
        secret: false,
        required: true,
      },
      { name: "accountId", label: "AWS account ID", secret: false, required: true },
    ],
    signInSecrets: [
      {
        name: "clientSecret",
        label: "Cloud_Sign_In client secret (optional)",
        secret: true,
        required: false,
      },
    ],
  },
  azure: {
    label: "Azure",
    endpoint: {
      label: "Endpoint",
      hint: "Optional. Set only for a sovereign cloud; the public endpoint applies otherwise.",
      url: true,
    },
    credentials: [
      { name: "tenantId", label: "Tenant ID", secret: true, required: true },
      { name: "clientId", label: "Client ID", secret: true, required: true },
      { name: "clientSecret", label: "Client secret", secret: true, required: true },
      { name: "subscriptionId", label: "Subscription ID", secret: true, required: true },
    ],
    signInOptions: [
      { name: "tenantId", label: "Cloud_Sign_In tenant ID", secret: false, required: true },
      { name: "clientId", label: "Cloud_Sign_In client ID", secret: false, required: true },
    ],
    signInSecrets: [
      {
        name: "clientSecret",
        label: "Cloud_Sign_In client secret (optional)",
        secret: true,
        required: false,
      },
    ],
  },
};

/** The adapter types in the order the form offers them. */
export const ADAPTER_TYPES: readonly CloudAdapterType[] = ["simulated", "aws", "azure"];

// ---------------------------------------------------------------------------------------------
// Connection_Kinds (keyless-connections design choice 16)
// ---------------------------------------------------------------------------------------------

/** The display name of each Connection_Kind. */
export const CONNECTION_KIND_LABELS: Readonly<Record<ConnectionKind, string>> = {
  "quick-connect": "Quick_Connect",
  "always-on": "Always_On",
  "stored-key": "Stored_Key",
};

/**
 * The Connection_Kinds that the deployment offers for the adapter type, in the order the form
 * shows them (Req 2.5, 2.22): AWS Quick_Connect always, AWS Always_On only where `aws.alwaysOn` is
 * set, Azure Quick_Connect and Always_On only where `azure.entraApp` is set, and Stored_Key only
 * where `storedKeysAllowed`. None for the Simulated_Adapter. Pure.
 */
export function offeredKinds(
  adapterType: CloudAdapterType,
  setup: ConnectionSetupView,
): ConnectionKind[] {
  if (adapterType === "simulated") return [];
  const kinds: ConnectionKind[] = [];
  if (adapterType === "aws") {
    kinds.push("quick-connect");
    if (setup.aws.alwaysOn !== null) kinds.push("always-on");
  } else if (setup.azure.entraApp !== null) {
    kinds.push("quick-connect", "always-on");
  }
  if (setup.storedKeysAllowed) kinds.push("stored-key");
  return kinds;
}

/** What a sign-in of the Connection_Kind chose: the AWS account and role of Quick_Connect. */
export interface AwsQuickConnectSelection {
  accountId: string;
  roleName: string;
}

/** The statement of a Stored_Key Cloud_Connection, as administration decisions item 45 gives it. */
export const STORED_KEY_WHO_SEES =
  "Every signed-in User sees everything that the credentials of this Cloud_Connection can read.";

/**
 * What every signed-in User sees through a Cloud_Connection of the kind (Req 2.9; design choice
 * 16). The AWS Quick_Connect text names the role and account once the sign-in chose them, and
 * the ones to be chosen before. A form without a Connection_Kind shows the Stored_Key text. Pure.
 */
export function whoSeesText(
  adapterType: CloudAdapterType,
  kind: ConnectionKind | undefined,
  selection?: AwsQuickConnectSelection,
): string {
  if (adapterType === "simulated" || kind === undefined || kind === "stored-key") {
    return STORED_KEY_WHO_SEES;
  }
  if (kind === "quick-connect") {
    if (adapterType === "azure") {
      return "Every signed-in User sees everything that a reader of the whole subscription can read, and only while such a User is connected.";
    }
    const where =
      selection === undefined
        ? "the role you choose can read in the AWS account you choose"
        : `the role ${selection.roleName} can read in AWS account ${selection.accountId}`;
    return `Every signed-in User sees everything that ${where}, and only while a User who holds that role is connected.`;
  }
  return adapterType === "aws"
    ? "Every signed-in User sees everything that the role RackwalkReader can read, at all times."
    : "Every signed-in User sees everything that Rackwalk's app can read with the Reader role on the subscription, at all times.";
}

/**
 * The sign-in that a Connection_Kind needs before it can be saved (design choice 5): `setup` for
 * Quick_Connect, which chooses the account and role or the subscription; `verify` for Azure
 * Always_On, which checks that the Administrator can read the subscription; `null` otherwise.
 */
export type KindSignIn = "setup" | "verify" | null;

/** The fields of one adapter type and Connection_Kind, and the sign-in it needs. */
export interface KindFieldSpecs extends AdapterFieldSpecs {
  signIn: KindSignIn;
}

const AWS_ROLE_ARN_FIELD: TextFieldSpec = {
  name: "roleArn",
  label: "Role ARN of the RackwalkReader role",
  secret: false,
  required: true,
  hint: "The RoleArn output of the Rackwalk stack.",
};

/** An IAM role ARN, as the backend checks a `roleArn` (design choice 10). */
const IAM_ROLE_ARN = /^arn:aws[a-z-]*:iam::\d{12}:role\/.+$/;

/**
 * The fields of the adapter type and Connection_Kind (design choices 3, 13, and 16). Without a
 * Connection_Kind, or for the Simulated_Adapter, they are the fields of before. Pure.
 *
 * - AWS Quick_Connect: the IAM Identity Center Region and start URL, which the sign-in needs; the
 *   account and role come from the sign-in.
 * - AWS Always_On: the `roleArn` of the stack, and the Cloud_Sign_In options of before.
 * - Azure Quick_Connect: nothing; the tenant and subscription come from the sign-in.
 * - Azure Always_On: the tenant and subscription, which also give the Cloud_Sign_In tenant.
 * - Stored_Key: the fields of before, except that the Rackwalk_Entra_App, where the deployment
 *   names one, gives the Azure Cloud_Sign_In client (design choice 13).
 */
export function kindFieldSpecs(
  adapterType: CloudAdapterType,
  kind: ConnectionKind | undefined,
  setup?: ConnectionSetupView,
): KindFieldSpecs {
  const base = ADAPTER_FIELDS[adapterType];
  if (adapterType === "simulated" || kind === undefined) return { ...base, signIn: null };
  const options = (names: readonly string[]) =>
    base.signInOptions.filter((spec) => names.includes(spec.name));
  if (adapterType === "aws") {
    switch (kind) {
      case "quick-connect":
        return {
          ...base,
          credentials: [],
          signInOptions: options(["region", "issuerUrl"]),
          signInSecrets: [],
          signIn: "setup",
        };
      case "always-on":
        return { ...base, credentials: [AWS_ROLE_ARN_FIELD], signIn: null };
      case "stored-key":
        return { ...base, signIn: null };
    }
  }
  switch (kind) {
    case "quick-connect":
      return { ...base, credentials: [], signInOptions: [], signInSecrets: [], signIn: "setup" };
    case "always-on":
      return {
        ...base,
        credentials: [
          { name: "tenantId", label: "Tenant ID", secret: false, required: true },
          { name: "subscriptionId", label: "Subscription ID", secret: false, required: true },
        ],
        signInOptions: [],
        signInSecrets: [],
        signIn: "verify",
      };
    case "stored-key":
      return setup?.azure.entraApp != null
        ? { ...base, signInOptions: options(["tenantId"]), signInSecrets: [], signIn: null }
        : { ...base, signIn: null };
  }
}

// ---------------------------------------------------------------------------------------------
// Simulated_Adapter settings (Req 1.2, 1.12)
// ---------------------------------------------------------------------------------------------

/** The numeric Simulated_Adapter settings of the form, in the units of the request. */
export type SimNumberKey =
  | "seed"
  | "regionCount"
  | "availabilityZonesPerRegion"
  | "hostsPerAvailabilityZone"
  | "vmsPerAvailabilityZone"
  | "migrationRate"
  | "faultRate"
  | "faultDurationSeconds"
  | "readFailurePercentage"
  | "rateLimitRate"
  | "authenticationFailureStartSeconds"
  | "authenticationFailureLengthSeconds"
  | "operationDelaySeconds"
  | "operationFailurePercentage";

/** One numeric Simulated_Adapter setting. */
export interface SimNumberSpec {
  key: SimNumberKey;
  label: string;
  /** The allowed range; absent for a count, a whole number of 0 or more. */
  range?: SettingRange;
  /** Whether a value is needed; an optional setting left blank stays unset. */
  required: boolean;
}

const R = CORE_SETTING_RANGES;

/** The numeric Simulated_Adapter settings, each with its glossary range. */
export const SIM_NUMBER_FIELDS: readonly SimNumberSpec[] = [
  { key: "regionCount", label: "Regions", required: true },
  { key: "availabilityZonesPerRegion", label: "Availability_Zones per Region", required: true },
  { key: "hostsPerAvailabilityZone", label: "Hosts per Availability_Zone", required: true },
  { key: "vmsPerAvailabilityZone", label: "VMs per Availability_Zone", required: true },
  { key: "seed", label: "Random seed", range: SIMULATION_SEED_RANGE, required: false },
  { key: "migrationRate", label: "Migration_Rate", range: R.migrationRate, required: false },
  { key: "faultRate", label: "Fault_Rate", range: R.faultRate, required: false },
  {
    key: "faultDurationSeconds",
    label: "Fault_Duration",
    range: R.faultDuration,
    required: false,
  },
  {
    key: "readFailurePercentage",
    label: "Read_Failure_Percentage",
    range: R.readFailurePercentage,
    required: false,
  },
  { key: "rateLimitRate", label: "Rate_Limit_Rate", range: R.rateLimitRate, required: false },
  {
    key: "authenticationFailureStartSeconds",
    label: "Authentication_Failure_Period start",
    range: R.authenticationFailurePeriodStart,
    required: false,
  },
  {
    key: "authenticationFailureLengthSeconds",
    label: "Authentication_Failure_Period length",
    range: R.authenticationFailurePeriodLength,
    required: false,
  },
  {
    key: "operationDelaySeconds",
    label: "Operation_Delay",
    range: R.operationDelay,
    required: false,
  },
  {
    key: "operationFailurePercentage",
    label: "Operation_Failure_Percentage",
    range: R.operationFailurePercentage,
    required: false,
  },
];

const COUNT_SUBJECTS: Partial<Record<SimNumberKey, string>> = {
  regionCount: "The count of Regions per Cloud_Connection",
  availabilityZonesPerRegion: "The count of Availability_Zones per Region",
  hostsPerAvailabilityZone: "The count of Hosts per Availability_Zone",
  vmsPerAvailabilityZone: "The count of VMs per Availability_Zone",
};

/** The label of a numeric setting with its range, such as `Fault_Rate, from 0 to 1,000 per minute`. */
export function simFieldLabel(spec: SimNumberSpec): string {
  if (spec.range === undefined) return `${spec.label}, 0 or more`;
  const optional = spec.required ? "" : ", optional";
  return `${spec.label}, ${settingRangeText(spec.range)}${optional}`;
}

/**
 * The label of the Activity_Interval field of an adapter type, with its values and default
 * (hall-polish Req 26.1, 26.2), such as `Activity_Interval, 0 (off) or from 10 to 3,600 seconds,
 * default 60`.
 */
export function activityIntervalLabel(adapterType: CloudAdapterType): string {
  const range = activityIntervalRangeOf(adapterType);
  const fallback =
    adapterType === "simulated"
      ? ACTIVITY_INTERVAL_DEFAULT_SECONDS.simulated
      : ACTIVITY_INTERVAL_DEFAULT_SECONDS.production;
  return `${range.setting}, 0 (off) or ${settingRangeText(range)}, default ${fallback}`;
}

/** The simulation counts that one enabled Extension's simulation definition declares (Req 1.2). */
export interface ExtensionSimulationCounts {
  /** The Extension's name, as `extensionCounts` keys it. */
  extension: string;
  counts: readonly SimulationCountDecl[];
}

/** The label of a declared simulation count, with its range and default. */
export function countFieldLabel(extension: string, decl: SimulationCountDecl): string {
  return `${extension}: ${decl.name}, from ${decl.min} to ${decl.max}, default ${decl.default}`;
}

// ---------------------------------------------------------------------------------------------
// Form values
// ---------------------------------------------------------------------------------------------

/** The Simulated_Adapter values as typed. */
export interface SimFormValues {
  numbers: Readonly<Record<SimNumberKey, string>>;
  hideHosts: boolean;
  /** The Identity_Provider groups permitted to run Operations, one per line. */
  operationPermittedGroups: string;
  /** Each simulation count by Extension name and count name; blank takes the declared default. */
  extensionCounts: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

/** Every value of the form as typed. */
export interface ConnectionFormValues {
  adapterType: CloudAdapterType;
  name: string;
  endpoint: string;
  /** The read credentials by setting name; blank keeps a stored one. */
  credentials: Readonly<Record<string, string>>;
  signInOptions: Readonly<Record<string, string>>;
  /** The Cloud_Sign_In secrets by setting name; blank keeps a stored one. */
  signInSecrets: Readonly<Record<string, string>>;
  sim: SimFormValues;
  /**
   * The Activity_Interval in seconds, of every adapter type (hall-polish Req 26.1): a simulated
   * one goes into the Simulated_Adapter settings, an AWS or Azure one beside them. Blank takes the
   * default on a create and keeps the stored value on a change of an AWS or Azure one.
   */
  activityIntervalSeconds: string;
  /** The types of resources to leave out, one per line (Req 1.19). */
  excludedResourceTypes: string;
  /**
   * The Connection_Kind of an AWS or Azure form (keyless-connections design choice 16). Absent
   * for a simulated form and for a form whose kind is not chosen; the form then works as before.
   */
  connectionKind?: ConnectionKind;
  /** The ConnectionDraft whose completed sign-in the request names (design choice 5). */
  draftId?: string;
}

/** A create form, or a change form of one saved Cloud_Connection. */
export interface ConnectionForm {
  mode: "create" | "change";
  /** The Cloud_Connection that a change form changes. */
  id?: ConnectionId;
  /** The setup of the deployment, given with the Connection_Kind (design choice 16). */
  setup?: ConnectionSetupView;
  /** The values as loaded, against which a change is computed (Req 1.3). */
  initial: ConnectionFormValues;
  values: ConnectionFormValues;
  /** The names of the credentials and Cloud_Sign_In secrets that hold a stored value. */
  storedCredentials: readonly string[];
  storedSecrets: readonly string[];
}

/** One problem of the form: the field id and a message that holds no secret value. */
export interface FormIssue {
  field: string;
  message: string;
}

/** The ids of the form's text fields. */
export type TextFieldId =
  | "name"
  | "endpoint"
  | "excludedResourceTypes"
  | "operationPermittedGroups"
  | "activityIntervalSeconds"
  | `credential.${string}`
  | `signInOption.${string}`
  | `signInSecret.${string}`
  | `sim.${SimNumberKey}`;

/** The id of a simulation count field. */
export function countFieldId(extension: string, count: string): string {
  return `count.${extension}.${count}`;
}

/** The id of the credentials as a whole, for an issue that concerns no single credential. */
export const CREDENTIALS_FIELD = "credentials";

const NEW_SIM_NUMBERS: Readonly<Record<SimNumberKey, string>> = {
  seed: "",
  regionCount: "1",
  availabilityZonesPerRegion: "2",
  hostsPerAvailabilityZone: "4",
  vmsPerAvailabilityZone: "20",
  migrationRate: "",
  faultRate: "",
  faultDurationSeconds: "",
  readFailurePercentage: "",
  rateLimitRate: "",
  authenticationFailureStartSeconds: "",
  authenticationFailureLengthSeconds: "",
  operationDelaySeconds: "",
  operationFailurePercentage: "",
};

function blanks(specs: readonly TextFieldSpec[]): Record<string, string> {
  return Object.fromEntries(specs.map((spec) => [spec.name, ""]));
}

function countValues(
  declared: readonly ExtensionSimulationCounts[],
  stored: Readonly<Record<string, Readonly<Record<string, number>>>> = {},
): Record<string, Record<string, string>> {
  const values: Record<string, Record<string, string>> = {};
  for (const [extension, counts] of Object.entries(stored)) {
    values[extension] = Object.fromEntries(
      Object.entries(counts).map(([name, count]) => [name, String(count)]),
    );
  }
  for (const { extension, counts } of declared) {
    const own = values[extension] ?? {};
    values[extension] = own;
    for (const decl of counts) own[decl.name] ??= "";
  }
  return values;
}

function emptyValues(
  adapterType: CloudAdapterType,
  declared: readonly ExtensionSimulationCounts[],
): ConnectionFormValues {
  const fields = ADAPTER_FIELDS[adapterType];
  return {
    adapterType,
    name: "",
    endpoint: "",
    credentials: blanks(fields.credentials),
    signInOptions: blanks(fields.signInOptions),
    signInSecrets: blanks(fields.signInSecrets),
    sim: {
      numbers: NEW_SIM_NUMBERS,
      hideHosts: false,
      operationPermittedGroups: "",
      extensionCounts: countValues(declared),
    },
    activityIntervalSeconds: "",
    excludedResourceTypes: "",
  };
}

/** A create form for the adapter type. */
export function newConnectionForm(
  adapterType: CloudAdapterType,
  declared: readonly ExtensionSimulationCounts[],
): ConnectionForm {
  const values = emptyValues(adapterType, declared);
  return {
    mode: "create",
    initial: values,
    values,
    storedCredentials: [],
    storedSecrets: [],
  };
}

/** A create form switched to another adapter type, keeping the name and the excluded types. */
export function withAdapterType(
  form: ConnectionForm,
  adapterType: CloudAdapterType,
  declared: readonly ExtensionSimulationCounts[],
): ConnectionForm {
  if (form.mode !== "create" || form.values.adapterType === adapterType) return form;
  const values: ConnectionFormValues = {
    ...emptyValues(adapterType, declared),
    name: form.values.name,
    excludedResourceTypes: form.values.excludedResourceTypes,
  };
  return { ...form, values };
}

function numberText(value: number | undefined, scale = 1): string {
  return value === undefined ? "" : String(value / scale);
}

/** A change form of a saved Cloud_Connection, from its view; no secret value is filled in. */
export function changeConnectionForm(
  view: ConnectionView,
  declared: readonly ExtensionSimulationCounts[],
): ConnectionForm {
  const fields = ADAPTER_FIELDS[view.adapterType];
  const options = view.cloudSignIn?.options ?? {};
  const sim = view.simSettings;
  const values: ConnectionFormValues = {
    adapterType: view.adapterType,
    name: view.name,
    endpoint: view.endpoint ?? "",
    credentials: blanks(fields.credentials),
    signInOptions: Object.fromEntries(
      fields.signInOptions.map((spec) => {
        const value = options[spec.name];
        return [spec.name, value === undefined ? "" : String(value)];
      }),
    ),
    signInSecrets: blanks(fields.signInSecrets),
    sim: {
      // The view gives durations in milliseconds; the form and the request take seconds.
      numbers:
        sim === undefined
          ? NEW_SIM_NUMBERS
          : {
              seed: numberText(sim.seed),
              regionCount: numberText(sim.regionCount),
              availabilityZonesPerRegion: numberText(sim.availabilityZonesPerRegion),
              hostsPerAvailabilityZone: numberText(sim.hostsPerAvailabilityZone),
              vmsPerAvailabilityZone: numberText(sim.vmsPerAvailabilityZone),
              migrationRate: numberText(sim.migrationRate),
              faultRate: numberText(sim.faultRate),
              faultDurationSeconds: numberText(sim.faultDuration, 1000),
              readFailurePercentage: numberText(sim.readFailurePercentage),
              rateLimitRate: numberText(sim.rateLimitRate),
              authenticationFailureStartSeconds: numberText(
                sim.authenticationFailurePeriod?.start,
                1000,
              ),
              authenticationFailureLengthSeconds: numberText(
                sim.authenticationFailurePeriod?.length,
                1000,
              ),
              operationDelaySeconds: numberText(sim.operationDelay, 1000),
              operationFailurePercentage: numberText(sim.operationFailurePercentage),
            },
      hideHosts: sim?.hideHosts ?? false,
      operationPermittedGroups: (sim?.operationPermittedGroups ?? []).join("\n"),
      extensionCounts: countValues(declared, sim?.extensionCounts),
    },
    // The value in effect, so a change that sends the Simulated_Adapter settings whole keeps it.
    activityIntervalSeconds: String(
      view.adapterType === "simulated"
        ? sim?.activityInterval === undefined
          ? ACTIVITY_INTERVAL_DEFAULT_SECONDS.simulated
          : sim.activityInterval / 1000
        : (view.activityIntervalSeconds ?? ACTIVITY_INTERVAL_DEFAULT_SECONDS.production),
    ),
    excludedResourceTypes: view.excludedResourceTypes.join("\n"),
    ...(view.connectionKind !== undefined ? { connectionKind: view.connectionKind } : {}),
  };
  return {
    mode: "change",
    id: view.id,
    initial: values,
    values,
    storedCredentials: [...view.credentialNames],
    storedSecrets: [...(view.cloudSignIn?.secretNames ?? [])],
  };
}

// ---------------------------------------------------------------------------------------------
// Editing
// ---------------------------------------------------------------------------------------------

function afterDot(id: string, prefix: string): string | undefined {
  return id.startsWith(prefix) ? id.slice(prefix.length) : undefined;
}

/** The form with one text field set. */
export function setText(form: ConnectionForm, field: TextFieldId, value: string): ConnectionForm {
  const v = form.values;
  let values: ConnectionFormValues;
  const credential = afterDot(field, "credential.");
  const option = afterDot(field, "signInOption.");
  const secret = afterDot(field, "signInSecret.");
  const sim = afterDot(field, "sim.") as SimNumberKey | undefined;
  if (field === "name") values = { ...v, name: value };
  else if (field === "endpoint") values = { ...v, endpoint: value };
  else if (field === "excludedResourceTypes") values = { ...v, excludedResourceTypes: value };
  else if (field === "activityIntervalSeconds") values = { ...v, activityIntervalSeconds: value };
  else if (field === "operationPermittedGroups") {
    values = { ...v, sim: { ...v.sim, operationPermittedGroups: value } };
  } else if (credential !== undefined) {
    values = { ...v, credentials: { ...v.credentials, [credential]: value } };
  } else if (option !== undefined) {
    values = { ...v, signInOptions: { ...v.signInOptions, [option]: value } };
  } else if (secret !== undefined) {
    values = { ...v, signInSecrets: { ...v.signInSecrets, [secret]: value } };
  } else if (sim !== undefined) {
    values = { ...v, sim: { ...v.sim, numbers: { ...v.sim.numbers, [sim]: value } } };
  } else {
    return form;
  }
  return { ...form, values };
}

/** The form with the hide-Hosts setting set. */
export function setHideHosts(form: ConnectionForm, hideHosts: boolean): ConnectionForm {
  return { ...form, values: { ...form.values, sim: { ...form.values.sim, hideHosts } } };
}

/** The form with one simulation count set. */
export function setCount(
  form: ConnectionForm,
  extension: string,
  count: string,
  value: string,
): ConnectionForm {
  const counts = form.values.sim.extensionCounts;
  const extensionCounts = { ...counts, [extension]: { ...counts[extension], [count]: value } };
  return {
    ...form,
    values: { ...form.values, sim: { ...form.values.sim, extensionCounts } },
  };
}

/**
 * The form with the Connection_Kind chosen and the deployment's setup kept (design choice 16).
 * A ConnectionDraft of another kind no longer applies, so it is dropped. A simulated form is
 * returned unchanged.
 */
export function withConnectionKind(
  form: ConnectionForm,
  kind: ConnectionKind,
  setup: ConnectionSetupView,
): ConnectionForm {
  if (form.values.adapterType === "simulated") return form;
  const { draftId: _dropped, ...values } = form.values;
  return { ...form, setup, values: { ...values, connectionKind: kind } };
}

/** The form naming the ConnectionDraft whose sign-in completed (design choice 5). */
export function withDraft(form: ConnectionForm, draftId: string): ConnectionForm {
  return { ...form, values: { ...form.values, draftId } };
}

// ---------------------------------------------------------------------------------------------
// Checks (Req 1.12)
// ---------------------------------------------------------------------------------------------

/** The lines of a list field, trimmed, without blank lines. */
export function listLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

function parseNumber(text: string): number | undefined {
  const trimmed = text.trim();
  return trimmed === "" ? undefined : Number(trimmed);
}

function given(record: Readonly<Record<string, string>>, name: string): boolean {
  return (record[name] ?? "").trim() !== "";
}

function isWebUrl(text: string): boolean {
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function inRange(value: number, range: { min: number; max: number; whole: boolean }): boolean {
  return (
    Number.isFinite(value) &&
    (!range.whole || Number.isInteger(value)) &&
    value >= range.min &&
    value <= range.max
  );
}

function credentialIssues(form: ConnectionForm, specs: KindFieldSpecs): FormIssue[] {
  const { adapterType, credentials, connectionKind } = form.values;
  const stored = new Set(form.storedCredentials);
  const issues: FormIssue[] = [];
  if (connectionKind === "quick-connect" || connectionKind === "always-on") {
    for (const spec of specs.credentials) {
      if (spec.required && !given(credentials, spec.name) && !stored.has(spec.name)) {
        issues.push({ field: `credential.${spec.name}`, message: `${spec.label} is required` });
      }
    }
    const roleArn = (credentials.roleArn ?? "").trim();
    if (adapterType === "aws" && roleArn !== "" && !IAM_ROLE_ARN.test(roleArn)) {
      issues.push({
        field: "credential.roleArn",
        message: "The roleArn must be the ARN of an IAM role (arn:aws:iam::<account>:role/<name>)",
      });
    }
    return issues;
  }
  if (adapterType === "aws") {
    const givenRole = given(credentials, "roleArn");
    const givenKey = AWS_ACCESS_KEY.some((name) => given(credentials, name));
    if (givenRole && givenKey) {
      issues.push({
        field: "credential.roleArn",
        message: "Enter either an access key or a roleArn, not both",
      });
      return issues;
    }
    // A given form replaces the stored one of the other form, as the backend does.
    const has = (name: string) =>
      given(credentials, name) ||
      (stored.has(name) && !(name === "roleArn" ? givenKey : givenRole));
    if (!(has("roleArn") || (has("accessKeyId") && has("secretAccessKey")))) {
      issues.push({
        field: CREDENTIALS_FIELD,
        message:
          "The AWS credentials need an access key (accessKeyId and secretAccessKey) or a roleArn",
      });
    }
    return issues;
  }
  for (const spec of ADAPTER_FIELDS[adapterType].credentials) {
    if (spec.required && !given(credentials, spec.name) && !stored.has(spec.name)) {
      issues.push({ field: `credential.${spec.name}`, message: `${spec.label} is required` });
    }
  }
  return issues;
}

function simIssues(
  sim: SimFormValues,
  declared: readonly ExtensionSimulationCounts[],
): FormIssue[] {
  const issues: FormIssue[] = [];
  for (const spec of SIM_NUMBER_FIELDS) {
    const field = `sim.${spec.key}`;
    const value = parseNumber(sim.numbers[spec.key]);
    if (value === undefined) {
      if (spec.required) issues.push({ field, message: `${spec.label} is required` });
      continue;
    }
    if (spec.range === undefined) {
      if (!inRange(value, { min: 0, max: Number.POSITIVE_INFINITY, whole: true })) {
        const subject = COUNT_SUBJECTS[spec.key] ?? spec.label;
        issues.push({ field, message: `${subject} must be a whole number of 0 or more` });
      }
    } else if (!inRange(value, spec.range)) {
      issues.push({ field, message: settingRangeMessage(spec.range) });
    }
  }
  const start = sim.numbers.authenticationFailureStartSeconds.trim() !== "";
  const length = sim.numbers.authenticationFailureLengthSeconds.trim() !== "";
  if (start !== length) {
    issues.push({
      field: start
        ? "sim.authenticationFailureLengthSeconds"
        : "sim.authenticationFailureStartSeconds",
      message: "The Authentication_Failure_Period needs both a start and a length",
    });
  }
  const decls = new Map<string, SimulationCountDecl>();
  for (const { extension, counts } of declared) {
    for (const decl of counts) decls.set(countFieldId(extension, decl.name), decl);
  }
  for (const [extension, counts] of Object.entries(sim.extensionCounts)) {
    for (const [name, text] of Object.entries(counts)) {
      const value = parseNumber(text);
      if (value === undefined) continue;
      const field = countFieldId(extension, name);
      const decl = decls.get(field);
      const range = {
        min: decl?.min ?? 0,
        max: decl?.max ?? Number.POSITIVE_INFINITY,
        whole: true,
      };
      if (!inRange(value, range)) {
        issues.push({
          field,
          message:
            decl === undefined
              ? `The ${extension} count ${name} must be a whole number of 0 or more`
              : `The ${extension} count ${name} must be a whole number from ${decl.min} to ${decl.max}`,
        });
      }
    }
  }
  return issues;
}

/** The id of the Connection_Kind choice, for an issue of the kind itself. */
export const CONNECTION_KIND_FIELD = "connectionKind";

/** The id of the sign-in of a Connection_Kind, for the issue of a missing sign-in. */
export const SIGN_IN_FIELD = "signIn";

/** The message of a Stored_Key form in a deployment that refuses stored keys (Req 2.22). */
export const STORED_KEYS_REFUSED_ISSUE = "This deployment does not accept stored keys.";

/** The read credentials that are stored keys: an AWS access key, an Azure client secret. */
const STORED_KEY_NAMES: Readonly<Record<CloudAdapterType, readonly string[]>> = {
  simulated: [],
  aws: AWS_ACCESS_KEY,
  azure: ["clientSecret"],
};

/** Whether an Azure Always_On form changes, or a create sets, its tenant or subscription. */
function changesAzureScope(form: ConnectionForm): boolean {
  if (form.mode === "create") return true;
  const { credentials } = form.values;
  return ["tenantId", "subscriptionId"].some((name) => given(credentials, name));
}

/**
 * The issues of the Connection_Kind (design choices 5, 12, 14, and 16): a kind that the
 * deployment does not offer, a sign-in that is still needed before saving, and a stored key that
 * the deployment refuses. None for a form without a Connection_Kind.
 */
function kindIssues(form: ConnectionForm, specs: KindFieldSpecs): FormIssue[] {
  const v = form.values;
  const kind = v.connectionKind;
  if (kind === undefined || v.adapterType === "simulated") return [];
  const issues: FormIssue[] = [];
  const setup = form.setup;
  if (setup !== undefined && !offeredKinds(v.adapterType, setup).includes(kind)) {
    const provider = v.adapterType === "aws" ? "AWS" : "Azure";
    issues.push({
      field: CONNECTION_KIND_FIELD,
      message: `This deployment does not offer ${CONNECTION_KIND_LABELS[kind]} Cloud_Connections on ${provider}.`,
    });
  }
  const noDraft = v.draftId === undefined || v.draftId.trim() === "";
  if (specs.signIn === "setup" && form.mode === "create" && noDraft) {
    issues.push({
      field: SIGN_IN_FIELD,
      message:
        v.adapterType === "aws"
          ? "Sign in to choose the AWS account and role before saving"
          : "Sign in to choose the Azure subscription before saving",
    });
  }
  if (specs.signIn === "verify" && noDraft && changesAzureScope(form)) {
    issues.push({
      field: SIGN_IN_FIELD,
      message: "Verify with a sign-in that you can read this subscription before saving",
    });
  }
  if (
    kind === "stored-key" &&
    setup !== undefined &&
    !setup.storedKeysAllowed &&
    STORED_KEY_NAMES[v.adapterType].some((name) => given(v.credentials, name))
  ) {
    issues.push({ field: CREDENTIALS_FIELD, message: STORED_KEYS_REFUSED_ISSUE });
  }
  return issues;
}

/** What the backend would reject in the form, each with its field (Req 1.12). Pure. */
export function formIssues(
  form: ConnectionForm,
  declared: readonly ExtensionSimulationCounts[],
): FormIssue[] {
  const v = form.values;
  const fields = kindFieldSpecs(v.adapterType, v.connectionKind, form.setup);
  const issues: FormIssue[] = [];
  if (v.name.trim() === "") {
    issues.push({ field: "name", message: "A Cloud_Connection name is required" });
  }
  issues.push(...kindIssues(form, fields));
  if (fields.endpoint?.url === true && v.endpoint.trim() !== "" && !isWebUrl(v.endpoint.trim())) {
    issues.push({ field: "endpoint", message: "The endpoint must be an http or https URL" });
  }
  issues.push(...credentialIssues(form, fields));
  for (const spec of fields.signInOptions) {
    const field = `signInOption.${spec.name}`;
    const value = (v.signInOptions[spec.name] ?? "").trim();
    if (value === "") {
      if (spec.required) issues.push({ field, message: `${spec.label} is required` });
    } else if (spec.name === "issuerUrl" && !isWebUrl(value)) {
      issues.push({ field, message: `${spec.label} must be an http or https URL` });
    } else if (v.adapterType === "aws" && spec.name === "accountId" && !/^\d{12}$/.test(value)) {
      issues.push({ field, message: "The AWS accountId must be 12 digits" });
    }
  }
  if (v.adapterType === "simulated") issues.push(...simIssues(v.sim, declared));
  // 0, or the range of the adapter type (hall-polish Req 26.2).
  const activity = parseNumber(v.activityIntervalSeconds);
  if (activity !== undefined && !activityIntervalAllowed(v.adapterType, activity)) {
    issues.push({
      field: "activityIntervalSeconds",
      message: activityIntervalMessage(v.adapterType),
    });
  }
  return issues;
}

// ---------------------------------------------------------------------------------------------
// Requests (Req 1.1, 1.2, 1.3, 1.5, 1.19)
// ---------------------------------------------------------------------------------------------

/**
 * The `simulated` object of a request, in the units of the request schema, with the
 * Activity_Interval where it is given; blank takes the default.
 */
function simulatedOf(sim: SimFormValues, activityIntervalText: string): Record<string, unknown> {
  const n = (key: SimNumberKey) => parseNumber(sim.numbers[key]);
  const body: Record<string, unknown> = {
    hideHosts: sim.hideHosts,
    regionCount: n("regionCount"),
    availabilityZonesPerRegion: n("availabilityZonesPerRegion"),
    hostsPerAvailabilityZone: n("hostsPerAvailabilityZone"),
    vmsPerAvailabilityZone: n("vmsPerAvailabilityZone"),
  };
  const optional: SimNumberKey[] = [
    "seed",
    "migrationRate",
    "faultRate",
    "faultDurationSeconds",
    "readFailurePercentage",
    "rateLimitRate",
    "operationDelaySeconds",
    "operationFailurePercentage",
  ];
  for (const key of optional) {
    const value = n(key);
    if (value !== undefined) body[key] = value;
  }
  const startSeconds = n("authenticationFailureStartSeconds");
  const lengthSeconds = n("authenticationFailureLengthSeconds");
  if (startSeconds !== undefined && lengthSeconds !== undefined) {
    body.authenticationFailurePeriod = { startSeconds, lengthSeconds };
  }
  const groups = listLines(sim.operationPermittedGroups);
  if (groups.length > 0) body.operationPermittedGroups = groups;
  const extensionCounts: Record<string, Record<string, number>> = {};
  for (const [extension, counts] of Object.entries(sim.extensionCounts)) {
    const own: Record<string, number> = {};
    for (const [name, text] of Object.entries(counts)) {
      const value = parseNumber(text);
      if (value !== undefined) own[name] = value;
    }
    if (Object.keys(own).length > 0) extensionCounts[extension] = own;
  }
  body.extensionCounts = extensionCounts;
  const activityIntervalSeconds = parseNumber(activityIntervalText);
  if (activityIntervalSeconds !== undefined) body.activityIntervalSeconds = activityIntervalSeconds;
  return body;
}

/** The non-blank values of the fields, by setting name. */
function givenValues(
  record: Readonly<Record<string, string>>,
  specs: readonly TextFieldSpec[],
  trim: boolean,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const spec of specs) {
    const raw = record[spec.name] ?? "";
    if (raw.trim() !== "") values[spec.name] = trim ? raw.trim() : raw;
  }
  return values;
}

function sameList(a: string, b: string): boolean {
  return JSON.stringify(listLines(a)) === JSON.stringify(listLines(b));
}

/**
 * The body of a create, change, or test request (file header). A create gives every value; a
 * change gives only the changed ones, and never a blank credential (Req 1.3). Pure.
 */
export function saveRequest(form: ConnectionForm): AdminConnectionRequestBody {
  const { values: v, initial } = form;
  const fields = kindFieldSpecs(v.adapterType, v.connectionKind, form.setup);
  const create = form.mode === "create";
  const body: Record<string, unknown> = { adapterType: v.adapterType };

  // The Connection_Kind and the ConnectionDraft (keyless-connections design choices 3 and 5).
  if (v.adapterType !== "simulated" && v.connectionKind !== undefined) {
    if (create || v.connectionKind !== initial.connectionKind) {
      body.connectionKind = v.connectionKind;
    }
    if (v.draftId !== undefined && v.draftId.trim() !== "") body.draftId = v.draftId.trim();
  }

  if (create || v.name.trim() !== initial.name.trim()) body.name = v.name.trim();

  const endpoint = v.endpoint.trim();
  if (fields.endpoint !== null && endpoint !== "" && (create || endpoint !== initial.endpoint)) {
    body.endpoint = endpoint;
  }

  // Secrets are sent as typed and only where given: a blank one keeps the stored value.
  const credentials = givenValues(v.credentials, fields.credentials, false);
  if (Object.keys(credentials).length > 0) body.credentials = credentials;

  const options = givenValues(v.signInOptions, fields.signInOptions, true);
  // Azure Always_On signs in at its own tenant (design choice 13).
  if (v.adapterType === "azure" && v.connectionKind === "always-on") {
    const tenantId = (v.credentials.tenantId ?? "").trim();
    if (tenantId !== "") options.tenantId = tenantId;
  }
  if (!create) {
    for (const name of Object.keys(options)) {
      if (options[name] === (initial.signInOptions[name] ?? "").trim()) delete options[name];
    }
  }
  const secrets = givenValues(v.signInSecrets, fields.signInSecrets, false);
  const signIn: Record<string, unknown> = {};
  if (Object.keys(options).length > 0) signIn.options = options;
  if (Object.keys(secrets).length > 0) signIn.credentials = secrets;
  if (Object.keys(signIn).length > 0) body.cloudSignIn = signIn;

  if (v.adapterType === "simulated") {
    const simulated = simulatedOf(v.sim, v.activityIntervalSeconds);
    const before = simulatedOf(initial.sim, initial.activityIntervalSeconds);
    if (create || JSON.stringify(simulated) !== JSON.stringify(before)) {
      body.simulated = simulated;
    }
  } else {
    // AWS and Azure: blank sends nothing, so a create takes the default of 0 and a change keeps
    // the stored value (hall-polish Req 26.1).
    const activity = parseNumber(v.activityIntervalSeconds);
    if (
      activity !== undefined &&
      (create || activity !== parseNumber(initial.activityIntervalSeconds))
    ) {
      body.activityIntervalSeconds = activity;
    }
  }

  const excluded = listLines(v.excludedResourceTypes);
  if (
    create ? excluded.length > 0 : !sameList(v.excludedResourceTypes, initial.excludedResourceTypes)
  ) {
    body.excludedResourceTypes = excluded;
  }

  // The field names come from ADAPTER_FIELDS, which follow adminConnectionRequestSchema.
  return body as AdminConnectionRequestBody;
}

/**
 * The body of the create-draft request of the form's sign-in (design choice 5), or undefined
 * where its Connection_Kind needs no sign-in: the name and kind, the IAM Identity Center Region
 * and start URL of AWS Quick_Connect, and the tenant and subscription of Azure Always_On. Pure.
 */
export function draftRequest(form: ConnectionForm): ConnectionDraftRequest | undefined {
  const v = form.values;
  const kind = v.connectionKind;
  if (v.adapterType === "simulated" || kind === undefined) return undefined;
  const signIn = kindFieldSpecs(v.adapterType, kind, form.setup).signIn;
  if (signIn === null) return undefined;
  const text = (record: Readonly<Record<string, string>>, name: string) => {
    const value = (record[name] ?? "").trim();
    return value === "" ? {} : { [name]: value };
  };
  return {
    adapterType: v.adapterType,
    connectionKind: kind,
    name: v.name.trim(),
    ...(v.adapterType === "aws"
      ? { ...text(v.signInOptions, "region"), ...text(v.signInOptions, "issuerUrl") }
      : signIn === "verify"
        ? { ...text(v.credentials, "tenantId"), ...text(v.credentials, "subscriptionId") }
        : {}),
  };
}

/**
 * The issues that stop the form's sign-in from starting: those of `formIssues` except the
 * missing sign-in itself. Pure.
 */
export function draftIssues(
  form: ConnectionForm,
  declared: readonly ExtensionSimulationCounts[],
): FormIssue[] {
  return formIssues(form, declared).filter((issue) => issue.field !== SIGN_IN_FIELD);
}

/** Whether a change form changes anything. */
export function hasChanges(form: ConnectionForm): boolean {
  return form.mode === "create" || Object.keys(saveRequest(form)).length > 1;
}
