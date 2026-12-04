// The Backend_Configuration file and its Zod schema (design.md, design choice 1; "ConfigLoader and
// Storage"; Data Models, "Cloud_Connection and status").
//
// The schema describes the JSON file that the ConfigLoader reads at startup, in the file's units:
// durations in whole seconds and rates per minute. The ConfigLoader converts the durations to
// milliseconds for the loaded `CloudConnection` and `SimSettings`. The schema checks types, fills in
// the defaults that the shared glossary gives, and checks the ranges that the glossary gives for
// the core settings (Req 1.19, 1.22), with issue messages that name the setting and its range.
//
// Three checks are left to the ConfigLoader, which reports them by Cloud_Connection name or
// position: a credential given as plain text (Req 1.18), a Cloud_Connection without a name
// (Req 1.21), and a missing or repeated identifier (Req 1.29, 1.30). The schema therefore accepts a
// credential given as a bare string, and leaves the identifier and the name optional. The Extension
// sections are records that the Extension_Registry checks against the declarations: which
// Extensions exist, the ranges of their settings and simulation counts, and the range of each
// configured number of Rack_Slots (Req 1.28, 9.2, 9.7, 9.25, 9.26).
//
// No issue holds a credential value. A credential given as plain text parses to a marker without
// the value, every message of this file is fixed text, and Zod's own messages name expected types
// and key names only. Zod issues carry no input values unless a parse asks for them.
import { z } from "zod";
import {
  ACTIVITY_INTERVAL_DEFAULT_SECONDS,
  type CloudAdapterType,
  CONNECTION_KINDS,
  type SecretReference,
} from "../connection.js";
import { HEALTH_RULE_SUMMARY_MAX_LENGTH, HEALTH_RULE_SUMMARY_MIN_LENGTH } from "../extension.js";
import { type HealthState, SEVERITY_ORDER } from "../health.js";
import { COMPUTE_KINDS, type FieldScalar } from "../inventory.js";
import type { ExpectTrue, IsJson } from "../json.js";
import type { ConnectionId, FeatureId, HealthRuleId, KindName } from "../keys.js";

// ---------------------------------------------------------------------------------------------
// Ranges of the core settings
// ---------------------------------------------------------------------------------------------

/** The allowed values of one numeric setting, both ends included. */
export interface SettingRange {
  /** The name of the setting in the shared glossary, which the issue messages use. */
  readonly setting: string;
  readonly min: number;
  readonly max: number;
  /** Whether only whole numbers are allowed. */
  readonly whole: boolean;
  /** The unit of the value in the Backend_Configuration file, where it has one. */
  readonly unit?: "seconds" | "minutes" | "hours" | "per minute";
  /** The value where the Backend_Configuration sets none; absent where the setting is optional. */
  readonly default?: number;
}

/**
 * The core settings whose range the shared glossary gives (Req 1.22; decisions.md items 8 and 16;
 * access-and-audit Req 5.2), with the glossary defaults where the glossary gives one. Durations
 * are whole numbers in the unit of the glossary: seconds, except the Session_Idle_Timeout in
 * minutes and the Session_Max_Lifetime in hours (access-and-audit design choice 16). Rates and
 * percentages may be fractional.
 */
export const CORE_SETTING_RANGES = {
  refreshInterval: {
    setting: "Refresh_Interval",
    min: 5,
    max: 300,
    whole: true,
    unit: "seconds",
    default: 30,
  },
  hostSlotsPerRack: { setting: "Host_Slots_Per_Rack", min: 1, max: 48, whole: true, default: 20 },
  vmSlotsPerRack: { setting: "VM_Slots_Per_Rack", min: 1, max: 48, whole: true, default: 30 },
  racksPerRow: { setting: "Racks_Per_Row", min: 1, max: 50, whole: true, default: 20 },
  /** vm-operations Req 5.21; whole seconds. */
  operationTimeout: {
    setting: "Operation_Timeout",
    min: 10,
    max: 3_600,
    whole: true,
    unit: "seconds",
    default: 300,
  },
  migrationRate: {
    setting: "Migration_Rate",
    min: 0,
    max: 1_000,
    whole: false,
    unit: "per minute",
  },
  faultRate: { setting: "Fault_Rate", min: 0, max: 1_000, whole: false, unit: "per minute" },
  faultDuration: {
    setting: "Fault_Duration",
    min: 1,
    max: 86_400,
    whole: true,
    unit: "seconds",
  },
  readFailurePercentage: { setting: "Read_Failure_Percentage", min: 0, max: 100, whole: false },
  rateLimitRate: { setting: "Rate_Limit_Rate", min: 0, max: 60, whole: false, unit: "per minute" },
  authenticationFailurePeriodStart: {
    setting: "Authentication_Failure_Period start",
    min: 0,
    max: 86_400,
    whole: true,
    unit: "seconds",
  },
  authenticationFailurePeriodLength: {
    setting: "Authentication_Failure_Period length",
    min: 1,
    max: 86_400,
    whole: true,
    unit: "seconds",
  },
  /** administration Req 1.12; design choice 19. Whole seconds in the file. */
  operationDelay: {
    setting: "Operation_Delay",
    min: 0,
    max: 600,
    whole: true,
    unit: "seconds",
  },
  /** administration Req 1.12; design choice 19. */
  operationFailurePercentage: {
    setting: "Operation_Failure_Percentage",
    min: 0,
    max: 100,
    whole: false,
  },
  /** access-and-audit Req 5.2; whole minutes, as the glossary gives the range. */
  sessionIdleTimeout: {
    setting: "Session_Idle_Timeout",
    min: 5,
    max: 480,
    whole: true,
    unit: "minutes",
    default: 30,
  },
  /** access-and-audit Req 5.2; whole hours, as the glossary gives the range. */
  sessionMaxLifetime: {
    setting: "Session_Max_Lifetime",
    min: 1,
    max: 168,
    whole: true,
    unit: "hours",
    default: 12,
  },
} as const satisfies Record<string, SettingRange>;

/**
 * The allowed number of Rack_Slots of every Rack_Kind (Req 9.6, 9.7), which Host_Slots_Per_Rack and
 * VM_Slots_Per_Rack share. The Extension_Registry checks the configured counts of the Rack_Kinds of
 * the other Extensions against it.
 */
export const RACK_SLOT_COUNT_RANGE = { min: 1, max: 48 } as const;

/**
 * The allowed Simulated_Adapter seeds: the unsigned 32-bit integers, which a 32-bit seeded
 * generator such as those of `pure-rand` takes without two seeds giving the same stream. The
 * glossary gives the seed no range.
 */
export const SIMULATION_SEED_RANGE = {
  setting: "The Simulated_Adapter seed",
  min: 0,
  max: 4_294_967_295,
  whole: true,
} as const satisfies SettingRange;

/**
 * The Activity_Interval ranges of each adapter type (hall-polish glossary; Req 26.1, 26.2;
 * decisions item 15), in whole seconds. Besides the range, 0 is allowed and turns the activity
 * reads off.
 */
export const ACTIVITY_INTERVAL_RANGES = {
  simulated: {
    setting: "Activity_Interval",
    min: 10,
    max: 3_600,
    whole: true,
    unit: "seconds",
    default: ACTIVITY_INTERVAL_DEFAULT_SECONDS.simulated,
  },
  production: {
    setting: "Activity_Interval",
    min: 300,
    max: 3_600,
    whole: true,
    unit: "seconds",
    default: ACTIVITY_INTERVAL_DEFAULT_SECONDS.production,
  },
} as const satisfies Record<"simulated" | "production", SettingRange>;

/** The Activity_Interval range of an adapter type. */
export function activityIntervalRangeOf(adapterType: CloudAdapterType): SettingRange {
  return adapterType === "simulated"
    ? ACTIVITY_INTERVAL_RANGES.simulated
    : ACTIVITY_INTERVAL_RANGES.production;
}

/**
 * Whether `seconds` is an allowed Activity_Interval of the adapter type: 0, or a whole number
 * within the range of the adapter type (hall-polish Req 26.2).
 */
export function activityIntervalAllowed(adapterType: CloudAdapterType, seconds: number): boolean {
  const range = activityIntervalRangeOf(adapterType);
  return (
    seconds === 0 || (Number.isInteger(seconds) && seconds >= range.min && seconds <= range.max)
  );
}

/** The issue message of an Activity_Interval outside its values, naming the setting and range. */
export function activityIntervalMessage(adapterType: CloudAdapterType): string {
  const range = activityIntervalRangeOf(adapterType);
  return `${range.setting} must be 0 or a whole number ${settingRangeText(range)}`;
}

const numberFormat = new Intl.NumberFormat("en-US");

/** The allowed range of a setting as message text, such as `from 5 to 300 seconds`. */
export function settingRangeText(range: SettingRange): string {
  const unit = range.unit === undefined ? "" : ` ${range.unit}`;
  return `from ${numberFormat.format(range.min)} to ${numberFormat.format(range.max)}${unit}`;
}

/** The issue message of a value outside a setting's range, which names the setting and the range. */
export function settingRangeMessage(range: SettingRange): string {
  return `${range.setting} must be ${range.whole ? "a whole number" : "a number"} ${settingRangeText(range)}`;
}

function rangedNumber(range: SettingRange): z.ZodNumber {
  const message = settingRangeMessage(range);
  const base = range.whole ? z.int({ error: message }) : z.number({ error: message });
  return base.min(range.min, { error: message }).max(range.max, { error: message });
}

/** An Activity_Interval in whole seconds: 0, or within the range of the adapter type. */
function activityIntervalSeconds(adapterType: CloudAdapterType) {
  const message = activityIntervalMessage(adapterType);
  return z
    .number({ error: message })
    .refine((seconds) => activityIntervalAllowed(adapterType, seconds), { error: message });
}

/** A whole number from 0 with no upper bound, for the counts that the glossary gives no range. */
function wholeCount(subject: string): z.ZodNumber {
  const message = `${subject} must be a whole number of 0 or more`;
  return z.int({ error: message }).min(0, { error: message });
}

/** A non-empty string, with a message that names what the string is. */
function text(subject: string): z.ZodString {
  const message = `${subject} must be a non-empty string`;
  return z.string({ error: message }).min(1, { error: message });
}

/**
 * An optional string in which a blank value counts as absent, so the ConfigLoader reports an empty
 * name or identifier as a missing one (Req 1.21, 1.30).
 */
function optionalText(subject: string) {
  return z
    .string({ error: `${subject} must be a string` })
    .optional()
    .transform((value) => (value === undefined || value.trim() === "" ? undefined : value));
}

// ---------------------------------------------------------------------------------------------
// Credentials
// ---------------------------------------------------------------------------------------------

/**
 * A credential setting as the schema gives it. `secretRef` holds the Secret_Reference that the
 * Inventory_Service resolves (Req 1.17). `plainText` marks a credential that the file gives as a
 * plain value, for which the ConfigLoader aborts startup (Req 1.18); the value itself is dropped
 * during the parse, so it never reaches the parsed configuration, a message, or a log.
 */
export type CredentialConfig =
  | { secretRef: SecretReference; plainText?: never }
  | { plainText: true; secretRef?: never };

/** The issue message of a credential that is neither a Secret_Reference nor a string. */
export const CREDENTIAL_FORM_MESSAGE =
  'A credential must be a Secret_Reference, { "secretRef": { "env": "NAME" } } or { "secretRef": { "store": "entry" } }';

const secretReferenceSchema = z.union([
  z.strictObject({ env: text("The environment variable of a Secret_Reference") }),
  z.strictObject({ store: text("The secret store entry of a Secret_Reference") }),
]);

/**
 * One credential: a `{ "secretRef": { "env": ... } }` or `{ "secretRef": { "store": ... } }` object
 * (design choice 1), or a bare string, which parses to the plain-text marker without its value.
 */
export const credentialConfigSchema = z.union(
  [
    z.string().transform((): CredentialConfig => ({ plainText: true })),
    z
      .strictObject(
        { secretRef: secretReferenceSchema },
        // A union reports the issues of an option that matched apart from extra keys, so the extra
        // keys get the same message as every other malformed credential.
        {
          error: (issue) =>
            issue.code === "unrecognized_keys" ? CREDENTIAL_FORM_MESSAGE : undefined,
        },
      )
      .transform(({ secretRef }): CredentialConfig => ({ secretRef })),
  ],
  { error: CREDENTIAL_FORM_MESSAGE },
);

// ---------------------------------------------------------------------------------------------
// Simulated_Adapter settings
// ---------------------------------------------------------------------------------------------

const R = CORE_SETTING_RANGES;

/**
 * The Simulated_Adapter settings of one Cloud_Connection (Req 1.5 to 1.14, 1.25, 1.26). The counts
 * of Regions, Availability_Zones, Hosts, and VMs are required whole numbers from 0 with no upper
 * bound, so a simulated Cloud_Connection can have no Host and no VM (design choice 15). The rates
 * and periods are optional, because the requirements apply them only where they are configured;
 * the glossary gives them no default.
 */
export const simulatedSettingsConfigSchema = z.strictObject(
  {
    /** The random seed (Req 1.6); absent where none is configured. */
    seed: rangedNumber(SIMULATION_SEED_RANGE).optional(),
    /** The hide-Hosts setting (Req 1.14). */
    hideHosts: z.boolean({ error: "The hide-Hosts setting must be true or false" }).default(false),
    regionCount: wholeCount("The count of Regions per Cloud_Connection"),
    availabilityZonesPerRegion: wholeCount("The count of Availability_Zones per Region"),
    hostsPerAvailabilityZone: wholeCount("The count of Hosts per Availability_Zone"),
    vmsPerAvailabilityZone: wholeCount("The count of VMs per Availability_Zone"),
    migrationRate: rangedNumber(R.migrationRate).optional(),
    faultRate: rangedNumber(R.faultRate).optional(),
    faultDurationSeconds: rangedNumber(R.faultDuration).optional(),
    readFailurePercentage: rangedNumber(R.readFailurePercentage).optional(),
    rateLimitRate: rangedNumber(R.rateLimitRate).optional(),
    /** The Authentication_Failure_Period (Req 1.25); the start counts from load or save. */
    authenticationFailurePeriod: z
      .strictObject({
        startSeconds: rangedNumber(R.authenticationFailurePeriodStart),
        lengthSeconds: rangedNumber(R.authenticationFailurePeriodLength),
      })
      .optional(),
    /**
     * The Operation_Delay in whole seconds (administration Req 1.2, 1.12; design choice 19).
     * Stored and range-checked now; vm-operations reads it.
     */
    operationDelaySeconds: rangedNumber(R.operationDelay).optional(),
    /** The Operation_Failure_Percentage (administration Req 1.2, 1.12; design choice 19). */
    operationFailurePercentage: rangedNumber(R.operationFailurePercentage).optional(),
    /**
     * The Identity_Provider groups permitted to run Operations with the simulated
     * Cloud_Connection (administration Req 1.2; design choice 19).
     */
    operationPermittedGroups: z
      .array(text("An Identity_Provider group name"), {
        error: "operationPermittedGroups must be a list of Identity_Provider group names",
      })
      .optional(),
    /**
     * The counts of each Extension's simulation definition, by Extension name and count name
     * (Req 1.26). The Extension_Registry checks each against its declared range (Req 1.28); a
     * count that is absent takes the declared default.
     */
    extensionCounts: z
      .record(
        text("An Extension name"),
        z.record(
          text("A simulation count name"),
          z.int({ error: "A simulation count must be a whole number" }),
        ),
      )
      .default({}),
    /**
     * The Activity_Interval in whole seconds: 0, which turns the activity reads off, or 10 to
     * 3,600; default 60 (hall-polish Req 26.1, 26.2; decisions item 15).
     */
    activityIntervalSeconds: activityIntervalSeconds("simulated").default(
      ACTIVITY_INTERVAL_RANGES.simulated.default,
    ),
  },
  {
    error: (issue) =>
      issue.code === "invalid_type"
        ? 'A Cloud_Connection with adapterType "simulated" needs its Simulated_Adapter settings in "simulated"'
        : undefined,
  },
);

// ---------------------------------------------------------------------------------------------
// Cloud_Connections
// ---------------------------------------------------------------------------------------------

/** Every Cloud_Adapter type that a Cloud_Connection may name. */
export const CLOUD_ADAPTER_TYPES = [
  "simulated",
  "aws",
  "azure",
] as const satisfies readonly CloudAdapterType[];

const ADAPTER_TYPE_MESSAGE = `adapterType must be one of ${CLOUD_ADAPTER_TYPES.join(", ")}`;

/**
 * The Cloud_Sign_In settings of one Cloud_Connection (access-and-audit Req 3.12; design choice 16):
 * scalar `options` that the Cloud_Sign_In flow of the adapter type reads, and the secrets among the
 * settings, each by its name as a credential. The Inventory_Service resolves the secrets with the
 * Cloud_Connection's own credentials, and the ConfigLoader treats a plain-text one like a
 * plain-text credential of the Cloud_Connection.
 */
export const cloudSignInConfigSchema = z.strictObject({
  options: z
    .record(
      text("A Cloud_Sign_In option name"),
      z.union([z.string(), z.number(), z.boolean()], {
        error: "A Cloud_Sign_In option must be a string, a number, or a boolean",
      }),
    )
    .default({}),
  credentials: z
    .record(text("A Cloud_Sign_In credential name"), credentialConfigSchema)
    .default({}),
});

/**
 * The Capability_Set items that a Cloud_Connection removes (Req 1.12), without a default, so the
 * admin change request can tell an absent list from an empty one.
 */
const capabilityRemovalsSchema = z.array(
  text("A Capability_Set item").transform((value) => value as FeatureId),
);

/**
 * The types of resources, as the provider names them, that a Cloud_Connection leaves out
 * (Req 9.31), without a default, for the same reason.
 */
const excludedResourceTypesSchema = z.array(text("An excluded resource type"));

const connectionShape = {
  /**
   * The identifier (Req 1.29). Optional here, so the ConfigLoader reports a missing one by name
   * (Req 1.30); a blank value counts as missing.
   */
  id: optionalText("A Cloud_Connection identifier").transform(
    (value) => value as ConnectionId | undefined,
  ),
  /**
   * The name (Req 1.20). Optional here, so the ConfigLoader reports a missing one by position
   * (Req 1.21); a blank value counts as missing.
   */
  name: optionalText("A Cloud_Connection name"),
  endpoint: text("A Cloud_Connection endpoint").optional(),
  /** Each credential by its setting name (Req 1.17, 1.18). */
  credentials: z.record(text("A credential setting name"), credentialConfigSchema).default({}),
  /** The Capability_Set items that the Backend_Configuration removes (Req 1.12). */
  capabilityRemovals: capabilityRemovalsSchema.default([]),
  /** The types of resources, as the provider names them, to leave out (Req 9.31). */
  excludedResourceTypes: excludedResourceTypesSchema.default([]),
  /** The Cloud_Sign_In settings, where the Cloud_Sign_In of the adapter type needs any. */
  cloudSignIn: cloudSignInConfigSchema.optional(),
};

/**
 * One Cloud_Connection of the Backend_Configuration (Req 1.1). The Simulated_Adapter settings are
 * required where the adapter type is `simulated` and rejected otherwise.
 */
export const cloudConnectionConfigSchema = z.discriminatedUnion(
  "adapterType",
  [
    z.strictObject({
      ...connectionShape,
      adapterType: z.literal("simulated"),
      simulated: simulatedSettingsConfigSchema,
    }),
    z.strictObject({
      ...connectionShape,
      adapterType: z.enum(["aws", "azure"]),
      /**
       * The Activity_Interval in whole seconds: 0, which turns the activity reads off, or 300 to
       * 3,600; default 0 (hall-polish Req 26.1, 26.2; decisions items 15 and 34).
       */
      activityIntervalSeconds: activityIntervalSeconds("aws").default(
        ACTIVITY_INTERVAL_RANGES.production.default,
      ),
    }),
  ],
  { error: (issue) => (issue.code === "invalid_union" ? ADAPTER_TYPE_MESSAGE : undefined) },
);

// ---------------------------------------------------------------------------------------------
// Admin create and change requests (administration design choices 4 and 18)
// ---------------------------------------------------------------------------------------------
//
// An Administrator types credential values, so these schemas take each credential and each
// Cloud_Sign_In secret as plaintext, which the AdministrationService encrypts at once
// (administration design choice 1). The plain-text check of `credentialConfigSchema` does not
// apply here. As in the rest of this file, no message holds a value: every message is fixed text,
// and Zod's own messages name expected types and key names only.
//
// One schema serves create and change. Every field apart from `adapterType` is optional, because
// a change request is partial: an absent field, including an absent credential, keeps the stored
// value (Req 1.3). The AdministrationService checks that a create request gives what the adapter
// type needs. `adapterType` selects the credential and Cloud_Sign_In field names of the adapter
// type, so a change request names the adapter type of the Cloud_Connection too.

/** A plaintext secret value that an Administrator entered. */
const adminSecretValueSchema = z
  .string({ error: "A credential value must be a string" })
  .min(1, { error: "A credential value must not be empty" });

/** A text field that a blank value does not satisfy; the value is trimmed. */
function nonBlank(subject: string) {
  const message = `${subject} must be a non-empty string`;
  return z.string({ error: message }).trim().min(1, { error: message });
}

/**
 * The credentials or the Cloud_Sign_In secrets of an admin request: plaintext values by setting
 * name (administration design choice 4). The AWS and Azure requests fix the names (design
 * choice 18); every value of theirs is also an `AdminCredentials` value.
 */
export const adminCredentialsSchema = z.record(
  text("A credential setting name"),
  adminSecretValueSchema,
);

/** The scalar Cloud_Sign_In options of a simulated Cloud_Connection's admin request. */
const adminSignInOptionsSchema = z.record(
  text("A Cloud_Sign_In option name"),
  z.union([z.string(), z.number(), z.boolean()], {
    error: "A Cloud_Sign_In option must be a string, a number, or a boolean",
  }),
);

/** The fields that every adapter type's admin request shares. */
const adminRequestShape = {
  name: nonBlank("A Cloud_Connection name").optional(),
  /** The Capability_Set items to remove (Req 1.12). */
  capabilityRemovals: capabilityRemovalsSchema.optional(),
  /** The types of resources to leave out (Req 1.19). */
  excludedResourceTypes: excludedResourceTypesSchema.optional(),
};

const AWS_ACCESS_KEY_FIELDS = ["accessKeyId", "secretAccessKey", "sessionToken"] as const;

/**
 * The AWS read credentials (design choice 18): an IAM access key (`accessKeyId`,
 * `secretAccessKey`, optional `sessionToken`) or a role to assume (`roleArn`), not both in one
 * request.
 */
export const adminAwsCredentialsSchema = z
  .strictObject({
    accessKeyId: adminSecretValueSchema.optional(),
    secretAccessKey: adminSecretValueSchema.optional(),
    sessionToken: adminSecretValueSchema.optional(),
    roleArn: adminSecretValueSchema.optional(),
  })
  .refine(
    (credentials) =>
      credentials.roleArn === undefined ||
      AWS_ACCESS_KEY_FIELDS.every((field) => credentials[field] === undefined),
    {
      error: "The AWS credentials are either an access key or a roleArn, not both",
    },
  );

/**
 * The AWS Cloud_Sign_In settings (design choices 10 and 18): the IAM Identity Center instance
 * Region and start URL, the account of the Cloud_Connection, and the client secret where the
 * instance issues one.
 */
export const adminAwsCloudSignInSchema = z.strictObject({
  options: z
    .strictObject({
      region: nonBlank("The IAM Identity Center Region").optional(),
      issuerUrl: webUrl("The IAM Identity Center issuerUrl").optional(),
      accountId: z
        .string({ error: "The AWS accountId must be 12 digits" })
        .regex(/^\d{12}$/, { error: "The AWS accountId must be 12 digits" })
        .optional(),
      /** The role of a Quick_Connect Cloud_Connection (keyless-connections design choice 3). */
      roleName: nonBlank("The AWS roleName").optional(),
    })
    .optional(),
  credentials: z.strictObject({ clientSecret: adminSecretValueSchema.optional() }).optional(),
});

/**
 * The Azure read credentials (design choice 18): the service principal with reader access and the
 * subscription.
 */
export const adminAzureCredentialsSchema = z.strictObject({
  tenantId: adminSecretValueSchema.optional(),
  clientId: adminSecretValueSchema.optional(),
  clientSecret: adminSecretValueSchema.optional(),
  subscriptionId: adminSecretValueSchema.optional(),
});

/**
 * The Azure Cloud_Sign_In settings (design choices 11 and 18): the tenant and the client of the
 * Entra app registration for the User sign-in, and the app's client secret where it uses one.
 */
export const adminAzureCloudSignInSchema = z.strictObject({
  options: z
    .strictObject({
      tenantId: nonBlank("The Cloud_Sign_In tenantId").optional(),
      clientId: nonBlank("The Cloud_Sign_In clientId").optional(),
      /** The subscription of a Quick_Connect Cloud_Connection (keyless-connections design choice 3). */
      subscriptionId: nonBlank("The Cloud_Sign_In subscriptionId").optional(),
    })
    .optional(),
  credentials: z.strictObject({ clientSecret: adminSecretValueSchema.optional() }).optional(),
});

/**
 * The fields of an AWS or Azure admin request that keyless-connections adds (design choices 3
 * and 5): the Connection_Kind, absent meaning `stored-key` so that the requests of before keep
 * their meaning, and the ConnectionDraft whose Cloud_Sign_In the create request takes over. Both
 * stay absent where the request gives none, so a request without them parses as before.
 */
const adminKeylessShape = {
  connectionKind: z
    .enum(CONNECTION_KINDS, {
      error: `connectionKind must be one of ${CONNECTION_KINDS.join(", ")}`,
    })
    .optional(),
  draftId: nonBlank("A ConnectionDraft identifier").optional(),
};

/**
 * A create or change request for a Cloud_Connection (administration design choice 4). The
 * Simulated_Adapter settings reuse `simulatedSettingsConfigSchema`, so the same source checks
 * their shape and ranges (Req 1.2, 1.12); where present, they are given whole. The Extension
 * simulation counts are checked by the Extension_Registry's count check. An AWS request has no
 * endpoint, because the EC2 client derives it from the Region; an Azure request sets one only for
 * a sovereign cloud (design choice 18).
 */
export const adminConnectionRequestSchema = z.discriminatedUnion(
  "adapterType",
  [
    z.strictObject({
      ...adminRequestShape,
      adapterType: z.literal("simulated"),
      endpoint: nonBlank("A Cloud_Connection endpoint").optional(),
      simulated: simulatedSettingsConfigSchema.optional(),
      credentials: adminCredentialsSchema.optional(),
      cloudSignIn: z
        .strictObject({
          options: adminSignInOptionsSchema.optional(),
          credentials: adminCredentialsSchema.optional(),
        })
        .optional(),
    }),
    z.strictObject({
      ...adminRequestShape,
      ...adminKeylessShape,
      adapterType: z.literal("aws"),
      credentials: adminAwsCredentialsSchema.optional(),
      cloudSignIn: adminAwsCloudSignInSchema.optional(),
      /** The Activity_Interval in whole seconds; absent keeps the stored value (Req 26.1, 26.2). */
      activityIntervalSeconds: activityIntervalSeconds("aws").optional(),
    }),
    z.strictObject({
      ...adminRequestShape,
      ...adminKeylessShape,
      adapterType: z.literal("azure"),
      endpoint: webUrl("The Azure endpoint").optional(),
      credentials: adminAzureCredentialsSchema.optional(),
      cloudSignIn: adminAzureCloudSignInSchema.optional(),
      /** The Activity_Interval in whole seconds; absent keeps the stored value (Req 26.1, 26.2). */
      activityIntervalSeconds: activityIntervalSeconds("azure").optional(),
    }),
  ],
  { error: (issue) => (issue.code === "invalid_union" ? ADAPTER_TYPE_MESSAGE : undefined) },
);

// ---------------------------------------------------------------------------------------------
// Configured Health_Rules
// ---------------------------------------------------------------------------------------------

/** The comparisons of a Health_Rule condition. */
export const HEALTH_CONDITION_OPERATORS = [
  "equals",
  "notEquals",
  "oneOf",
  "greaterThan",
  "greaterThanOrEqual",
  "lessThan",
  "lessThanOrEqual",
] as const;

/** The comparison of a Health_Rule condition. */
export type HealthConditionOperator = (typeof HEALTH_CONDITION_OPERATORS)[number];

const conditionScalarSchema = z.union([z.string(), z.number(), z.boolean()], {
  error: "A condition value must be a string, a number, or a boolean",
});
const conditionSignal = text("The Health_Signal of a condition");
const numericConditionMessage = "The value of a numeric comparison must be a number";

/**
 * One condition of a configured Health_Rule: a comparison of the value of one named input
 * Health_Signal of the item. `equals` and `notEquals` compare with one scalar, `oneOf` holds where
 * the value is one of the listed scalars, and the other comparisons hold where the value is a
 * number on that side of `value`. A condition on a Health_Signal that the item lacks, or whose
 * value is a list, does not hold.
 */
export const configuredHealthConditionSchema = z.discriminatedUnion(
  "op",
  [
    z.strictObject({
      signal: conditionSignal,
      op: z.enum(["equals", "notEquals"]),
      value: conditionScalarSchema,
    }),
    z.strictObject({
      signal: conditionSignal,
      op: z.literal("oneOf"),
      value: z
        .array(conditionScalarSchema, { error: "The value of oneOf must be a list of values" })
        .min(1, { error: "The value of oneOf must list at least one value" }),
    }),
    z.strictObject({
      signal: conditionSignal,
      op: z.enum(["greaterThan", "greaterThanOrEqual", "lessThan", "lessThanOrEqual"]),
      value: z.number({ error: numericConditionMessage }),
    }),
  ],
  {
    error: (issue) =>
      issue.code === "invalid_union"
        ? `op must be one of ${HEALTH_CONDITION_OPERATORS.join(", ")}`
        : undefined,
  },
);

/** The issue message of a Health_Rule summary outside its length (hall-polish Req 11.14). */
const healthRuleSummaryMessage = `The summary of a Health_Rule must be a string of ${HEALTH_RULE_SUMMARY_MIN_LENGTH} to ${HEALTH_RULE_SUMMARY_MAX_LENGTH} characters`;

/**
 * One configured Health_Rule (Req 4.12; design choice 9): its identifier, which a HealthReason
 * records; the entity kinds, Component_Kinds, or Link_Kinds that it applies to; conditions, all of
 * which hold where the rule matches; the resulting Health_State; and an optional plain summary.
 * The Health_Aggregator evaluates the configured rules that list an item's kind in file order,
 * before the default rules.
 */
export const configuredHealthRuleSchema = z.strictObject({
  id: text("A Health_Rule identifier").transform((value) => value as HealthRuleId),
  kinds: z
    .array(
      text("A Health_Rule kind").transform((value) => value as KindName),
      {
        error: "The kinds of a Health_Rule must be a list of kind names",
      },
    )
    .min(1, { error: "A Health_Rule must list at least one kind that it applies to" }),
  conditions: z
    .array(configuredHealthConditionSchema, {
      error: "The conditions of a Health_Rule must be a list",
    })
    .min(1, { error: "A Health_Rule must have at least one condition" }),
  result: z.enum(SEVERITY_ORDER, {
    error: `The result of a Health_Rule must be one of ${SEVERITY_ORDER.join(", ")}`,
  }),
  /** A plain summary of the rule, which a notification shows as its reason (hall-polish Req 11.14). */
  summary: z
    .string({ error: healthRuleSummaryMessage })
    .min(HEALTH_RULE_SUMMARY_MIN_LENGTH, { error: healthRuleSummaryMessage })
    .max(HEALTH_RULE_SUMMARY_MAX_LENGTH, { error: healthRuleSummaryMessage })
    .optional(),
});

const healthRulesSchema = z
  .array(configuredHealthRuleSchema, { error: "healthRules must be a list" })
  .superRefine((rules, context) => {
    const seen = new Set<string>();
    rules.forEach((rule, index) => {
      if (seen.has(rule.id)) {
        context.addIssue({
          code: "custom",
          path: [index, "id"],
          message: `The Health_Rule identifier "${rule.id}" is given to more than one Health_Rule`,
        });
      }
      seen.add(rule.id);
    });
  });

// ---------------------------------------------------------------------------------------------
// Extensions, server, and storage
// ---------------------------------------------------------------------------------------------

/**
 * The section of one Extension, by Extension name. `enabled` absent means the declaration's
 * `enabledByDefault` (Req 9.33). The Extension_Registry checks each setting against its declared
 * range and uses the declared default for a setting that is absent (Req 9.25, 9.26).
 */
export const extensionConfigSchema = z.strictObject({
  enabled: z.boolean({ error: "Whether an Extension is enabled must be true or false" }).optional(),
  settings: z
    .record(
      text("An Extension setting name"),
      z.number({ error: "An Extension setting must be a number" }),
    )
    .default({}),
});

const COMPUTE_RACK_KIND_SETTINGS: Readonly<Record<string, string>> = {
  [COMPUTE_KINDS.hostRack]: "hostSlotsPerRack",
  [COMPUTE_KINDS.vmRack]: "vmSlotsPerRack",
};

/**
 * The number of Rack_Slots of each Rack_Kind of an Extension, by Rack_Kind name (Req 9.2). The
 * Extension_Registry checks the range (Req 9.7). Host_Rack and VM_Rack are set through
 * Host_Slots_Per_Rack and VM_Slots_Per_Rack instead (design choice 16).
 */
const rackKindSlotsSchema = z
  .record(
    text("A Rack_Kind name"),
    z.int({ error: "The number of Rack_Slots of a Rack_Kind must be a whole number" }),
  )
  .superRefine((slots, context) => {
    for (const rackKind of Object.keys(slots)) {
      const setting = COMPUTE_RACK_KIND_SETTINGS[rackKind];
      if (setting !== undefined) {
        context.addIssue({
          code: "custom",
          path: [rackKind],
          message: `The number of Rack_Slots of ${rackKind} is set through ${setting}`,
        });
      }
    }
  });

/** An absolute `http` or `https` URL, with a message that names what the URL is. */
function webUrl(subject: string) {
  return z.url({
    protocol: /^https?$/,
    error: `${subject} must be an absolute http or https URL`,
  });
}

/**
 * The TLS settings of the server (access-and-audit Req 1.9; design choice 14): the file of the
 * PEM certificate chain, which is a path and no secret, and the private key as a credential, so a
 * plain-text key is a startup fault like every plain-text credential.
 */
export const tlsConfigSchema = z.strictObject({
  certificateFile: text("The TLS certificate file"),
  privateKey: credentialConfigSchema,
});

/**
 * The proxies whose `X-Forwarded-For` the server trusts for the client IP address
 * (access-and-audit design choice 18): `false`, the default, trusts none, so the client IP address
 * is the TCP peer; a list names the addresses of the trusted proxies.
 */
export const trustProxyConfigSchema = z.union(
  [
    z.literal(false),
    z
      .array(text("A trusted proxy address"))
      .min(1, { error: "The list of trusted proxies must name at least one address" }),
  ],
  { error: "trustProxy must be false or a list of proxy addresses" },
);

/**
 * Where the HTTP and WebSocket server listens, and what else it serves. The default binds to the
 * loopback interface only.
 */
export const serverConfigSchema = z.strictObject({
  host: text("The server host").default("127.0.0.1"),
  port: rangedNumber({ setting: "The server port", min: 0, max: 65_535, whole: true }).default(
    8080,
  ),
  /**
   * The directory of the built Rackwalk_Client, which the server serves at `/` (hall-view design,
   * "Backend and contract changes this spec requires"). Named here so the backend does not depend
   * on the client package; absent means the server serves no client.
   */
  clientAssetsDir: text("The client assets directory").optional(),
  /**
   * The URL at which Users reach Rackwalk, whose origin the redirects and the Origin check use
   * (access-and-audit design choices 3 and 4). The ConfigLoader requires `https` outside tests.
   */
  publicUrl: webUrl("The server publicUrl").optional(),
  /** The trusted proxies (access-and-audit design choice 18). */
  trustProxy: trustProxyConfigSchema.default(false),
  /** The TLS settings; the ConfigLoader requires them outside tests (access-and-audit Req 1.9). */
  tls: tlsConfigSchema.optional(),
});

// ---------------------------------------------------------------------------------------------
// Access and audit (access-and-audit spec)
// ---------------------------------------------------------------------------------------------

/** The scopes that the Auth_Service asks the Identity_Provider for where none are configured. */
export const DEFAULT_IDENTITY_PROVIDER_SCOPES = ["openid", "profile", "email"] as const;

/** The claims of the ID token that may hold the displayed name, tried in order (design choice 1). */
export const DEFAULT_DISPLAY_NAME_CLAIMS = ["name", "preferred_username", "email"] as const;

/**
 * The Identity_Provider settings (access-and-audit Req 5.1, 5.3, 5.4; design choice 1): the issuer
 * of the OpenID Connect discovery, the client identifier, the client secret as a credential, the
 * scopes, the claim that holds the User's groups, and the claims that may hold the displayed name.
 */
export const identityProviderConfigSchema = z.strictObject({
  issuer: webUrl("The Identity_Provider issuer"),
  clientId: text("The Identity_Provider client identifier"),
  clientSecret: credentialConfigSchema,
  scopes: z
    .array(text("An Identity_Provider scope"))
    .refine((scopes) => scopes.includes("openid"), {
      error: 'The Identity_Provider scopes must include "openid"',
    })
    .default([...DEFAULT_IDENTITY_PROVIDER_SCOPES]),
  groupsClaim: text("The Identity_Provider groups claim").default("groups"),
  displayNameClaims: z
    .array(text("An Identity_Provider displayed name claim"))
    .min(1, { error: "displayNameClaims must name at least one claim" })
    .default([...DEFAULT_DISPLAY_NAME_CLAIMS]),
});

const roleGroupList = (role: string) =>
  z.array(text(`An Identity_Provider group of the Role ${role}`)).default([]);

/**
 * The Identity_Provider groups of each Role (access-and-audit Req 1.3, 1.4, 5.1). A group may be
 * listed under both Roles, which gives Administrator. The ConfigLoader reports a mapping that
 * names no group, since nobody could sign in.
 */
export const roleGroupsConfigSchema = z.strictObject({
  Member: roleGroupList("Member"),
  Administrator: roleGroupList("Administrator"),
});

/**
 * The access section (access-and-audit Req 5.1, 5.2). Optional in the schema, like
 * `identityProvider` inside it, so the ConfigLoader reports an absent one by its setting name.
 */
export const accessConfigSchema = z.strictObject({
  identityProvider: identityProviderConfigSchema.optional(),
  roleGroups: roleGroupsConfigSchema.prefault({}),
  sessionIdleTimeoutMinutes: rangedNumber(R.sessionIdleTimeout).default(
    R.sessionIdleTimeout.default,
  ),
  sessionMaxLifetimeHours: rangedNumber(R.sessionMaxLifetime).default(R.sessionMaxLifetime.default),
});

/**
 * The audit output (access-and-audit Req 4.6, 5.6; design choice 12): a JSON Lines file that the
 * Rackwalk_Backend appends to, or the standard output.
 */
export const auditOutputConfigSchema = z.union(
  [
    z.strictObject({ file: text("The audit output file") }),
    z.strictObject({ stdout: z.literal(true) }),
  ],
  { error: 'The audit output must be { "file": "<path>" } or { "stdout": true }' },
);

/**
 * The audit section. `output` is optional in the schema, so the ConfigLoader reports an absent one
 * by its setting name (access-and-audit Req 5.6).
 */
export const auditConfigSchema = z.strictObject({
  output: auditOutputConfigSchema.optional(),
});

/**
 * The SQLite file of the durable storage (design choice 3), and the key under which the
 * credentials of saved Cloud_Connections are encrypted (administration design choice 1).
 */
export const storageConfigSchema = z.strictObject({
  sqlitePath: text("The SQLite file path").default("rackwalk.sqlite"),
  /**
   * The 32-byte AES-256-GCM key, base64, as a credential (administration design.md, "Backend_
   * Configuration addition"). A plain-text key parses to the plain-text marker, so startup stops
   * as for every plain-text credential (hall-model Req 1.18). Needed only where a saved
   * Cloud_Connection has a credential.
   */
  credentialKey: credentialConfigSchema.optional(),
});

/** The directory whose files `store` Secret_References name (design.md, "ConfigLoader"). */
export const secretStoreConfigSchema = z.strictObject({
  directory: text("The secret store directory"),
});

// ---------------------------------------------------------------------------------------------
// Connection_Kinds (keyless-connections design choice 4)
// ---------------------------------------------------------------------------------------------

/** The values of the Stored_Keys_Setting; absent means `allowed` (keyless-connections Req 3.5). */
export const STORED_KEYS_SETTINGS = ["allowed", "refused"] as const;

/**
 * Always_On on AWS (keyless-connections Req 2.14): the ARN of the Rackwalk_AWS_Role, which the
 * trust policy names, and the S3 URL of the published Reader_Template. The ConfigLoader checks the
 * ARN pattern and the S3 URL form and names the setting on failure.
 */
export const connectionKindsAwsConfigSchema = z.strictObject({
  rackwalkRoleArn: text("connectionKinds.aws.rackwalkRoleArn"),
  readerTemplateUrl: text("connectionKinds.aws.readerTemplateUrl"),
});

/** The issue message of a Rackwalk_Entra_App that names both credentials or neither. */
export const ENTRA_APP_CREDENTIAL_MESSAGE =
  "connectionKinds.azure.entraApp needs exactly one of certificate and clientSecret";

/**
 * The Rackwalk_Entra_App (keyless-connections Req 2.18, 2.20): its client ID, and exactly one
 * credential, a certificate (a PEM with the certificate and its private key) or a client secret,
 * each a Secret_Reference. A plain-text value parses to the plain-text marker, for which the
 * ConfigLoader aborts startup.
 */
export const entraAppConfigSchema = z
  .strictObject({
    clientId: text("connectionKinds.azure.entraApp.clientId"),
    certificate: credentialConfigSchema.optional(),
    clientSecret: credentialConfigSchema.optional(),
  })
  .refine((app) => (app.certificate === undefined) !== (app.clientSecret === undefined), {
    error: ENTRA_APP_CREDENTIAL_MESSAGE,
  });

/**
 * The `connectionKinds` section of the Backend_Configuration (keyless-connections design choice
 * 4): the Stored_Keys_Setting, Always_On on AWS, and the Rackwalk_Entra_App. Strict, so a
 * misspelled setting inside it is refused.
 */
export const connectionKindsConfigSchema = z.strictObject({
  storedKeys: z
    .enum(STORED_KEYS_SETTINGS, {
      error: `connectionKinds.storedKeys must be one of ${STORED_KEYS_SETTINGS.join(", ")}`,
    })
    .optional(),
  aws: connectionKindsAwsConfigSchema.optional(),
  azure: z.strictObject({ entraApp: entraAppConfigSchema.optional() }).optional(),
});

// ---------------------------------------------------------------------------------------------
// The Backend_Configuration
// ---------------------------------------------------------------------------------------------

/**
 * The Backend_Configuration file (design choice 1). Every section is optional and takes its
 * default; an unknown key is rejected, so a misspelled setting does not pass unnoticed.
 */
export const backendConfigSchema = z.strictObject({
  server: serverConfigSchema.prefault({}),
  storage: storageConfigSchema.prefault({}),
  secretStore: secretStoreConfigSchema.optional(),
  refreshIntervalSeconds: rangedNumber(R.refreshInterval).default(R.refreshInterval.default),
  hostSlotsPerRack: rangedNumber(R.hostSlotsPerRack).default(R.hostSlotsPerRack.default),
  vmSlotsPerRack: rangedNumber(R.vmSlotsPerRack).default(R.vmSlotsPerRack.default),
  racksPerRow: rangedNumber(R.racksPerRow).default(R.racksPerRow.default),
  /** The Operation_Timeout (vm-operations Req 5.21). */
  operationTimeoutSeconds: rangedNumber(R.operationTimeout).default(R.operationTimeout.default),
  rackKindSlots: rackKindSlotsSchema.default({}),
  healthRules: healthRulesSchema.default([]),
  extensions: z.record(text("An Extension name"), extensionConfigSchema).default({}),
  cloudConnections: z
    .array(cloudConnectionConfigSchema, { error: "cloudConnections must be a list" })
    .default([]),
  /** Sign-in, Roles, and Sessions (access-and-audit Req 5.1, 5.2). */
  access: accessConfigSchema.optional(),
  /** The Audit_Log output (access-and-audit Req 5.6). */
  audit: auditConfigSchema.optional(),
  /** The Connection_Kinds that the deployment offers (keyless-connections design choice 4). */
  connectionKinds: connectionKindsConfigSchema.optional(),
});

/** The Backend_Configuration as the file gives it, before defaults. */
export type BackendConfigInput = z.input<typeof backendConfigSchema>;

/**
 * The Backend_Configuration after the schema: defaults filled in, core settings in range, and
 * credentials as Secret_References or plain-text markers. The ConfigLoader's checks follow.
 */
export type BackendConfig = z.output<typeof backendConfigSchema>;

/** One Cloud_Connection of the parsed Backend_Configuration. */
export type CloudConnectionConfig = z.output<typeof cloudConnectionConfigSchema>;

/** The plaintext credentials or Cloud_Sign_In secrets of an admin request, by setting name. */
export type AdminCredentials = z.output<typeof adminCredentialsSchema>;

/** A create or change request for a Cloud_Connection, after the schema. */
export type AdminConnectionRequest = z.output<typeof adminConnectionRequestSchema>;

/** The Simulated_Adapter settings of one Cloud_Connection, in seconds and per minute. */
export type SimulatedSettingsConfig = z.output<typeof simulatedSettingsConfigSchema>;

/**
 * One condition of a configured Health_Rule, which is data. `HealthCondition` in `extension.ts` is
 * the condition function of a default Health_Rule.
 */
export type ConfiguredHealthCondition = z.output<typeof configuredHealthConditionSchema>;

/** One configured Health_Rule. */
export type ConfiguredHealthRule = z.output<typeof configuredHealthRuleSchema>;

/** The section of one Extension. */
export type ExtensionConfig = z.output<typeof extensionConfigSchema>;

/** Where the server listens. */
export type ServerConfig = z.output<typeof serverConfigSchema>;

/** The TLS settings of the server. */
export type TlsConfig = z.output<typeof tlsConfigSchema>;

/** The Cloud_Sign_In settings of one Cloud_Connection. */
export type CloudSignInConfig = z.output<typeof cloudSignInConfigSchema>;

/** The access section: the Identity_Provider, the groups of each Role, and the Session limits. */
export type AccessConfig = z.output<typeof accessConfigSchema>;

/** The Identity_Provider settings. */
export type IdentityProviderConfig = z.output<typeof identityProviderConfigSchema>;

/** The Identity_Provider groups of each Role. */
export type RoleGroupsConfig = z.output<typeof roleGroupsConfigSchema>;

/** The audit section. */
export type AuditConfig = z.output<typeof auditConfigSchema>;

/** The audit output: a file or the standard output. */
export type AuditOutputConfig = z.output<typeof auditOutputConfigSchema>;

/** The `connectionKinds` section. */
export type ConnectionKindsConfig = z.output<typeof connectionKindsConfigSchema>;

/** The Rackwalk_Entra_App settings. */
export type EntraAppConfig = z.output<typeof entraAppConfigSchema>;

/** The Stored_Keys_Setting. */
export type StoredKeysSetting = (typeof STORED_KEYS_SETTINGS)[number];

// ---------------------------------------------------------------------------------------------
// Compile-time checks
// ---------------------------------------------------------------------------------------------

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ParsedConfigIsJson = ExpectTrue<IsJson<BackendConfig>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type AdapterTypesMatch = ExpectTrue<Same<(typeof CLOUD_ADAPTER_TYPES)[number], CloudAdapterType>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type AdapterTypeOutputMatches = ExpectTrue<
  Same<CloudConnectionConfig["adapterType"], CloudAdapterType>
>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type AdminAdapterTypeMatches = ExpectTrue<
  Same<AdminConnectionRequest["adapterType"], CloudAdapterType>
>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type CredentialOutputMatches = ExpectTrue<
  Same<z.output<typeof credentialConfigSchema>, CredentialConfig>
>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type RuleResultIsHealthState = ExpectTrue<Same<ConfiguredHealthRule["result"], HealthState>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type OperatorsMatch = ExpectTrue<Same<ConfiguredHealthCondition["op"], HealthConditionOperator>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ConditionValuesAreScalars = ExpectTrue<
  ConfiguredHealthCondition["value"] extends FieldScalar | FieldScalar[] ? true : false
>;
