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
//    (Req 1.22), an Activity_Interval outside 0 and the range of its adapter type, naming the
//    Cloud_Connection (hall-polish Req 26.2), and every other malformed value, unknown key, or
//    unknown adapter type;
// 5. where the schema accepts the file, the sections that access-and-audit requires
//    (access-and-audit Req 1.9, 5.1, 5.6; design, "Backend_Configuration additions"): the
//    `access` section with its `identityProvider`, a `roleGroups` that maps at least one group,
//    the `audit.output`, and `server.tls` with a `server.publicUrl` that uses `https`; the last
//    two unless the caller passes the test option `plainHttpForTests`, which no
//    Backend_Configuration can set;
// 5a. where the schema accepts the file, the forms of the `connectionKinds` section
//    (keyless-connections design choice 4): `aws.rackwalkRoleArn` is an IAM role ARN and
//    `aws.readerTemplateUrl` an S3 URL that names its Region; the schema itself refuses a
//    Rackwalk_Entra_App that names both or neither of `certificate` and `clientSecret`, and a
//    section that is absent, or has no `storedKeys`, allows stored keys (Req 3.5);
// 6. where the schema accepts the file, the Extension_Registry's checks: Extension settings
//    (Req 9.25, 9.26), the configured numbers of Rack_Slots (Req 9.2, 9.7), the simulation counts
//    (Req 1.28), the declarations themselves, and an enabled Extension that the build lacks.
// Checks 1 to 3 read the JSON as given, so they report together with the schema issues of the same
// file; a value of the wrong type there is left to the schema, so no fault is reported twice.
// Check 1 covers every credential of the file: those of each Cloud_Connection, the secrets of each
// Cloud_Connection's Cloud_Sign_In settings (access-and-audit Req 3.12), the Identity_Provider
// client secret (access-and-audit Req 5.4), the TLS private key (access-and-audit design
// choice 14), and the credential key `storage.credentialKey` of the saved Cloud_Connections
// (administration design choice 1).
//
// `connectionIdCollisionFaults` is a further startup check, outside `validateConfig`, because it
// needs the saved Cloud_Connections, which the entry point reads only after it opens the storage
// (administration design choice 3).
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
  activityIntervalMessage,
  activityIntervalRangeOf,
  type BackendConfig,
  backendConfigSchema,
  type CloudAdapterType,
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
  /** No `access` section, or no `access.identityProvider` (access-and-audit Req 5.1). */
  "access-not-configured",
  /** `access.roleGroups` maps no group to any Role, so nobody could sign in (Req 1.3). */
  "role-groups-empty",
  /** No `audit.output` (access-and-audit Req 5.6). */
  "audit-output-not-configured",
  /** No `server.tls`, outside the test option `plainHttpForTests` (access-and-audit Req 1.9). */
  "tls-not-configured",
  /** A `server.publicUrl` that does not use `https`, outside `plainHttpForTests` (Req 1.9). */
  "public-url-not-https",
  /**
   * No `server.publicUrl`, outside `plainHttpForTests`: the access gate needs its origin for the
   * Origin check and the redirects (access-and-audit design choices 3 and 4).
   */
  "public-url-not-configured",
  /**
   * A Backend_Configuration Cloud_Connection whose identifier a saved Cloud_Connection already
   * holds (administration design choice 3, Req 1.17).
   */
  "id-collision",
  /**
   * A value of the `connectionKinds` section that the schema accepts as text but that is not of
   * the required form: a `rackwalkRoleArn` that is no IAM role ARN, or a `readerTemplateUrl` that
   * is no S3 URL naming its Region (keyless-connections design choice 4).
   */
  "connection-kinds-invalid",
  /**
   * The Secret_Reference of the Rackwalk_Entra_App's certificate or client secret cannot be read
   * at startup (keyless-connections design choice 4). Names the reference, never a value.
   */
  "entra-app-credential-unreadable",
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
  /** The repeated identifier, for `duplicate-connection-identifier` and `id-collision`. */
  readonly id?: string;
  /** The saved Cloud_Connections that the fault concerns, for `id-collision`. */
  readonly savedConnections?: readonly SavedConnectionRef[];
  readonly message: string;
}

/** A saved Cloud_Connection that a fault concerns. None of the fields is a credential. */
export interface SavedConnectionRef {
  readonly id: string;
  readonly name: string;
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
  /** The Operation_Timeout, in milliseconds (vm-operations Req 5.21). */
  readonly operationTimeout: number;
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
 * The loaded Simulated_Adapter settings: the configured values, with Fault_Duration, the
 * Operation_Delay, and the Authentication_Failure_Period converted from seconds to milliseconds.
 * The Operation-related settings are carried for vm-operations (administration design choice 19);
 * the Simulated_Adapter reads none of them. A setting that the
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
    // The schema fills in the default of 60 seconds (hall-polish Req 26.1).
    activityInterval: config.activityIntervalSeconds * MS_PER_SECOND,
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
  if (config.operationDelaySeconds !== undefined) {
    settings.operationDelay = config.operationDelaySeconds * MS_PER_SECOND;
  }
  if (config.operationFailurePercentage !== undefined) {
    settings.operationFailurePercentage = config.operationFailurePercentage;
  }
  if (config.operationPermittedGroups !== undefined) {
    settings.operationPermittedGroups = [...config.operationPermittedGroups];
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
  } else {
    // The schema fills in the default of 0, which turns the activity reads off (Req 26.1).
    connection.activityInterval = config.activityIntervalSeconds * MS_PER_SECOND;
  }
  if (config.cloudSignIn !== undefined) {
    // A plain-text Cloud_Sign_In secret is a `plain-text-credential` fault, so only
    // Secret_References remain here (access-and-audit Req 3.12).
    connection.cloudSignIn = {
      options: { ...config.cloudSignIn.options },
      credentials: secretReferencesOf(config.cloudSignIn.credentials),
    };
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

/** The plain-text credentials of one Cloud_Connection's record of credentials, by setting name. */
function plainTextSettings(record: unknown): string[] {
  return isObject(record)
    ? Object.keys(record).filter((setting) => typeof record[setting] === "string")
    : [];
}

/** The value at the path of nested JSON objects, where every step is an own key of an object. */
function valueAt(input: unknown, path: readonly string[]): unknown {
  let value: unknown = input;
  for (const key of path) {
    if (!isObject(value)) {
      return undefined;
    }
    value = own(value, key);
  }
  return value;
}

/**
 * The credentials outside the Cloud_Connections: each by its path and the name that a message
 * gives it (access-and-audit Req 5.4; design choice 14).
 */
const ROOT_CREDENTIALS: readonly { readonly path: readonly string[]; readonly name: string }[] = [
  {
    path: ["access", "identityProvider", "clientSecret"],
    name: "the Identity_Provider client secret",
  },
  { path: ["server", "tls", "privateKey"], name: "the TLS private key" },
  // The key under which saved credentials are encrypted (administration design choice 1).
  { path: ["storage", "credentialKey"], name: "the credential key of saved Cloud_Connections" },
  // The credential of the Rackwalk_Entra_App (keyless-connections design choice 4).
  {
    path: ["connectionKinds", "azure", "entraApp", "certificate"],
    name: "the certificate of the Rackwalk_Entra_App",
  },
  {
    path: ["connectionKinds", "azure", "entraApp", "clientSecret"],
    name: "the client secret of the Rackwalk_Entra_App",
  },
];

/**
 * Check 1: each credential given as a bare string (Req 1.18; access-and-audit Req 3.12, 5.4). The
 * value is never read: only whether it is a string.
 */
function plainTextCredentialFaults(input: unknown, entries: readonly unknown[]): ConfigFault[] {
  const ofConnections = entries.flatMap((entry, index) => {
    if (!isObject(entry)) {
      return [];
    }
    const ref = connectionRef(entry, index);
    const ofCredentials = plainTextSettings(own(entry, "credentials")).map(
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
    const signIn = plainTextSettings(valueAt(entry, ["cloudSignIn", "credentials"])).map(
      (name): ConfigFault => {
        const path = ["cloudSignIn", "credentials", name];
        return {
          type: "plain-text-credential",
          connections: [ref],
          setting: pathText(path),
          path: ["cloudConnections", index, ...path],
          message:
            `${capitalized(connectionText(ref))} gives the Cloud_Sign_In credential ` +
            `${JSON.stringify(name)} (${pathText(path)}) as plain text; give it as a ` +
            `Secret_Reference, ${SECRET_REFERENCE_FORMS}`,
        };
      },
    );
    return [...ofCredentials, ...signIn];
  });
  const ofRoot = ROOT_CREDENTIALS.filter(
    ({ path }) => typeof valueAt(input, path) === "string",
  ).map(
    ({ path, name }): ConfigFault => ({
      type: "plain-text-credential",
      setting: pathText(path),
      path,
      message:
        `The setting ${pathText(path)} gives ${name} as plain text; give it as a ` +
        `Secret_Reference, ${SECRET_REFERENCE_FORMS}`,
    }),
  );
  return [...ofRoot, ...ofConnections];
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
  operationTimeoutSeconds: R.operationTimeout,
};

/** The ranged Simulated_Adapter settings, by key under `simulated`. */
const SIMULATED_RANGES: Readonly<Record<string, SettingRange>> = {
  seed: SIMULATION_SEED_RANGE,
  migrationRate: R.migrationRate,
  faultRate: R.faultRate,
  faultDurationSeconds: R.faultDuration,
  readFailurePercentage: R.readFailurePercentage,
  rateLimitRate: R.rateLimitRate,
  operationDelaySeconds: R.operationDelay,
  operationFailurePercentage: R.operationFailurePercentage,
};

/** The ranges of the Authentication_Failure_Period, by key under `authenticationFailurePeriod`. */
const PERIOD_RANGES: Readonly<Record<string, SettingRange>> = {
  startSeconds: R.authenticationFailurePeriodStart,
  lengthSeconds: R.authenticationFailurePeriodLength,
};

/** The ranged Session settings, by key under `access` (access-and-audit Req 5.2). */
const ACCESS_RANGES: Readonly<Record<string, SettingRange>> = {
  sessionIdleTimeoutMinutes: R.sessionIdleTimeout,
  sessionMaxLifetimeHours: R.sessionMaxLifetime,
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
  if (path.length === 2 && path[0] === "access") {
    return ownRange(ACCESS_RANGES, path[1]);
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

/**
 * The adapter type whose Activity_Interval the path is (hall-polish Req 26.2): `simulated` under
 * `simulated`, or the adapter type of an AWS or Azure Cloud_Connection at its top level.
 */
function activityIntervalAt(path: Path, entries: readonly unknown[]): CloudAdapterType | undefined {
  if (path[0] !== "cloudConnections" || typeof path[1] !== "number") {
    return undefined;
  }
  if (path.length === 4 && path[2] === "simulated" && path[3] === "activityIntervalSeconds") {
    return "simulated";
  }
  if (path.length === 3 && path[2] === "activityIntervalSeconds") {
    const entry = entries[path[1]];
    const adapterType = isObject(entry) ? own(entry, "adapterType") : undefined;
    return adapterType === "aws" || adapterType === "azure" ? adapterType : undefined;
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

function startsWith(path: Path, prefix: Path): boolean {
  return prefix.every((part, index) => path[index] === part);
}

/**
 * Where the path lies among the credentials: `record` for a record of credentials by setting name
 * itself, `credential` inside one credential, and undefined outside every credential. The records
 * are the credentials of a Cloud_Connection and of its Cloud_Sign_In settings; the single
 * credentials outside them are the Identity_Provider client secret and the TLS private key.
 */
function credentialPlace(path: Path): "record" | "credential" | undefined {
  if (path[0] === "cloudConnections" && typeof path[1] === "number") {
    const depth =
      path[2] === "credentials"
        ? 3
        : path[2] === "cloudSignIn" && path[3] === "credentials"
          ? 4
          : 0;
    if (depth === 0) {
      return undefined;
    }
    return path.length === depth ? "record" : "credential";
  }
  return ROOT_CREDENTIALS.some(({ path: prefix }) => startsWith(path, prefix))
    ? "credential"
    : undefined;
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

  const place = credentialPlace(path);
  if (place !== undefined) {
    const message =
      place === "credential"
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

  // 0 or the range of the adapter type, so the message names both (hall-polish Req 26.2).
  const activityAdapter = activityIntervalAt(path, entries);
  if (activityAdapter !== undefined) {
    const activityRange = activityIntervalRangeOf(activityAdapter);
    return {
      type: "config-setting-out-of-range",
      ...base,
      setting: activityRange.setting,
      range: { min: activityRange.min, max: activityRange.max },
      message: `${subject}: ${activityIntervalMessage(activityAdapter)}`,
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
// The sections that access-and-audit requires
// ---------------------------------------------------------------------------------------------

/** The options of `validateConfig` that no Backend_Configuration can set. */
export interface ValidateConfigOptions {
  /**
   * A test option: accept a configuration without `server.tls` and a `server.publicUrl` that does
   * not use `https`, so in-process tests and the benchmark can serve plain HTTP
   * (access-and-audit design choice 14, Open point 1). Off by default.
   */
  readonly plainHttpForTests?: boolean;
}

/**
 * Check 5: the sections without which the Rackwalk_Backend cannot authenticate, audit, or serve
 * TLS (access-and-audit Req 1.9, 5.1, 5.6). Each message names the setting and holds no value.
 */
function accessSectionFaults(parsed: BackendConfig, options: ValidateConfigOptions): ConfigFault[] {
  const faults: ConfigFault[] = [];
  const access = parsed.access;
  if (access === undefined || access.identityProvider === undefined) {
    const path = access === undefined ? ["access"] : ["access", "identityProvider"];
    faults.push({
      type: "access-not-configured",
      setting: pathText(path),
      path,
      message:
        `The Backend_Configuration has no ${pathText(path)} section; the Rackwalk_Backend needs ` +
        "the Identity_Provider settings in access.identityProvider to sign Users in",
    });
  }
  if (
    access !== undefined &&
    access.roleGroups.Member.length === 0 &&
    access.roleGroups.Administrator.length === 0
  ) {
    faults.push({
      type: "role-groups-empty",
      setting: "access.roleGroups",
      path: ["access", "roleGroups"],
      message:
        "The setting access.roleGroups maps no Identity_Provider group to the Role Member or " +
        "Administrator, so nobody could sign in; list at least one group",
    });
  }
  if (parsed.audit?.output === undefined) {
    faults.push({
      type: "audit-output-not-configured",
      setting: "audit.output",
      path: ["audit", "output"],
      message:
        'The Backend_Configuration names no audit output in audit.output; give { "file": "<path>" } ' +
        'or { "stdout": true }',
    });
  }
  if (options.plainHttpForTests === true) {
    return faults;
  }
  if (parsed.server.tls === undefined) {
    faults.push({
      type: "tls-not-configured",
      setting: "server.tls",
      path: ["server", "tls"],
      message:
        "The Backend_Configuration has no server.tls section; the Rackwalk_Backend serves every " +
        "page and API endpoint over TLS and needs server.tls.certificateFile and server.tls.privateKey",
    });
  }
  const publicUrl = parsed.server.publicUrl;
  if (publicUrl === undefined) {
    faults.push({
      type: "public-url-not-configured",
      setting: "server.publicUrl",
      path: ["server", "publicUrl"],
      message:
        "The Backend_Configuration has no server.publicUrl; the Rackwalk_Backend needs the https " +
        "URL under which Users reach Rackwalk, for its redirects and its same-origin checks",
    });
  } else if (!publicUrl.toLowerCase().startsWith("https:")) {
    faults.push({
      type: "public-url-not-https",
      setting: "server.publicUrl",
      path: ["server", "publicUrl"],
      message:
        "The setting server.publicUrl must be an https URL, because Rackwalk is served over TLS",
    });
  }
  return faults;
}

// ---------------------------------------------------------------------------------------------
// The connectionKinds section (keyless-connections design choice 4)
// ---------------------------------------------------------------------------------------------

/** The ARN of an IAM role, in any AWS partition. */
export const IAM_ROLE_ARN = /^arn:aws[a-z-]*:iam::\d{12}:role\/.+$/;

/** An AWS Region code, such as `us-east-1` or `us-gov-west-1`. */
const AWS_REGION = "[a-z]{2}(?:-[a-z]+)+-\\d+";

/** An S3 bucket name: 3 to 63 lowercase letters, digits, dots, and hyphens. */
const S3_BUCKET = "[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]";

/** The host of a virtual-hosted-style S3 URL: `<bucket>.s3.<region>.amazonaws.com`. */
const S3_VIRTUAL_HOST = new RegExp(`^${S3_BUCKET}\\.s3\\.(${AWS_REGION})\\.amazonaws\\.com$`);

/** The host of a path-style S3 URL: `s3.<region>.amazonaws.com`. */
const S3_PATH_HOST = new RegExp(`^s3\\.(${AWS_REGION})\\.amazonaws\\.com$`);

/** The path of a path-style S3 URL: `/<bucket>/<key>`. */
const S3_BUCKET_AND_KEY = new RegExp(`^/${S3_BUCKET}/.+$`);

/**
 * The Region of a Reader_Template URL, or undefined where the URL is not one of the two S3 URL
 * forms that name their Region: `https://<bucket>.s3.<region>.amazonaws.com/<key>` and
 * `https://s3.<region>.amazonaws.com/<bucket>/<key>` (keyless-connections tasks.md, Overview).
 * The quick-create link of design choice 10 opens the CloudFormation console in this Region.
 * Pure; never throws.
 */
export function readerTemplateRegion(url: string): string | undefined {
  if (!URL.canParse(url)) {
    return undefined;
  }
  const parsed = new URL(url);
  if (
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.port !== ""
  ) {
    return undefined;
  }
  const virtual = S3_VIRTUAL_HOST.exec(parsed.hostname);
  if (virtual !== null) {
    return parsed.pathname.length > 1 ? virtual[1] : undefined;
  }
  const pathStyle = S3_PATH_HOST.exec(parsed.hostname);
  if (pathStyle !== null) {
    return S3_BUCKET_AND_KEY.test(parsed.pathname) ? pathStyle[1] : undefined;
  }
  return undefined;
}

/**
 * Check 5a: the forms of the `connectionKinds` section that the schema leaves to the ConfigLoader
 * (keyless-connections design choice 4; Req 2.14). Each fault names the setting and holds no value
 * of it. The Rackwalk_Entra_App's choice of one credential is the schema's check, and an absent
 * section or `storedKeys` allows stored keys (Req 3.5), so neither needs a check here.
 */
function connectionKindsFaults(parsed: BackendConfig): ConfigFault[] {
  const aws = parsed.connectionKinds?.aws;
  if (aws === undefined) {
    return [];
  }
  const faults: ConfigFault[] = [];
  if (!IAM_ROLE_ARN.test(aws.rackwalkRoleArn)) {
    const path = ["connectionKinds", "aws", "rackwalkRoleArn"];
    faults.push({
      type: "connection-kinds-invalid",
      setting: pathText(path),
      path,
      message:
        `The setting ${pathText(path)} must be the ARN of an IAM role, in the form ` +
        "arn:aws:iam::<12-digit account ID>:role/<role name>",
    });
  }
  if (readerTemplateRegion(aws.readerTemplateUrl) === undefined) {
    const path = ["connectionKinds", "aws", "readerTemplateUrl"];
    faults.push({
      type: "connection-kinds-invalid",
      setting: pathText(path),
      path,
      message:
        `The setting ${pathText(path)} must be an S3 URL that names its Region, in the form ` +
        "https://<bucket>.s3.<region>.amazonaws.com/<key> or " +
        "https://s3.<region>.amazonaws.com/<bucket>/<key>",
    });
  }
  return faults;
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
 * @param options The test options, which no Backend_Configuration can set.
 */
export function validateConfig(
  input: unknown,
  modules?: readonly ExtensionModule[],
  options: ValidateConfigOptions = {},
): ConfigResult {
  const entries = connectionEntries(input);
  const faults: StartupFault[] = [
    ...plainTextCredentialFaults(input, entries),
    ...missingNameFaults(entries),
    ...identifierFaults(entries),
  ];

  const parsed = backendConfigSchema.safeParse(input);
  if (!parsed.success) {
    faults.push(...parsed.error.issues.map((issue) => issueFault(issue, entries)));
    return { ok: false, faults };
  }

  faults.push(...accessSectionFaults(parsed.data, options));
  faults.push(...connectionKindsFaults(parsed.data));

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
      operationTimeout: parsed.data.operationTimeoutSeconds * MS_PER_SECOND,
      cloudConnections: parsed.data.cloudConnections.map(cloudConnectionOf),
      registry: registry.registry,
    },
  };
}

/**
 * The `id-collision` startup faults (administration design choice 3, Req 1.17): one for each
 * Backend_Configuration Cloud_Connection whose identifier a saved Cloud_Connection also holds, so
 * the two are never merged or shadowed and an Administrator resolves the clash. Each fault names
 * the configured and the saved Cloud_Connection and the shared identifier, in the order of the
 * configured Cloud_Connections; an empty list where no identifier is shared. Pure; the entry
 * point calls it after it opens the storage and reports the faults through `startupFaultReport`.
 *
 * @param configured The Cloud_Connections of the Backend_Configuration, in file order.
 * @param saved The saved Cloud_Connections that the storage holds.
 */
export function connectionIdCollisionFaults(
  configured: readonly Pick<CloudConnection, "id" | "name">[],
  saved: readonly Pick<CloudConnection, "id" | "name">[],
): ConfigFault[] {
  const savedById = new Map<string, SavedConnectionRef>();
  for (const { id, name } of saved) {
    if (!savedById.has(id)) {
      savedById.set(id, { id, name });
    }
  }
  return configured.flatMap(({ id, name }, index): ConfigFault[] => {
    const other = savedById.get(id);
    if (other === undefined) {
      return [];
    }
    const ref: ConnectionRef = { position: index + 1, name, id };
    return [
      {
        type: "id-collision",
        connections: [ref],
        savedConnections: [other],
        id,
        path: ["cloudConnections", index, "id"],
        message:
          `${capitalized(connectionText(ref))} of the Backend_Configuration and the saved ` +
          `Cloud_Connection ${JSON.stringify(other.name)} have the same identifier ` +
          `${JSON.stringify(id)}; give the configured Cloud_Connection another identifier or ` +
          "delete the saved one, because every Cloud_Connection needs an identifier of its own",
      },
    ];
  });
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
