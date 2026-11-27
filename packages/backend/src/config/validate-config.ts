// The checks of the Backend_Configuration (design.md, "ConfigLoader and Storage", design choice 1,
// and Error Handling, "Startup faults"; Req 1.18, 1.19, 1.21, 1.22, 1.28, 1.29, 1.30, 9.2, 9.7,
// 9.25, 9.26). A pure step, no I/O: `load-config.ts` reads the file and hands the parsed JSON here.
//
// `validateConfig` runs the contract schema over the parsed JSON and turns the result into either
// the loaded configuration or every startup fault found, in this order:
// 1. each credential given as plain text, naming the Cloud_Connection and the credential's setting
//    (Req 1.18);
// 2. each Cloud_Connection without a name, by its position in `cloudConnections` (Req 1.21);
// 3. each Cloud_Connection without an identifier, and each identifier given to more than one
//    Cloud_Connection, naming every Cloud_Connection concerned (Req 1.29, 1.30);
// 4. each schema issue: a core setting out of its range, naming the setting and the range
//    (Req 1.22), and every other malformed value, unknown key, or unknown adapter type;
// 5. where the schema accepts the file, the Extension_Registry's checks: Extension settings
//    (Req 9.25, 9.26), the configured numbers of Rack_Slots (Req 9.2, 9.7), the simulation counts
//    (Req 1.28), the declarations themselves, and an enabled Extension that the build lacks.
// Checks 1 to 3 read the JSON as given, so they report together with the schema issues of the same
// file; a value of the wrong type there is left to the schema, so no fault is reported twice.
//
// No message holds a credential value. Every message is built here from fixed text, the path of
// the value at fault, the keys of the file, and the name or identifier of a Cloud_Connection. A
// Zod issue message is used only outside the credentials, and only where it is the schema's own
// fixed text or Zod's default text, which names expected types, limits, and keys and never an
// input value. Every issue inside a Cloud_Connection's credentials gets fixed text of its own.
//
// The loaded configuration has the durations in milliseconds (`Refresh_Interval`, Fault_Duration,
// and the Authentication_Failure_Period), and each Cloud_Connection in the contract's
// `CloudConnection` form, with each credential as its Secret_Reference.
import {
  type BackendConfig,
  backendConfigSchema,
  type CloudConnection,
  type CloudConnectionConfig,
  CORE_SETTING_RANGES,
  CREDENTIAL_FORM_MESSAGE,
  type CredentialConfig,
  type ExtensionModule,
  type SecretReference,
  type SettingRange,
  SIMULATION_SEED_RANGE,
  type SimSettings,
  type SimulatedSettingsConfig,
  settingRangeMessage,
} from "@rackwalk/contract";
import type { z } from "zod";
import type { AdapterFactoryFault } from "../adapters/factory.js";
import {
  buildExtensionRegistry,
  type ExtensionRegistry,
  type ExtensionRegistryFault,
} from "../extensions/registry.js";

// ---------------------------------------------------------------------------------------------
// Faults and results
// ---------------------------------------------------------------------------------------------

/** The startup faults of the Backend_Configuration itself, beside those of the Extension_Registry. */
export const CONFIG_FAULT_TYPES = [
  /** The `--config` argument names no file. */
  "config-argument",
  /** The Backend_Configuration file cannot be read. */
  "config-file-unreadable",
  /** The Backend_Configuration file is not JSON, with comments tolerated. */
  "config-file-invalid-json",
  /** A credential given as plain text instead of a Secret_Reference (Req 1.18). */
  "plain-text-credential",
  /** A Cloud_Connection without a name (Req 1.21). */
  "connection-without-name",
  /** A Cloud_Connection without an identifier (Req 1.30). */
  "connection-without-identifier",
  /** An identifier given to more than one Cloud_Connection (Req 1.30). */
  "duplicate-connection-identifier",
  /** A ranged setting outside its range or not a number, such as a core setting (Req 1.22). */
  "config-setting-out-of-range",
  /** Any other value that the schema rejects: a wrong type, an unknown key, an unknown adapter type. */
  "config-invalid",
] as const;

export type ConfigFaultType = (typeof CONFIG_FAULT_TYPES)[number];

/** A Cloud_Connection that a fault concerns. None of the fields is a credential. */
export interface ConnectionRef {
  /** The position of the Cloud_Connection in `cloudConnections`, counting from 1. */
  readonly position: number;
  /** The name, where the Backend_Configuration gives one. */
  readonly name?: string;
  /** The identifier, where the Backend_Configuration gives one. */
  readonly id?: string;
}

/** One startup fault of the Backend_Configuration. Every field holds no credential value. */
export interface ConfigFault {
  readonly type: ConfigFaultType;
  /** The Cloud_Connections that the fault concerns, in file order. */
  readonly connections?: readonly ConnectionRef[];
  /**
   * The setting at fault: the credential's setting name for `plain-text-credential`, the glossary
   * name of the setting for `config-setting-out-of-range`.
   */
  readonly setting?: string;
  /** The allowed range, for `config-setting-out-of-range`. */
  readonly range?: { readonly min: number; readonly max: number };
  /** The path of the value at fault in the Backend_Configuration. */
  readonly path?: readonly (string | number)[];
  /** The repeated identifier, for `duplicate-connection-identifier`. */
  readonly id?: string;
  readonly message: string;
}

/**
 * A startup fault of the Backend_Configuration, of the Extension_Registry, or of the adapter
 * factory, which finds a Cloud_Connection whose adapter type the build does not provide
 * (`adapters/factory.ts`). `validateConfig` returns the first two kinds; the entry point reports
 * all three with `startupFaultReport`.
 */
export type StartupFault = ConfigFault | ExtensionRegistryFault | AdapterFactoryFault;

/** The Backend_Configuration as the Rackwalk_Backend uses it after every check. */
export interface LoadedConfig {
  /**
   * The Backend_Configuration as the schema parsed it, in the file's units, with the defaults
   * filled in. It holds no plain-text credential, because one is a startup fault.
   */
  readonly parsed: BackendConfig;
  /** The Refresh_Interval, in milliseconds (Req 1.19). */
  readonly refreshInterval: number;
  /** The Cloud_Connections in file order, in their loaded form (Req 1.1, 1.20, 1.29). */
  readonly cloudConnections: readonly CloudConnection[];
  /** The Extension_Registry of the enabled Extensions, with the configured values in effect. */
  readonly registry: ExtensionRegistry;
}

/** The loaded configuration, or every startup fault found. */
export type ConfigResult =
  | { readonly ok: true; readonly config: LoadedConfig }
  | { readonly ok: false; readonly faults: readonly StartupFault[] };

// ---------------------------------------------------------------------------------------------
// Conversion to milliseconds
// ---------------------------------------------------------------------------------------------

const MS_PER_SECOND = 1_000;

/**
 * The loaded Simulated_Adapter settings: the configured values, with Fault_Duration and the
 * Authentication_Failure_Period converted from seconds to milliseconds. A setting that the
 * configuration leaves out stays absent; the seed stays absent where none is configured, and the
 * Inventory_Service chooses one when it loads the Cloud_Connection (Req 1.6).
 */
export function simSettingsOf(config: SimulatedSettingsConfig): SimSettings {
  const settings: SimSettings = {
    hideHosts: config.hideHosts,
    regionCount: config.regionCount,
    availabilityZonesPerRegion: config.availabilityZonesPerRegion,
    hostsPerAvailabilityZone: config.hostsPerAvailabilityZone,
    vmsPerAvailabilityZone: config.vmsPerAvailabilityZone,
    extensionCounts: Object.fromEntries(
      Object.entries(config.extensionCounts).map(([name, counts]) => [name, { ...counts }]),
    ),
  };
  if (config.seed !== undefined) {
    settings.seed = config.seed;
  }
  if (config.migrationRate !== undefined) {
    settings.migrationRate = config.migrationRate;
  }
  if (config.faultRate !== undefined) {
    settings.faultRate = config.faultRate;
  }
  if (config.faultDurationSeconds !== undefined) {
    settings.faultDuration = config.faultDurationSeconds * MS_PER_SECOND;
  }
  if (config.readFailurePercentage !== undefined) {
    settings.readFailurePercentage = config.readFailurePercentage;
  }
  if (config.rateLimitRate !== undefined) {
    settings.rateLimitRate = config.rateLimitRate;
  }
  const period = config.authenticationFailurePeriod;
  if (period !== undefined) {
    settings.authenticationFailurePeriod = {
      start: period.startSeconds * MS_PER_SECOND,
      length: period.lengthSeconds * MS_PER_SECOND,
    };
  }
  return settings;
}

/** Each credential's Secret_Reference by setting name; `Object.fromEntries` keeps keys own. */
function secretReferencesOf(
  credentials: Readonly<Record<string, CredentialConfig>>,
): Record<string, SecretReference> {
  return Object.fromEntries(
    Object.entries(credentials).flatMap(([setting, credential]) =>
      credential.secretRef === undefined ? [] : [[setting, credential.secretRef]],
    ),
  );
}

/**
 * The loaded form of a Cloud_Connection that passed every check, so it has an identifier, a name,
 * and Secret_References only.
 */
export function cloudConnectionOf(config: CloudConnectionConfig): CloudConnection {
  const connection: CloudConnection = {
    id: config.id as NonNullable<CloudConnectionConfig["id"]>,
    name: config.name as string,
    adapterType: config.adapterType,
    credentials: secretReferencesOf(config.credentials),
    capabilityRemovals: [...config.capabilityRemovals],
    excludedResourceTypes: [...config.excludedResourceTypes],
  };
  if (config.endpoint !== undefined) {
    connection.endpoint = config.endpoint;
  }
  if (config.adapterType === "simulated") {
    connection.simSettings = simSettingsOf(config.simulated);
  }
  return connection;
}

// ---------------------------------------------------------------------------------------------
// Reading the JSON as given
// ---------------------------------------------------------------------------------------------

type JsonObject = Readonly<Record<string, unknown>>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An own value of a JSON object; a key such as `constructor` from the prototype gives none. */
function own(record: JsonObject, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** A string that is absent or blank, which the schema reads as absent. */
function isMissingText(value: unknown): boolean {
  return value === undefined || (typeof value === "string" && value.trim() === "");
}

/** The non-blank string, else undefined. */
function textOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** The entries of `cloudConnections` as given, where it is a list. */
function connectionEntries(input: unknown): readonly unknown[] {
  if (!isObject(input)) {
    return [];
  }
  const connections = own(input, "cloudConnections");
  return Array.isArray(connections) ? connections : [];
}

function connectionRef(entry: unknown, index: number): ConnectionRef {
  const name = isObject(entry) ? textOf(own(entry, "name")) : undefined;
  const id = isObject(entry) ? textOf(own(entry, "id")) : undefined;
  return {
    position: index + 1,
    ...(name !== undefined ? { name } : {}),
    ...(id !== undefined ? { id } : {}),
  };
}

/** `the Cloud_Connection "Lab"`, or `the Cloud_Connection at position 2 of cloudConnections`. */
function connectionText(ref: ConnectionRef): string {
  return ref.name !== undefined
    ? `the Cloud_Connection ${JSON.stringify(ref.name)}`
    : `the Cloud_Connection at position ${ref.position} of cloudConnections`;
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** `a`, `a and b`, or `a, b, and c`. */
function joinList(items: readonly string[]): string {
  if (items.length <= 2) {
    return items.join(" and ");
  }
  return `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;
}

const SECRET_REFERENCE_FORMS =
  '{ "secretRef": { "env": "NAME" } } or { "secretRef": { "store": "entry" } }';

/** Check 1: each credential given as a bare string (Req 1.18). The value is never read. */
function plainTextCredentialFaults(entries: readonly unknown[]): ConfigFault[] {
  return entries.flatMap((entry, index) => {
    if (!isObject(entry)) {
      return [];
    }
    const credentials = own(entry, "credentials");
    if (!isObject(credentials)) {
      return [];
    }
    const ref = connectionRef(entry, index);
    return Object.keys(credentials)
      .filter((setting) => typeof credentials[setting] === "string")
      .map(
        (setting): ConfigFault => ({
          type: "plain-text-credential",
          connections: [ref],
          setting,
          path: ["cloudConnections", index, "credentials", setting],
          message:
            `${capitalized(connectionText(ref))} gives the credential ${JSON.stringify(setting)} ` +
            `as plain text; give it as a Secret_Reference, ${SECRET_REFERENCE_FORMS}`,
        }),
      );
  });
}

/** Check 2: each Cloud_Connection without a name, by position (Req 1.21). */
function missingNameFaults(entries: readonly unknown[]): ConfigFault[] {
  return entries.flatMap((entry, index): ConfigFault[] => {
    if (!isObject(entry) || !isMissingText(own(entry, "name"))) {
      return [];
    }
    const ref = connectionRef(entry, index);
    const id = ref.id === undefined ? "" : ` (identifier ${JSON.stringify(ref.id)})`;
    return [
      {
        type: "connection-without-name",
        connections: [ref],
        path: ["cloudConnections", index, "name"],
        message:
          `The Cloud_Connection at position ${ref.position} of cloudConnections${id} has no ` +
          "name; every Cloud_Connection needs a name",
      },
    ];
  });
}

/** Check 3: each Cloud_Connection without an identifier, and each repeated identifier (Req 1.30). */
function identifierFaults(entries: readonly unknown[]): ConfigFault[] {
  const faults: ConfigFault[] = [];
  const byId = new Map<string, ConnectionRef[]>();
  entries.forEach((entry, index) => {
    if (!isObject(entry)) {
      return;
    }
    const value = own(entry, "id");
    const ref = connectionRef(entry, index);
    if (isMissingText(value)) {
      faults.push({
        type: "connection-without-identifier",
        connections: [ref],
        path: ["cloudConnections", index, "id"],
        message: `${capitalized(connectionText(ref))} has no identifier; every Cloud_Connection needs an identifier of its own`,
      });
      return;
    }
    if (typeof value === "string") {
      const refs = byId.get(value);
      if (refs === undefined) {
        byId.set(value, [ref]);
      } else {
        refs.push(ref);
      }
    }
  });
  for (const [id, refs] of byId) {
    if (refs.length < 2) {
      continue;
    }
    faults.push({
      type: "duplicate-connection-identifier",
      connections: refs,
      id,
      // The first Cloud_Connection that repeats the identifier.
      path: ["cloudConnections", (refs[1]?.position ?? 1) - 1, "id"],
      message:
        `${capitalized(joinList(refs.map(connectionText)))} have the same identifier ` +
        `${JSON.stringify(id)}; every Cloud_Connection needs an identifier of its own`,
    });
  }
  return faults;
}

// ---------------------------------------------------------------------------------------------
// Schema issues
// ---------------------------------------------------------------------------------------------

type Path = readonly (string | number)[];

const R = CORE_SETTING_RANGES;

/** The server port, which the schema checks from 0 to 65,535. */
const SERVER_PORT_RANGE: SettingRange = {
  setting: "The server port",
  min: 0,
  max: 65_535,
  whole: true,
};

/** The ranged settings at the top of the file, by key. */
const ROOT_RANGES: Readonly<Record<string, SettingRange>> = {
  refreshIntervalSeconds: R.refreshInterval,
  hostSlotsPerRack: R.hostSlotsPerRack,
  vmSlotsPerRack: R.vmSlotsPerRack,
  racksPerRow: R.racksPerRow,
};

/** The ranged Simulated_Adapter settings, by key under `simulated`. */
const SIMULATED_RANGES: Readonly<Record<string, SettingRange>> = {
  seed: SIMULATION_SEED_RANGE,
  migrationRate: R.migrationRate,
  faultRate: R.faultRate,
  faultDurationSeconds: R.faultDuration,
  readFailurePercentage: R.readFailurePercentage,
  rateLimitRate: R.rateLimitRate,
};

/** The ranges of the Authentication_Failure_Period, by key under `authenticationFailurePeriod`. */
const PERIOD_RANGES: Readonly<Record<string, SettingRange>> = {
  startSeconds: R.authenticationFailurePeriodStart,
  lengthSeconds: R.authenticationFailurePeriodLength,
};

function ownRange(
  ranges: Readonly<Record<string, SettingRange>>,
  key: string | number | undefined,
): SettingRange | undefined {
  return typeof key === "string" && Object.hasOwn(ranges, key) ? ranges[key] : undefined;
}

/** The ranged setting at the path, where the path is one. */
function rangeAt(path: Path): SettingRange | undefined {
  if (path.length === 1) {
    return ownRange(ROOT_RANGES, path[0]);
  }
  if (path.length === 2 && path[0] === "server" && path[1] === "port") {
    return SERVER_PORT_RANGE;
  }
  if (path[0] !== "cloudConnections" || path[2] !== "simulated") {
    return undefined;
  }
  if (path.length === 4) {
    return ownRange(SIMULATED_RANGES, path[3]);
  }
  if (path.length === 5 && path[3] === "authenticationFailurePeriod") {
    return ownRange(PERIOD_RANGES, path[4]);
  }
  return undefined;
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** A path as text, such as `simulated.authenticationFailurePeriod.startSeconds` or `rules[0].id`. */
export function pathText(path: Path): string {
  return path
    .map((part, index) => {
      if (typeof part === "number") {
        return `[${part}]`;
      }
      if (!IDENTIFIER.test(part)) {
        return `[${JSON.stringify(part)}]`;
      }
      return index === 0 ? part : `.${part}`;
    })
    .join("");
}

/** What a message names as the place of an issue, from the path alone. */
function subjectOf(path: Path, entries: readonly unknown[]): string {
  if (path.length === 0) {
    return "The Backend_Configuration";
  }
  if (path[0] === "cloudConnections" && typeof path[1] === "number") {
    const index = path[1];
    const connection = connectionText(connectionRef(entries[index], index));
    return path.length === 2
      ? capitalized(connection)
      : `The setting ${pathText(path.slice(2))} of ${connection}`;
  }
  return `The setting ${pathText(path)}`;
}

/** Whether the path lies inside the credentials of a Cloud_Connection. */
function isCredentialPath(path: Path): boolean {
  return path[0] === "cloudConnections" && path[2] === "credentials";
}

function pathOf(issue: z.core.$ZodIssue): Path {
  return issue.path.map((part) => (typeof part === "symbol" ? String(part) : part));
}

/** The connection that a path inside `cloudConnections` concerns. */
function connectionsAt(path: Path, entries: readonly unknown[]): ConnectionRef[] {
  if (path[0] !== "cloudConnections" || typeof path[1] !== "number") {
    return [];
  }
  return [connectionRef(entries[path[1]], path[1])];
}

/** Check 4: one fault per schema issue, with a message built from the path (Req 1.22). */
function issueFault(issue: z.core.$ZodIssue, entries: readonly unknown[]): ConfigFault {
  const path = pathOf(issue);
  const subject = subjectOf(path, entries);
  const connections = connectionsAt(path, entries);
  const base = { path, ...(connections.length > 0 ? { connections } : {}) };

  if (isCredentialPath(path)) {
    const setting = path[3];
    const message =
      typeof setting === "string"
        ? `${subject} is not a Secret_Reference. ${CREDENTIAL_FORM_MESSAGE}`
        : `${subject} must be an object that gives each credential by its setting name as a Secret_Reference`;
    return { type: "config-invalid", ...base, message };
  }

  const range = rangeAt(path);
  if (range !== undefined) {
    return {
      type: "config-setting-out-of-range",
      ...base,
      setting: range.setting,
      range: { min: range.min, max: range.max },
      message: `${subject}: ${settingRangeMessage(range)}`,
    };
  }

  if (path.length === 0 && issue.code === "invalid_type") {
    return {
      type: "config-invalid",
      ...base,
      message: "The Backend_Configuration must be a JSON object",
    };
  }
  if (issue.code === "unrecognized_keys") {
    const keys = issue.keys.map((key) => JSON.stringify(key));
    return {
      type: "config-invalid",
      ...base,
      message: `${subject} has the unknown ${keys.length === 1 ? "setting" : "settings"} ${joinList(keys)}`,
    };
  }
  // The schema's own fixed text, or Zod's default text, which names types, limits, and keys only.
  return { type: "config-invalid", ...base, message: `${subject}: ${issue.message}` };
}

// ---------------------------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------------------------

/**
 * Checks the parsed JSON of the Backend_Configuration file and gives the loaded configuration, or
 * every startup fault found, in the order of the file comment. Never throws for any input.
 *
 * @param input The parsed JSON of the file.
 * @param modules The compiled Extension modules; `modules.ts` by default. Tests pass their own.
 */
export function validateConfig(input: unknown, modules?: readonly ExtensionModule[]): ConfigResult {
  const entries = connectionEntries(input);
  const faults: StartupFault[] = [
    ...plainTextCredentialFaults(entries),
    ...missingNameFaults(entries),
    ...identifierFaults(entries),
  ];

  const parsed = backendConfigSchema.safeParse(input);
  if (!parsed.success) {
    faults.push(...parsed.error.issues.map((issue) => issueFault(issue, entries)));
    return { ok: false, faults };
  }

  // An undefined `modules` takes the registry's default, the list of `modules.ts`.
  const registry = buildExtensionRegistry(parsed.data, modules);
  if (!registry.ok) {
    faults.push(...registry.faults);
  }
  if (faults.length > 0 || !registry.ok) {
    return { ok: false, faults };
  }

  return {
    ok: true,
    config: {
      parsed: parsed.data,
      refreshInterval: parsed.data.refreshIntervalSeconds * MS_PER_SECOND,
      cloudConnections: parsed.data.cloudConnections.map(cloudConnectionOf),
      registry: registry.registry,
    },
  };
}

/**
 * The one message that the entry point writes before it exits: every fault's message, one per
 * line. It holds no credential value, because no fault message holds one. It reads only the
 * message, so the entry point also reports with it the faults of its own steps, such as a SQLite
 * file that cannot be opened (`backend.ts`).
 */
export function startupFaultReport(faults: readonly Pick<StartupFault, "message">[]): string {
  const heading =
    faults.length === 1
      ? "The Rackwalk_Backend cannot start, because of a problem in its configuration:"
      : `The Rackwalk_Backend cannot start, because of ${faults.length} problems in its configuration:`;
  return [heading, ...faults.map(({ message }) => `- ${message}`)].join("\n");
}
