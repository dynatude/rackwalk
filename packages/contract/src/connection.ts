// Cloud_Connections and their status (design.md, Data Models, "Cloud_Connection and status").
//
// A CloudConnection is the loaded form of one Cloud_Connection, as the ConfigLoader gives it after
// validation and range checks, with durations in milliseconds. It holds each credential as a
// Secret_Reference, never as a value: the Inventory_Service resolves the references and keeps the
// resolved values in the backend's memory only (Req 1.17, 1.18, 1.23). The CloudConnectionStatus
// travels to Rackwalk_Clients and holds scalar values only, none of them a credential.
import type { ProductionAdapterType } from "./extension.js";
import type { ExpectTrue, IsJson } from "./json.js";
import type { ConnectionId, FeatureId } from "./keys.js";

/**
 * A Backend_Configuration value that names where a credential is held, in place of the credential
 * (Req 1.17, 1.18; design choice 1). `env` names an environment variable, and `store` names a file
 * in the configured secrets directory. The configuration file wraps it as `{ "secretRef": ... }`.
 * `saved` names an encrypted credential of a Cloud_Connection saved through Cloud_Connection
 * management (administration design choice 2); only the Rackwalk_Backend creates it, never the
 * configuration file. Exactly one of the three is given.
 */
export type SecretReference =
  | { env: string; store?: never; saved?: never }
  | { store: string; env?: never; saved?: never }
  | { saved: string; env?: never; store?: never };

/** The type of a Cloud_Adapter: the Simulated_Adapter or one Production_Adapter. */
export type CloudAdapterType = "simulated" | ProductionAdapterType;

/** The Authentication_Failure_Period of a Simulated_Adapter (Req 1.25). */
export interface AuthenticationFailurePeriod {
  /** Milliseconds from the time the Inventory_Service loads or saves the Cloud_Connection. */
  start: number;
  /** The length of the period, in milliseconds. */
  length: number;
}

/**
 * The Simulated_Adapter settings of one Cloud_Connection (Req 1.5 to 1.14, 1.25, 1.26). A setting
 * that the Backend_Configuration leaves unset is absent where the requirements make it optional
 * ("WHERE ... is configured"). Rates are per minute; durations are milliseconds.
 */
export interface SimSettings {
  /** The random seed (Req 1.6). Absent where none is configured; one is then chosen at load. */
  seed?: number;
  /** The hide-Hosts setting (Req 1.14). Absent means off. */
  hideHosts?: boolean;
  /** The count of Regions of the Cloud_Connection (Req 1.5). */
  regionCount: number;
  /** The count of Availability_Zones in each Region. */
  availabilityZonesPerRegion: number;
  /** The count of Hosts in each Availability_Zone. */
  hostsPerAvailabilityZone: number;
  /** The count of VMs in each Availability_Zone. */
  vmsPerAvailabilityZone: number;
  /** Migration_Rate, 0 to 1,000 per minute (Req 1.7). */
  migrationRate?: number;
  /** Fault_Rate, 0 to 1,000 per minute (Req 1.8). */
  faultRate?: number;
  /** Fault_Duration, 1 to 86,400 seconds, given here in milliseconds (Req 1.9). */
  faultDuration?: number;
  /** Read_Failure_Percentage, 0 to 100 (Req 1.10). */
  readFailurePercentage?: number;
  /** Rate_Limit_Rate, 0 to 60 per minute (Req 1.11). */
  rateLimitRate?: number;
  authenticationFailurePeriod?: AuthenticationFailurePeriod;
  /**
   * Operation_Delay, 0 to 600 seconds, given here in milliseconds (administration Req 1.2, 1.12;
   * administration design choice 19). Stored now; vm-operations reads it.
   */
  operationDelay?: number;
  /**
   * Operation_Failure_Percentage, 0 to 100 (administration Req 1.2, 1.12; design choice 19).
   * Stored now; vm-operations reads it.
   */
  operationFailurePercentage?: number;
  /**
   * The Identity_Provider groups permitted to run Operations with this simulated Cloud_Connection
   * (administration Req 1.2; design choice 19). Stored now; vm-operations reads it.
   */
  operationPermittedGroups?: string[];
  /**
   * The counts that the settings configure for each Extension's simulation definition, by Extension
   * name and count name (Req 1.26, 1.28). A count that is absent takes the declared default.
   */
  extensionCounts: Record<string, Record<string, number>>;
  /**
   * The Activity_Interval, 0 or 10 to 3,600 seconds, given here in milliseconds (hall-polish
   * Req 26.1; decisions item 15). 0 turns the activity reads off. The ConfigLoader always sets it;
   * absent means the default of 60 seconds (`ACTIVITY_INTERVAL_DEFAULT_SECONDS.simulated`).
   */
  activityInterval?: number;
}

/**
 * The default Activity_Interval of each adapter type, in seconds (hall-polish glossary): on in the
 * Simulated_Adapter, off for the Production_Adapters (decisions item 34).
 */
export const ACTIVITY_INTERVAL_DEFAULT_SECONDS = {
  simulated: 60,
  production: 0,
} as const;

/**
 * The Activity_Interval of a Cloud_Connection in seconds (hall-polish Req 26.1): the value of its
 * adapter settings, or the default of its adapter type where they give none.
 */
export function activityIntervalSecondsOf(
  connection: Pick<CloudConnection, "adapterType" | "simSettings" | "activityInterval">,
): number {
  if (connection.adapterType === "simulated") {
    const configured = connection.simSettings?.activityInterval;
    return configured === undefined
      ? ACTIVITY_INTERVAL_DEFAULT_SECONDS.simulated
      : configured / 1_000;
  }
  return connection.activityInterval === undefined
    ? ACTIVITY_INTERVAL_DEFAULT_SECONDS.production
    : connection.activityInterval / 1_000;
}

/**
 * The Cloud_Sign_In settings of one Cloud_Connection, in loaded form (access-and-audit Req 3.12;
 * access-and-audit design choice 16): the scalar options that the Cloud_Sign_In flow of the adapter
 * type reads, and each secret among the settings by its name, as a Secret_Reference. The
 * Inventory_Service resolves these secrets together with the Cloud_Connection's own credentials and
 * hands the values to the Cloud_Sign_In flow only, never to the Cloud_Adapter's read requests.
 */
export interface CloudSignInSettings {
  options: Record<string, string | number | boolean>;
  credentials: Record<string, SecretReference>;
}

/**
 * The Connection_Kinds of a saved AWS or Azure Cloud_Connection (keyless-connections design,
 * choice 3): Quick_Connect reads with the Cloud_Identity of a signed-in User, Always_On reads
 * through a role or app without a stored key, and Stored_Key reads with a stored long-lived key.
 * A saved row from before the fix reads as `stored-key`.
 */
export const CONNECTION_KINDS = ["quick-connect", "always-on", "stored-key"] as const;

export type ConnectionKind = (typeof CONNECTION_KINDS)[number];

/** The loaded form of one Cloud_Connection. */
export interface CloudConnection {
  /** Given once, never changed, never given to another Cloud_Connection (Req 1.29, 1.30). */
  id: ConnectionId;
  /** The name that the Backend_Configuration gives the Cloud_Connection (Req 1.20). */
  name: string;
  adapterType: CloudAdapterType;
  endpoint?: string;
  /**
   * Each credential by its setting name, as a Secret_Reference (Req 1.17, 1.18). The Cloud_Adapter
   * uses the credentials for read requests only.
   */
  credentials: Record<string, SecretReference>;
  /** Present exactly when `adapterType` is `simulated` (Req 1.1). */
  simSettings?: SimSettings;
  /**
   * The Activity_Interval of an AWS or Azure Cloud_Connection, 0 or 300 to 3,600 seconds, given
   * here in milliseconds (hall-polish Req 26.1; decisions item 15). Absent for a simulated
   * Cloud_Connection, whose Activity_Interval is in `simSettings`; absent otherwise means the
   * default of 0, which turns the activity reads off.
   */
  activityInterval?: number;
  /**
   * The Capability_Set items that the Backend_Configuration removes for this Cloud_Connection
   * (Req 1.12). Empty by default.
   */
  capabilityRemovals: FeatureId[];
  /**
   * The types of resources, as the provider names them, for which the Cloud_Adapter reports no
   * entity of the fallback kind (Req 9.31). Empty by default.
   */
  excludedResourceTypes: string[];
  /**
   * The Cloud_Sign_In settings, present where the Backend_Configuration gives any. Each secret
   * among them counts as a credential of the Cloud_Connection (access-and-audit Req 3.12).
   */
  cloudSignIn?: CloudSignInSettings;
  /**
   * The Connection_Kind, present exactly for a saved AWS or Azure Cloud_Connection
   * (keyless-connections criterion 2.5). Absent for a Backend_Configuration Cloud_Connection and a
   * simulated one, so their loaded form stays as before the fix (criteria 3.5, 3.12).
   */
  connectionKind?: ConnectionKind;
}

/** The refresh and availability status of one Cloud_Connection, sent to Rackwalk_Clients (Req 8.7). */
export interface CloudConnectionStatus {
  /** Epoch ms of the last successful full refresh; null before the first one. */
  lastSuccessfulRefresh: number | null;
  /** The Refresh_Interval that applies to the Cloud_Connection, in milliseconds. */
  refreshInterval: number;
  /** Whether the most recent full refresh failed after the retries of Req 6.1. */
  readRequestsFailing: boolean;
  /** Whether the Cloud_Connection is marked Unavailable (Req 1.4, 1.23). */
  unavailable: boolean;
  /**
   * Present while `unavailable` is true: the problem text of the CloudConnectionError recorded with
   * the mark, which names a Secret_Reference at most and never holds a credential value.
   */
  unavailableError?: string;
  /**
   * Epoch ms of the last successful read of the Activity_Values; null before the first one
   * (hall-polish Req 26.14; decisions item 15). A failed read keeps the earlier time (Req 26.13).
   * Absent only in a status from a build before hall-polish.
   */
  lastActivityRead?: number | null;
  /**
   * The Activity_Interval of the Cloud_Connection in seconds, 0 where the activity reads are off,
   * by which the Rackwalk_Client judges the staleness of the Activity_Values (hall-polish
   * Req 26.18). Absent only in a status from a build before hall-polish.
   */
  activityIntervalSeconds?: number;
  /**
   * Present, and true, only while a Quick_Connect Cloud_Connection is in the No_Reader state: no
   * Session holds a Qualifying_Cloud_Identity, so no read is sent (keyless-connections
   * criterion 2.12; design choice 8). Absent for every other status, which therefore stays the same
   * as before the fix.
   */
  noReader?: true;
}

// ---------------------------------------------------------------------------------------------
// Compile-time checks
// ---------------------------------------------------------------------------------------------

// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ConnectionIsData = ExpectTrue<IsJson<CloudConnection>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type StatusIsJson = ExpectTrue<IsJson<CloudConnectionStatus>>;
// The status holds no object at any field, so it cannot carry credentials or a Secret_Reference.
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type StatusHoldsScalarsOnly = ExpectTrue<
  CloudConnectionStatus[keyof CloudConnectionStatus] extends
    | string
    | number
    | boolean
    | null
    | undefined
    ? true
    : false
>;
