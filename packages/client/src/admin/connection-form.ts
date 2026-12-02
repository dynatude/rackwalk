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
import {
  ACTIVITY_INTERVAL_DEFAULT_SECONDS,
  type AdminConnectionRequestBody,
  activityIntervalAllowed,
  activityIntervalMessage,
  activityIntervalRangeOf,
  type CloudAdapterType,
  CORE_SETTING_RANGES,
  type ConnectionId,
  type ConnectionView,
  type SettingRange,
  SIMULATION_SEED_RANGE,
  type SimulationCountDecl,
  settingRangeMessage,
  settingRangeText,
} from "@rackwalk/contract";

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
}

/** A create form, or a change form of one saved Cloud_Connection. */
export interface ConnectionForm {
  mode: "create" | "change";
  /** The Cloud_Connection that a change form changes. */
  id?: ConnectionId;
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

function credentialIssues(form: ConnectionForm): FormIssue[] {
  const { adapterType, credentials } = form.values;
  const stored = new Set(form.storedCredentials);
  const issues: FormIssue[] = [];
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

/** What the backend would reject in the form, each with its field (Req 1.12). Pure. */
export function formIssues(
  form: ConnectionForm,
  declared: readonly ExtensionSimulationCounts[],
): FormIssue[] {
  const v = form.values;
  const fields = ADAPTER_FIELDS[v.adapterType];
  const issues: FormIssue[] = [];
  if (v.name.trim() === "") {
    issues.push({ field: "name", message: "A Cloud_Connection name is required" });
  }
  if (fields.endpoint?.url === true && v.endpoint.trim() !== "" && !isWebUrl(v.endpoint.trim())) {
    issues.push({ field: "endpoint", message: "The endpoint must be an http or https URL" });
  }
  issues.push(...credentialIssues(form));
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
  const fields = ADAPTER_FIELDS[v.adapterType];
  const create = form.mode === "create";
  const body: Record<string, unknown> = { adapterType: v.adapterType };

  if (create || v.name.trim() !== initial.name.trim()) body.name = v.name.trim();

  const endpoint = v.endpoint.trim();
  if (fields.endpoint !== null && endpoint !== "" && (create || endpoint !== initial.endpoint)) {
    body.endpoint = endpoint;
  }

  // Secrets are sent as typed and only where given: a blank one keeps the stored value.
  const credentials = givenValues(v.credentials, fields.credentials, false);
  if (Object.keys(credentials).length > 0) body.credentials = credentials;

  const options = givenValues(v.signInOptions, fields.signInOptions, true);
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

/** Whether a change form changes anything. */
export function hasChanges(form: ConnectionForm): boolean {
  return form.mode === "create" || Object.keys(saveRequest(form)).length > 1;
}
