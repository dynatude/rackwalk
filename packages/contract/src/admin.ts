// The JSON shapes that the admin routes of the Rackwalk_Backend send and the Rackwalk_Client reads
// (administration design, "AdministrationService", "Admin routes", "AdministratorRecords").
//
// A ConnectionView describes one Cloud_Connection without any credential value (Req 1.10, 1.17):
// it names the credentials and Cloud_Sign_In secrets that the Cloud_Connection holds, never their
// values or their Secret_References. The records response carries the backend's own problem types
// (`StoredLayoutProblem`, `StateSyncProblem`) as `AdminBackendProblem`, a JSON type that those
// backend types satisfy, so the contract does not depend on the backend.
import type { z } from "zod";
import type {
  CloudAdapterType,
  ConnectionKind,
  SecretReference,
  SimSettings,
} from "./connection.js";
import type { ExpectTrue, IsJson } from "./json.js";
import type { ConnectionId, DataHallId, FeatureId } from "./keys.js";
import type {
  ActivityReadFailed,
  ConsoleLinkRefused,
  LayoutEntrySkipped,
  LayoutIdentifierUnmatched,
  LayoutRePlaced,
  RecordedProblem,
  UnmatchedHealthSignals,
} from "./records.js";
import type { adminConnectionRequestSchema } from "./schemas/backend-config.js";

// ---------------------------------------------------------------------------------------------
// Cloud_Connections
// ---------------------------------------------------------------------------------------------

/** The Cloud_Sign_In settings of a Cloud_Connection, as an Administrator sees them. */
export interface ConnectionSignInView {
  /** The scalar options of the Cloud_Sign_In flow, which are no secrets. */
  options: Record<string, string | number | boolean>;
  /** The setting names of the Cloud_Sign_In secrets that hold a value; never the values. */
  secretNames: string[];
}

/** One Cloud_Connection as the admin routes show it, with no credential value (Req 1.10). */
export interface ConnectionView {
  id: ConnectionId;
  name: string;
  adapterType: CloudAdapterType;
  endpoint?: string;
  /** Present exactly when `adapterType` is `simulated`; holds its Activity_Interval. */
  simSettings?: SimSettings;
  /**
   * The Activity_Interval of an AWS or Azure Cloud_Connection in whole seconds, 0 or 300 to 3,600
   * (hall-polish Req 26.1; decisions item 15). Absent for a simulated Cloud_Connection.
   */
  activityIntervalSeconds?: number;
  /** The Capability_Set items removed for the Cloud_Connection (Req 1.12). */
  capabilityRemovals: FeatureId[];
  /** The types of resources left out (Req 1.19). */
  excludedResourceTypes: string[];
  /** The setting names of the credentials that hold a value; never the values. */
  credentialNames: string[];
  /** Present where the Cloud_Connection has Cloud_Sign_In settings. */
  cloudSignIn?: ConnectionSignInView;
  /**
   * Whether the Backend_Configuration defines the Cloud_Connection, so the admin routes cannot
   * change or delete it (Req 1.8).
   */
  definedInConfiguration: boolean;
  /**
   * The Connection_Kind of a saved AWS or Azure Cloud_Connection (keyless-connections design
   * choice 3). Absent for a simulated or a Backend_Configuration Cloud_Connection.
   */
  connectionKind?: ConnectionKind;
  /**
   * Present, and `true`, where the Cloud_Connection holds a stored key and the Stored_Keys_Setting
   * refuses stored keys (keyless-connections design choice 14): it keeps reading, and the panel
   * asks the Administrator to change its Connection_Kind or delete it.
   */
  storedKeysRefused?: true;
}

/** Always_On on AWS as the connection form shows it (keyless-connections design choices 10, 16). */
export interface AwsAlwaysOnSetupView {
  /** The ARN of the Rackwalk_AWS_Role, the principal that the Reader_Template trusts. */
  rackwalkRoleArn: string;
  /** The deployment's ExternalId; not a secret, and the same for every Cloud_Connection. */
  externalId: string;
  /** The CloudFormation quick-create link of the Reader_Template. */
  quickCreateLink: string;
  /** The trust policy text of the reader role. */
  trustPolicy: string;
  /** The read policy text of the reader role. */
  readPolicy: string;
}

/** The Rackwalk_Entra_App as the connection form shows it (keyless-connections design choice 16). */
export interface AzureEntraAppSetupView {
  /** The application (client) ID of the Rackwalk_Entra_App. */
  clientId: string;
  /** The redirect URI registered on the Rackwalk_Entra_App, `<publicUrl>/auth/cloud/callback`. */
  redirectUri: string;
}

/**
 * The answer of `GET /api/admin/connection-setup` (keyless-connections design choice 16): which
 * Connection_Kinds the deployment offers and what the form shows for each. It holds no
 * credential and no Secret_Reference.
 */
export interface ConnectionSetupView {
  /** Whether the Stored_Keys_Setting allows stored keys (absent setting: allowed). */
  storedKeysAllowed: boolean;
  /** Always_On on AWS, or `null` where the Backend_Configuration does not set it up. */
  aws: { alwaysOn: AwsAlwaysOnSetupView | null };
  /** The Rackwalk_Entra_App, or `null` where the Backend_Configuration names none. */
  azure: { entraApp: AzureEntraAppSetupView | null };
}

/**
 * The answer of `POST /api/admin/connection-drafts` (keyless-connections design choice 5): the
 * ConnectionDraft and the identifier allocated for the Cloud_Connection it may become.
 */
export interface ConnectionDraftCreated {
  draftId: string;
  connectionId: ConnectionId;
}

/** The result of testing a Cloud_Connection's settings against the provider (Req 1.5). */
export type AdminTestResult = { ok: true } | { ok: false; providerError: string };

/** What a create or change answers: the saved Cloud_Connection and its authentication (Req 1.4). */
export interface ConnectionSaved {
  connection: ConnectionView;
  authentication: AdminTestResult;
}

/**
 * The body of a create, change, or test request (design choice 4), as the Rackwalk_Client sends
 * it: the input of `adminConnectionRequestSchema`. A change holds only the fields to change, so
 * an absent credential keeps the stored one (Req 1.3).
 */
export type AdminConnectionRequestBody = z.input<typeof adminConnectionRequestSchema>;

// ---------------------------------------------------------------------------------------------
// Errors of the admin routes
// ---------------------------------------------------------------------------------------------

/** Why an admin request did not take effect (administration design, "Admin-request faults"). */
export type AdminErrorKind =
  | "invalid-request"
  | "defined-in-configuration"
  | "not-found"
  | "upload-not-found"
  | "data-hall-not-found"
  | "credential-key-unavailable"
  | "audit-unavailable"
  | "change-failed"
  /** The Stored_Keys_Setting refuses the stored key of the request (keyless-connections Req 2.22). */
  | "stored-keys-refused"
  /** An Azure Always_On request without a matching ownership check (keyless-connections Req 2.19). */
  | "ownership-not-verified"
  /** The Session holds no completed ConnectionDraft of the `draftId` (keyless-connections Req 2.6). */
  | "draft-not-found"
  /** The deployment does not offer the Connection_Kind of the request (keyless-connections Req 2.5). */
  | "kind-not-offered";

/** One reason why a create, change, or test request is invalid; names no value (Req 1.12). */
export interface AdminRequestIssueBody {
  /** The path of the field at fault, where the issue concerns one. */
  path?: (string | number)[];
  message: string;
}

/**
 * The error body of an admin request that did not take effect: the Fastify-shaped fields, the
 * kind, and the fields that the kind carries. Every message is fixed text of the backend.
 */
export interface AdminErrorBody {
  statusCode: number;
  error: string;
  message: string;
  kind?: AdminErrorKind;
  /** The issues of an `invalid-request` (400), each with the field and the rule or range. */
  issues?: AdminRequestIssueBody[];
  /** The Data_Hall of a `data-hall-not-found` (404; Req 3.19, 5.10). */
  connectionId?: ConnectionId;
  regionName?: string;
  /** The reason of a `change-failed` (500; Req 4.3). */
  reason?: string;
}

// ---------------------------------------------------------------------------------------------
// Layout_Definition and Topology_Definition uploads
// ---------------------------------------------------------------------------------------------

/** One error of an uploaded Layout_Definition or Topology_Definition file; it never quotes the file. */
export interface AdminUploadError {
  /** What is wrong. */
  reason: string;
  /** The path of the field at fault, where the error concerns a value. */
  path?: (string | number)[];
  /** The line, from 1, where the file is not well-formed JSON. */
  line?: number;
  /** The column, from 1, where the file is not well-formed JSON. */
  column?: number;
}

/**
 * The result of an upload (Req 3.1, 5.1): a valid file waits under the token until it is applied
 * (design choice 6), or the errors that make it invalid.
 */
export type AdminUploadResult =
  | { valid: true; token: string }
  | { valid: false; errors: AdminUploadError[] };

// ---------------------------------------------------------------------------------------------
// Records shown to Administrators
// ---------------------------------------------------------------------------------------------

/**
 * A problem that a backend component records in a shape of its own (`StoredLayoutProblem` of
 * `storage/storage.ts`, `StateSyncProblem` of `sync/state-sync.ts`), as the records response
 * carries it. Every backend problem of those types satisfies this type; any further fields of
 * theirs travel too.
 */
export interface AdminBackendProblem {
  kind: string;
  connectionId: ConnectionId;
  /** The Data_Hall concerned, where the problem names one. */
  dataHall?: DataHallId;
  /** A human-readable description, without any credential value. */
  problem: string;
}

/** One record shown to Administrators, by the component that holds it (design choice 15). */
export type AdminRecord =
  | { source: "inventory"; problem: RecordedProblem }
  | { source: "health"; problem: UnmatchedHealthSignals }
  | { source: "layout"; problem: LayoutEntrySkipped | LayoutIdentifierUnmatched }
  | { source: "stored-layout"; problem: AdminBackendProblem }
  | { source: "state-sync"; problem: AdminBackendProblem }
  /** An address that a Provider_Support built outside the Console_Link rules (hall-polish Req 19.6). */
  | { source: "console-link"; problem: ConsoleLinkRefused }
  /** The one-time re-placement of a Data_Hall in the Middle_Out_Order (hall-polish Req 24.5). */
  | { source: "re-placed"; problem: LayoutRePlaced }
  /** A failed read of the Activity_Values of the Cloud_Connection (hall-polish Req 26.13). */
  | { source: "activity"; problem: ActivityReadFailed };

/** The records response of `GET /api/admin/records`, grouped per Cloud_Connection. */
export interface AdminRecordsResponse {
  byConnection: {
    connectionId: ConnectionId;
    connectionName: string;
    records: AdminRecord[];
  }[];
}

// ---------------------------------------------------------------------------------------------
// Compile-time checks
// ---------------------------------------------------------------------------------------------

/** `true` when a Secret_Reference appears at any depth of `T`, `false` otherwise. */
type HoldsSecretReference<T> = T extends SecretReference
  ? true
  : T extends string | number | boolean | null | undefined
    ? false
    : T extends readonly (infer E)[]
      ? HoldsSecretReference<E>
      : T extends object
        ? true extends { [K in keyof T]-?: HoldsSecretReference<T[K]> }[keyof T]
          ? true
          : false
        : false;

// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ConnectionViewIsJson = ExpectTrue<IsJson<ConnectionView>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type TestResultIsJson = ExpectTrue<IsJson<AdminTestResult>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ConnectionSavedIsJson = ExpectTrue<IsJson<ConnectionSaved>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ErrorBodyIsJson = ExpectTrue<IsJson<AdminErrorBody>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type UploadResultIsJson = ExpectTrue<IsJson<AdminUploadResult>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type RecordsResponseIsJson = ExpectTrue<IsJson<AdminRecordsResponse>>;
// A ConnectionView holds no Secret_Reference at any depth, and no field named for credentials
// other than the name lists.
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ConnectionViewHoldsNoSecretReference = ExpectTrue<
  HoldsSecretReference<ConnectionView> extends false ? true : false
>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ConnectionViewHasNoCredentialsField = ExpectTrue<
  "credentials" extends keyof ConnectionView | keyof ConnectionSignInView ? false : true
>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ConnectionSetupViewIsJson = ExpectTrue<IsJson<ConnectionSetupView>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ConnectionDraftCreatedIsJson = ExpectTrue<IsJson<ConnectionDraftCreated>>;
// The keyless-connections views hold no Secret_Reference at any depth and no credentials field.
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ConnectionSetupViewHoldsNoSecretReference = ExpectTrue<
  HoldsSecretReference<ConnectionSetupView> extends false ? true : false
>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ConnectionDraftCreatedHoldsNoSecretReference = ExpectTrue<
  HoldsSecretReference<ConnectionDraftCreated> extends false ? true : false
>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type SetupViewsHaveNoCredentialsField = ExpectTrue<
  "credentials" extends
    | keyof ConnectionSetupView
    | keyof AwsAlwaysOnSetupView
    | keyof AzureEntraAppSetupView
    | keyof ConnectionDraftCreated
    ? false
    : true
>;
// Self-tests of HoldsSecretReference, checked in every build.
// biome-ignore lint/correctness/noUnusedVariables: compile-time self-test, read by tsc only.
type FindsNestedSecretReference = ExpectTrue<
  HoldsSecretReference<{ outer?: { list: SecretReference[] } }>
>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time self-test, read by tsc only.
type IgnoresPlainData = ExpectTrue<
  HoldsSecretReference<{ names: string[]; options: Record<string, string> }> extends false
    ? true
    : false
>;
