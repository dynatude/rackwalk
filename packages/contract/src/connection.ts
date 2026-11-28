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
