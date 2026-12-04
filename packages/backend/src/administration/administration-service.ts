// The AdministrationService, Cloud_Connection management (administration design.md,
// "AdministrationService (backend)", "What administration adds to the existing flows", item 2,
// design choices 3, 4, 5, 8, 17, and 18, and Error Handling; Req 1.1 to 1.6, 1.8, 1.10, 1.12, 1.17,
// 1.19, 4.1 to 4.3).
//
// `connections()` lists the Backend_Configuration's Cloud_Connections, then the saved ones by
// identifier, each as a `ConnectionView`: the identifier and the settings, and each credential and
// Cloud_Sign_In secret by its setting name only (Req 1.10, 1.17).
//
// `create`, `change`, and `delete` take the request as the route received it and, in order:
// 1. Reject what cannot proceed before anything changes: a change or delete of a
//    Backend_Configuration Cloud_Connection (Req 1.8), an unknown identifier, a request that
//    `adminConnectionRequestSchema` rejects, a value of a Simulated_Adapter setting or a
//    simulation count outside its range, named with the setting, or the Extension and the count,
//    and the range (Req 1.12; `checkSimulationCounts`, design choice 4), a field that the adapter
//    type needs and that neither the request nor the stored Cloud_Connection gives (design
//    choice 18), an adapter type that the build does not provide, and a request that holds a
//    credential while no `storage.credentialKey` can be read as 32 bytes of base64.
// 2. Write the success Audit_Entry (outcome Accepted) and reject with the Audit_Log error, changing
//    nothing, where the write fails (Req 4.1, 4.2).
// 3. Change the stores and the running components (design, item 2). A create or change saves the
//    `SavedConnectionStore` row first, because `InventoryService.register` reads the credentials
//    through the `saved` Secret_References, whose ciphertexts must then exist; it then registers,
//    puts the Cloud_Connection into the State_Sync (a change removes the old entry and adds one with
//    the new adapter over the WorldState it had, so the new Change_Event subscription and read
//    gate take effect, and renames it where the name changed), loads it into the Search_Service,
//    adds it to the scheduler (a change replaces the entry, which drops the result of an attempt
//    of the old adapter in flight), and drops the HallDataService memo. A delete removes it from
//    the Inventory_Service, the scheduler, and the Search_Service, deletes the saved row and its
//    ciphertexts, the stored Layout of each of its Data_Halls, and its uploaded and applied
//    definitions (design choice 8), and removes it from the State_Sync last, with a `removal`
//    step that takes its Data_Halls off every client's Data_Hall list, so a delete that fails
//    before has announced nothing. Where a step fails, the steps already made are rolled back,
//    and the `-failed` Audit_Entry with the reason is written (Req 4.3).
// 4. After a create or change: one immediate refresh (`InventoryService.tick`, fed to the State_Sync
//    as the scheduler does), so the Data_Halls appear without waiting for the Refresh_Interval
//    (Req 1.3), and the report of an authentication of the Cloud_Connection's adapter, raced against
//    30 seconds: success, the provider error, or the provider-timeout error (Req 1.4). The refresh
//    runs in the background; `idle()` waits for it.
// Creates, changes, and deletes run one at a time, so two changes of one Cloud_Connection never
// interleave. The authentication reports are outside that queue.
//
// A change keeps every stored value the request leaves out, including each credential (Req 1.3).
// An AWS request that gives a roleArn drops a stored access key, and one that gives an access key
// drops a stored roleArn, because the two are alternatives (design choice 18). A change of the
// adapter type keeps the name, the Capability_Set removals, and the excluded resource types, and
// replaces every adapter-specific setting and secret with the request's. A change that gives no
// Simulated_Adapter settings keeps the seed in effect, so a rename shows the same simulated cloud.
//
// `test` builds a transient Cloud_Adapter, authenticates within 30 seconds, and discards it,
// changing nothing (Req 1.5; design choice 5). For a new Cloud_Connection it uses the request's
// values; for an existing one, its settings and its credentials, which the resolver reads through
// their Secret_References again, with the request's values over them, so no secret travels from
// the client for a field the Administrator did not change.
//
// Identifiers (design choice 3). A new Cloud_Connection gets a version-4 UUID that no
// Cloud_Connection, configured, saved, or deleted, has held; the save records it as used.
//
// Layout_Definitions and Topology_Definitions (Req 3, 5). An upload checks the file and the
// Data_Hall that it names and lets a valid file wait in the `DefinitionStore`, changing nothing. An
// apply writes the Audit_Entry first, puts the definition in effect for its Data_Hall, and then
// re-maps the Layout through `StateSync.applyDefinitions` (a Layout_Definition) or runs one
// immediate refresh (a Topology_Definition). An export prints the definition of a Data_Hall.
// `records()` serves the records of `collectRecords` (design choice 15).
//
// No result, error, Audit_Entry, or problem holds a credential value or a ciphertext. A thrown
// error is reported by its name only, since its message could hold anything. The clock and the
// timers come from `adapters/runtime.ts`.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  type AdminConnectionRequest,
  type AdminTestResult,
  type AdminUploadResult,
  AUTH_PATHS,
  activityIntervalSecondsOf,
  adminConnectionRequestSchema,
  type CloudAdapter,
  type CloudAdapterType,
  type CloudConnection,
  type CloudConnectionStatus,
  COMPUTE_KINDS,
  CONNECTION_KINDS,
  type ConnectionDraftCreated,
  type ConnectionId,
  type ConnectionKind,
  type ConnectionKindsConfig,
  type ConnectionSaved,
  type ConnectionSetupView,
  type ConnectionView,
  type DataHall,
  type DataHallId,
  type FeatureId,
  type KindName,
  type LayoutDefinition,
  type LayoutDefinitionEntry,
  type LayoutDefinitionRack,
  type LayoutOptions,
  type ProviderId,
  parseLayoutDefinitionFile,
  parseTopologyDefinitionFile,
  printLayoutDefinitionFile,
  printTopologyDefinitionFile,
  type Role,
  type SecretReference,
  type SimSettings,
  type StoredKeysSetting,
  type TopologyDefinitionFile,
} from "@rackwalk/contract";
import { z } from "zod";
import {
  quickCreateLink,
  readPolicyText,
  trustPolicyText,
} from "../adapters/aws/reader-template.js";
import {
  type AdapterConstructors,
  adapterTypeFaults,
  type CloudSignInFlows,
  type CredentialSource,
  createCloudAdapter,
  DEFAULT_ADAPTER_CONSTRUCTORS,
} from "../adapters/factory.js";
import type { AdapterRuntime } from "../adapters/runtime.js";
import type {
  AuditCloudConnectionTarget,
  AuditDataHallTarget,
  AuditUserIdentity,
} from "../audit/audit-entry.js";
import type { AuditLog } from "../audit/audit-log.js";
import type { ConnectionDraft, ConnectionDraftStore } from "../auth/cloud-identity/drafts.js";
import type { CloudIdentityVault } from "../auth/cloud-identity/vault.js";
import type { SessionKey, UserId } from "../auth/session-store.js";
import { type SecretResolver, SecretValue } from "../config/secrets.js";
import { IAM_ROLE_ARN, simSettingsOf } from "../config/validate-config.js";
import { componentKey, dataHallId, entityKey, linkKey } from "../core/keys.js";
import type { ExtensionRegistry, ResolvedDeclaration } from "../extensions/registry.js";
import { checkSimulationCounts } from "../extensions/validate-declarations.js";
import type { HallDataService } from "../hall-data/hall-data-service.js";
import type {
  ConnectionRuntime,
  InventoryService,
  TickResult,
} from "../inventory/inventory-service.js";
import { slotCountIn, withLayoutDefinitionOptions } from "../layout/options.js";
import type { SearchService } from "../search/search-service.js";
import type { SavedCredential, Storage, StoredLayoutProblem } from "../storage/storage.js";
import type { RefreshScheduler } from "../sync/scheduler.js";
import type { ConnectionStatusChange, StateSync } from "../sync/state-sync.js";
import { createWorldState, type WorldSettings, type WorldState } from "../sync/world-state.js";
import type { Definition, DefinitionStore } from "./definition-store.js";
import {
  type AdministratorRecords,
  type ConsoleLinkRecords,
  checkDerivedReferences,
  checkLayoutFile,
  checkTopologyKeys,
  checkTopologyReferences,
  collectRecords,
  type ReportedHallItems,
} from "./records.js";
import type {
  SavedConnection,
  SavedConnectionSettings,
  SavedConnectionStore,
  SignInOptions,
} from "./saved-connection-store.js";
import { decodeCredentialKey } from "./saved-secret-resolver.js";

/** The bound on the authentication report of a save or a test (Req 1.4, 1.5): 30 seconds. */
export const AUTHENTICATION_TIMEOUT_MS = 30_000;

/** The provider-timeout error of an authentication that took longer than 30 seconds. */
export const PROVIDER_TIMEOUT_ERROR = "The provider did not answer within 30 seconds.";

/** The fixed message of a change or delete of a Backend_Configuration Cloud_Connection (Req 1.8). */
export const DEFINED_IN_CONFIGURATION_MESSAGE =
  "The Cloud_Connection is defined in the Backend_Configuration and cannot be changed or deleted here.";

/** The fixed message of a change that the Audit_Log could not record (Req 4.2). */
export const AUDIT_UNAVAILABLE_MESSAGE =
  "The Audit_Log could not record the change, so nothing was changed.";

/** The fixed message of a request with a credential while no credential key can be read. */
export const NO_CREDENTIAL_KEY_MESSAGE =
  "No credential key (storage.credentialKey) can be read as 32 bytes of base64, so no credential can be saved.";

/** How many identifiers the allocator draws at most; a fresh UUID is found at the first. */
const MAX_ID_DRAWS = 1_000;

const MS_PER_SECOND = 1_000;

/** The identifier of the transient adapter that a test of a new Cloud_Connection builds. */
const TEST_CONNECTION_ID = "connection-test" as ConnectionId;

// ---------------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------------

/** The Administrator who requested a change, as its Audit_Entry records them (Req 4.1). */
export interface AdminActor {
  readonly user: AuditUserIdentity;
  readonly role: Role;
  /** The client IP address of the request; `null` where none is known. */
  readonly clientIp: string | null;
  /**
   * The Administrator's Session, whose ConnectionDrafts a create or change may name
   * (keyless-connections design choice 5); absent, the request can name no draft. The
   * Audit_Entries do not record it.
   */
  readonly session?: { readonly key: SessionKey; readonly userId: UserId };
}

/** One reason why a create, change, or test request is invalid; names no value. */
export interface AdminRequestIssue {
  /** The path of the field at fault, where the issue concerns one. */
  readonly path?: readonly (string | number)[];
  readonly message: string;
}

/** Why an admin request did not take effect. No message holds a credential value. */
export type AdminError =
  /** The request is malformed, out of range, or incomplete (Req 1.12); nothing changed. */
  | {
      readonly kind: "invalid-request";
      readonly message: string;
      readonly issues: readonly AdminRequestIssue[];
    }
  /** A change or delete of a Backend_Configuration Cloud_Connection (Req 1.8). */
  | { readonly kind: "defined-in-configuration"; readonly message: string }
  /** No Cloud_Connection has the identifier. */
  | { readonly kind: "not-found"; readonly message: string }
  /**
   * The upload token of an apply is expired, unknown, or another Session's, alike (design
   * choice 6); the Administrator uploads the file again.
   */
  | { readonly kind: "upload-not-found"; readonly message: string }
  /** No Data_Hall has the Cloud_Connection identifier and the Region name (Req 3.19, 5.10). */
  | {
      readonly kind: "data-hall-not-found";
      readonly message: string;
      readonly connectionId: ConnectionId;
      readonly regionName: string;
    }
  /** The request holds a credential and no credential key can be read. */
  | { readonly kind: "credential-key-unavailable"; readonly message: string }
  /** The success Audit_Entry could not be written (Req 4.2); nothing changed. */
  | { readonly kind: "audit-unavailable"; readonly message: string }
  /** The change failed after its Audit_Entry and was rolled back (Req 4.3). */
  | { readonly kind: "change-failed"; readonly message: string; readonly reason: string }
  /** The Stored_Keys_Setting refuses the request's stored key (keyless-connections Req 2.22). */
  | { readonly kind: "stored-keys-refused"; readonly message: string }
  /** Azure Always_On without a matching ownership check (keyless-connections Req 2.19). */
  | { readonly kind: "ownership-not-verified"; readonly message: string }
  /** The Session holds no completed ConnectionDraft of the `draftId` (keyless-connections). */
  | { readonly kind: "draft-not-found"; readonly message: string }
  /** The deployment does not offer the request's Connection_Kind (keyless-connections Req 2.5). */
  | { readonly kind: "kind-not-offered"; readonly message: string };

/** The result of an admin request. */
export type AdminResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: AdminError };

/** What a create or change reports (Req 1.4); the contract's shape, which the client reads. */
export type { ConnectionSaved };

/**
 * A test request (Req 1.5; design choice 5): `values` is the request body that
 * `adminConnectionRequestSchema` reads; with `connectionId`, its fields override the existing
 * Cloud_Connection's, unsaved.
 */
export interface TestConnectionRequest {
  readonly connectionId?: ConnectionId;
  readonly values: unknown;
}

/** A problem of the background work of the service; none holds a credential value. */
export interface AdministrationProblem {
  /** The immediate refresh after a save could not be run or applied. */
  readonly kind: "immediate-refresh-failed";
  readonly connectionId: ConnectionId;
  readonly problem: string;
}

export interface AdministrationServiceOptions {
  readonly registry: ExtensionRegistry;
  /** The Cloud_Connections of the Backend_Configuration, in file order (Req 1.8). */
  readonly configured: readonly CloudConnection[];
  readonly store: Pick<
    SavedConnectionStore,
    "load" | "get" | "save" | "delete" | "isUsed" | "recordUsed"
  >;
  readonly definitions: Pick<
    DefinitionStore,
    | "layoutDefinitions"
    | "applied"
    | "apply"
    | "withdraw"
    | "removeConnection"
    | "upload"
    | "get"
    | "take"
  >;
  readonly storage: Pick<
    Storage,
    | "loadLayouts"
    | "saveLayout"
    | "deleteLayout"
    | "loadCredentials"
    | "saveCredential"
    | "deleteCredential"
  >;
  readonly inventory: Pick<
    InventoryService,
    "register" | "remove" | "connection" | "tick" | "recordedProblems"
  >;
  readonly sync: Pick<
    StateSync,
    | "state"
    | "addConnection"
    | "removeConnection"
    | "renameConnection"
    | "applyFullRefresh"
    | "updateStatus"
    | "applyDefinitions"
    | "recordedProblems"
  >;
  /** The stored rows not used as a Previous_Layout at startup, for `records()`; none by default. */
  readonly storedLayoutProblems?: readonly StoredLayoutProblem[];
  /**
   * The addresses that Provider_Supports built outside the Console_Link rules, for `records()`
   * (hall-polish Req 19.6); none by default.
   */
  readonly consoleLinks?: Pick<ConsoleLinkRecords, "recordedProblems">;
  readonly search: Pick<SearchService, "load" | "removeConnection">;
  readonly scheduler: Pick<
    RefreshScheduler,
    "addConnection" | "removeConnection" | "replaceConnection"
  >;
  readonly hallData: Pick<HallDataService, "invalidateConnection">;
  readonly audit: Pick<AuditLog, "write">;
  /**
   * Reads Secret_References again at every call: the credential key, and the credentials of an
   * existing Cloud_Connection for a test. The SavedSecretResolver, which reads `saved` references
   * too.
   */
  readonly secrets: Pick<SecretResolver, "resolve" | "resolveAll">;
  /** The Secret_Reference of `storage.credentialKey`; `undefined` where none is configured. */
  readonly credentialKey: SecretReference | undefined;
  /** The settings of every new WorldState; the applied Layout_Definitions are read per connection. */
  readonly settings: WorldSettings;
  /** The Refresh_Interval in milliseconds. */
  readonly refreshInterval: number;
  /** The clock, the timers, and the ticker of the adapters and of the 30-second bound. */
  readonly runtime: AdapterRuntime;
  /** The registered adapter types; `DEFAULT_ADAPTER_CONSTRUCTORS` by default. */
  readonly constructors?: AdapterConstructors;
  /** The Cloud_Sign_In flow of each adapter type, for the transient adapters of a test. */
  readonly cloudSignInFlows?: CloudSignInFlows;
  /** Draws a version-4 UUID; `crypto.randomUUID` unless a test gives another. */
  readonly randomUuid?: () => string;
  /**
   * The `connectionKinds` section of the Backend_Configuration (keyless-connections design
   * choice 4), which decides the Connection_Kinds that the deployment offers; absent, the
   * deployment offers AWS Quick_Connect and Stored_Key only.
   */
  readonly connectionKinds?: ConnectionKindsConfig;
  /**
   * The ExternalIdStore's `get` (keyless-connections design choice 10), so that the Test of an
   * AWS Cloud_Connection with a Connection_Kind runs `AssumeRole` with the deployment's
   * ExternalId. Without it, a Test assumes the role as a Backend_Configuration one does.
   */
  readonly deploymentExternalId?: () => string;
  /**
   * The ConnectionDrafts (keyless-connections design choice 5): `createDraft` opens them, a
   * Quick_Connect create takes over a draft's Cloud_Identity, and an Azure Always_On create or
   * change of its tenant or subscription needs a draft's ownership check. Without them, no draft is
   * found.
   */
  readonly drafts?: Pick<ConnectionDraftStore, "open" | "find" | "take">;
  /** The Cloud_Identity vault, into which a Quick_Connect create connects the draft's Cloud_Identity. */
  readonly vault?: Pick<CloudIdentityVault, "connect">;
  /** `server.publicUrl`, the origin of the Rackwalk_Entra_App's redirect URI in `connectionSetup()`. */
  readonly publicUrl?: string;
  readonly onProblem?: (problem: AdministrationProblem) => void;
  /**
   * Called once a Cloud_Connection has been deleted, after the State_Sync dropped it, so the
   * Operation_Service fails its active Operations (vm-operations); nothing by default.
   */
  readonly onConnectionRemoved?: (id: ConnectionId) => void;
}

// ---------------------------------------------------------------------------------------------
// Requests: parsing, merging, and checks (pure)
// ---------------------------------------------------------------------------------------------

/** What a draft merges over: the stored settings and the names of the stored secrets. */
interface Existing {
  readonly settings: SavedConnectionSettings;
  readonly credentialNames: readonly string[];
  readonly secretNames: readonly string[];
}

/** A create or change request merged over the stored Cloud_Connection, before the checks. */
interface Draft {
  readonly name: string | undefined;
  readonly adapterType: CloudAdapterType;
  readonly endpoint: string | undefined;
  readonly simSettings: SimSettings | undefined;
  /** Whether the request gives the Simulated_Adapter settings. */
  readonly simGiven: boolean;
  /**
   * The Activity_Interval of an AWS or Azure Cloud_Connection in milliseconds: the request's, else
   * the stored one of the same adapter type; undefined for a simulated one, or where neither gives
   * one, which means the default of 0 (hall-polish Req 26.1).
   */
  readonly activityInterval: number | undefined;
  readonly capabilityRemovals: readonly FeatureId[];
  readonly excludedResourceTypes: readonly string[];
  readonly signInOptions: SignInOptions | undefined;
  /** The credential and Cloud_Sign_In secret values that the request gives. */
  readonly credentials: Readonly<Record<string, string>>;
  readonly signInSecrets: Readonly<Record<string, string>>;
  /** The credential names after the change. */
  readonly credentialNames: ReadonlySet<string>;
  /** The stored secrets that the change removes. */
  readonly drop: { readonly credential: readonly string[]; readonly signIn: readonly string[] };
  /**
   * The Connection_Kind after the change (keyless-connections design choice 3): the request's,
   * else the stored one of the same adapter type, else `stored-key`; undefined for simulated.
   */
  readonly connectionKind: ConnectionKind | undefined;
}

/** What the checks of a draft read from the deployment (keyless-connections design choice 4). */
interface KindSetup {
  /** Whether the Backend_Configuration sets up AWS Always_On (`connectionKinds.aws`). */
  readonly awsAlwaysOn: boolean;
  /** Whether the Backend_Configuration names the Rackwalk_Entra_App. */
  readonly entraApp: boolean;
  /** The Stored_Keys_Setting; absent allows stored keys (design choice 14). */
  readonly storedKeys: StoredKeysSetting | undefined;
}

const AWS_ACCESS_KEY = ["accessKeyId", "secretAccessKey", "sessionToken"] as const;
const AZURE_CREDENTIALS = ["tenantId", "clientId", "clientSecret", "subscriptionId"] as const;
const REQUIRED_SIGN_IN_OPTIONS: Readonly<Record<CloudAdapterType, readonly string[]>> = {
  simulated: [],
  aws: ["region", "issuerUrl", "accountId"],
  azure: ["tenantId", "clientId"],
};
/**
 * The Cloud_Sign_In options of a Quick_Connect Cloud_Connection (keyless-connections design
 * choice 3): what it reads through, since it stores no read credential.
 */
const QUICK_CONNECT_SIGN_IN_OPTIONS: Readonly<Record<"aws" | "azure", readonly string[]>> = {
  aws: ["region", "issuerUrl", "accountId", "roleName"],
  azure: ["tenantId", "subscriptionId"],
};
/** The read credentials of an Always_On Cloud_Connection (keyless-connections design choice 3). */
const ALWAYS_ON_CREDENTIALS: Readonly<Record<"aws" | "azure", readonly string[]>> = {
  aws: ["roleArn"],
  azure: ["tenantId", "subscriptionId"],
};

/** The display name of a Connection_Kind in the issues. */
const KIND_LABELS: Readonly<Record<ConnectionKind, string>> = {
  "quick-connect": "Quick_Connect",
  "always-on": "Always_On",
  "stored-key": "Stored_Key",
};

/**
 * The read credentials that a Connection_Kind holds (keyless-connections design choice 3):
 * Quick_Connect none, Always_On its fixed set, and `undefined` for Stored_Key and simulated, whose
 * credentials are checked as before the fix.
 */
function heldCredentials(
  adapterType: CloudAdapterType,
  kind: ConnectionKind | undefined,
): readonly string[] | undefined {
  if (adapterType === "simulated" || kind === undefined || kind === "stored-key") return undefined;
  return kind === "quick-connect" ? [] : ALWAYS_ON_CREDENTIALS[adapterType];
}

/** The Cloud_Sign_In options that the draft's adapter type and Connection_Kind need. */
function requiredSignInOptions(draft: Draft, setup: KindSetup): readonly string[] {
  if (draft.adapterType === "simulated") return REQUIRED_SIGN_IN_OPTIONS.simulated;
  if (draft.connectionKind === "quick-connect") {
    return QUICK_CONNECT_SIGN_IN_OPTIONS[draft.adapterType];
  }
  if (draft.adapterType === "azure" && setup.entraApp) {
    // The Rackwalk_Entra_App gives the client of every Azure Cloud_Sign_In (design choice 13).
    return REQUIRED_SIGN_IN_OPTIONS.azure.filter((option) => option !== "clientId");
  }
  return REQUIRED_SIGN_IN_OPTIONS[draft.adapterType];
}

/** The fixed message of a Connection_Kind that the deployment does not offer. */
export function kindNotOfferedMessage(adapterType: CloudAdapterType, kind: ConnectionKind): string {
  const provider = adapterType === "aws" ? "AWS" : "Azure";
  return `This deployment does not offer ${KIND_LABELS[kind]} Cloud_Connections on ${provider}.`;
}

/**
 * The error of a Connection_Kind that the deployment does not offer (keyless-connections design
 * choice 4): AWS Always_On needs `connectionKinds.aws`, and Azure Quick_Connect and Always_On need
 * the Rackwalk_Entra_App. Stored_Key is left to the Stored_Keys_Setting check, because a saved
 * `roleArn` is no stored key (design choice 14).
 */
function kindIssue(
  draft: Pick<Draft, "adapterType" | "connectionKind">,
  setup: KindSetup,
): AdminError | undefined {
  const kind = draft.connectionKind;
  if (draft.adapterType === "simulated" || kind === undefined || kind === "stored-key") {
    return undefined;
  }
  const offered =
    draft.adapterType === "aws" ? kind === "quick-connect" || setup.awsAlwaysOn : setup.entraApp;
  return offered
    ? undefined
    : { kind: "kind-not-offered", message: kindNotOfferedMessage(draft.adapterType, kind) };
}

/** The fixed message of a stored key that the Stored_Keys_Setting refuses (design choice 14). */
export const STORED_KEYS_REFUSED_MESSAGE = "This deployment does not accept stored keys.";

/** The read credentials that are stored keys: an AWS access key, an Azure client secret. */
const STORED_KEY_CREDENTIALS: Readonly<Record<CloudAdapterType, readonly string[]>> = {
  simulated: [],
  aws: AWS_ACCESS_KEY,
  azure: ["clientSecret"],
};

/** Whether read credentials of the adapter type hold a stored key (a `roleArn` is none). */
function holdsStoredKey(adapterType: CloudAdapterType, credentialNames: Iterable<string>): boolean {
  const keys = STORED_KEY_CREDENTIALS[adapterType];
  for (const name of credentialNames) {
    if (keys.includes(name)) return true;
  }
  return false;
}

/**
 * The error of a stored key that the Stored_Keys_Setting refuses (keyless-connections design
 * choice 14): where `storedKeys` is `"refused"` and the merged draft holds an AWS access key or an
 * Azure client secret among its read credentials. Pure; absent or `"allowed"` refuses nothing.
 */
export function storedKeyIssues(
  draft: { readonly adapterType: CloudAdapterType; readonly credentialNames: Iterable<string> },
  setting: StoredKeysSetting | undefined,
): AdminError | undefined {
  if (setting !== "refused" || !holdsStoredKey(draft.adapterType, draft.credentialNames)) {
    return undefined;
  }
  return { kind: "stored-keys-refused", message: STORED_KEYS_REFUSED_MESSAGE };
}

// -- ConnectionDrafts (keyless-connections design choices 5 and 12) ----------------------------

/** The fixed message of a create that names no completed ConnectionDraft of the Session. */
export const DRAFT_NOT_FOUND_MESSAGE =
  "The sign-in for this Cloud_Connection is no longer waiting to be saved. Sign in again.";

/** The fixed message of an Azure Always_On request without a matching ownership check. */
export const OWNERSHIP_NOT_VERIFIED_MESSAGE =
  "Sign in to Azure to show that you can read this subscription, then save within 10 minutes.";

/** The fixed message of an Azure Quick_Connect selection that cannot read the whole subscription. */
export const NOT_QUALIFYING_MESSAGE =
  "Your sign-in cannot read the whole subscription, so Rackwalk could not read it through you.";

/** The fixed message of a create-draft request for a Connection_Kind that needs no sign-in. */
export const DRAFT_NOT_NEEDED_MESSAGE =
  "Only AWS Quick_Connect, Azure Quick_Connect, and Azure Always_On Cloud_Connections are set up through a sign-in.";

/** The fixed message of a create-draft request while the deployment keeps no ConnectionDrafts. */
export const NO_DRAFTS_MESSAGE = "This Rackwalk_Backend keeps no connection drafts.";

function draftText(subject: string) {
  const message = `${subject} must be a non-empty string`;
  return z.string({ error: message }).trim().min(1, { error: message });
}

/**
 * The body of `POST /api/admin/connection-drafts` (design choice 5): the Cloud_Connection's
 * adapter type, name, and Connection_Kind, and what its sign-in needs: the IAM Identity Center
 * Region and issuer URL of AWS Quick_Connect, or the tenant and subscription of Azure Always_On.
 * Strict, and no value is a secret.
 */
const connectionDraftRequestSchema = z.strictObject({
  adapterType: z.enum(["aws", "azure"], { error: 'adapterType must be "aws" or "azure"' }),
  name: draftText("A Cloud_Connection name"),
  connectionKind: z.enum(CONNECTION_KINDS, {
    error: `connectionKind must be one of ${CONNECTION_KINDS.join(", ")}`,
  }),
  region: draftText("The IAM Identity Center Region").optional(),
  issuerUrl: draftText("The IAM Identity Center issuerUrl").optional(),
  tenantId: draftText("The tenantId").optional(),
  subscriptionId: draftText("The subscriptionId").optional(),
});

type ConnectionDraftBody = z.output<typeof connectionDraftRequestSchema>;

/** The fields that a create-draft request of its adapter type and Connection_Kind needs. */
function draftRequestIssues(body: ConnectionDraftBody): AdminRequestIssue[] | "not-needed" {
  const needed =
    body.adapterType === "aws"
      ? body.connectionKind === "quick-connect"
        ? (["region", "issuerUrl"] as const)
        : undefined
      : body.connectionKind === "quick-connect"
        ? ([] as const)
        : body.connectionKind === "always-on"
          ? (["tenantId", "subscriptionId"] as const)
          : undefined;
  if (needed === undefined) return "not-needed";
  return needed
    .filter((field) => body[field] === undefined)
    .map((field) => ({ path: [field], message: `The connection draft needs ${field}` }));
}

/** Compares two Azure identifiers, which are GUIDs, without regard to letter case. */
function sameAzureId(a: string | undefined, b: string | undefined): boolean {
  return a !== undefined && b !== undefined && a.toLowerCase() === b.toLowerCase();
}

/**
 * The create request of a Quick_Connect Cloud_Connection with the values of its completed draft
 * (design choice 5): the draft's name where the request gives none, and the Cloud_Sign_In options
 * of the Connection_Kind from the draft, over any the request gives. Pure.
 */
function withDraftValues(
  request: AdminConnectionRequest,
  draft: ConnectionDraft,
): AdminConnectionRequest {
  const selection = draft.result?.kind === "setup" ? draft.result.selection : undefined;
  const name = request.name ?? draft.name;
  if (request.adapterType === "aws" && selection !== undefined && "accountId" in selection) {
    return {
      ...request,
      name,
      cloudSignIn: {
        ...request.cloudSignIn,
        options: {
          ...request.cloudSignIn?.options,
          ...(draft.region !== undefined ? { region: draft.region } : {}),
          ...(draft.issuerUrl !== undefined ? { issuerUrl: draft.issuerUrl } : {}),
          accountId: selection.accountId,
          roleName: selection.roleName,
        },
      },
    };
  }
  if (request.adapterType === "azure" && selection !== undefined && "tenantId" in selection) {
    return {
      ...request,
      name,
      cloudSignIn: {
        ...request.cloudSignIn,
        options: {
          ...request.cloudSignIn?.options,
          tenantId: selection.tenantId,
          subscriptionId: selection.subscriptionId,
        },
      },
    };
  }
  return request;
}

type ParseResult =
  | { readonly ok: true; readonly request: AdminConnectionRequest }
  | { readonly ok: false; readonly error: AdminError };

function invalid(issues: readonly AdminRequestIssue[]): { ok: false; error: AdminError } {
  return {
    ok: false,
    error: {
      kind: "invalid-request",
      message: "The Cloud_Connection request is not valid; nothing was changed.",
      issues,
    },
  };
}

function failed(error: AdminError): { ok: false; error: AdminError } {
  return { ok: false, error };
}

/** Whether the path is the Activity_Interval of a request (hall-polish Req 26.2). */
function isActivityIntervalPath(path: readonly (string | number)[]): boolean {
  return (
    (path.length === 1 && path[0] === "activityIntervalSeconds") ||
    (path.length === 2 && path[0] === "simulated" && path[1] === "activityIntervalSeconds")
  );
}

/**
 * The name of the Cloud_Connection that a request concerns, for the issues that name it: the name
 * that the body gives, else the stored name. A name is no secret.
 */
function requestConnectionName(body: unknown, storedName: string | undefined): string | undefined {
  const given =
    typeof body === "object" && body !== null && Object.hasOwn(body, "name")
      ? (body as { name?: unknown }).name
      : undefined;
  return typeof given === "string" && given.trim() !== "" ? given.trim() : storedName;
}

/**
 * Parses a request body; the issues name paths and fixed text only, never a value. An
 * Activity_Interval outside its values names the Cloud_Connection too (hall-polish Req 26.2).
 */
function parseRequest(body: unknown, storedName?: string): ParseResult {
  const parsed = adminConnectionRequestSchema.safeParse(body);
  if (parsed.success) {
    return { ok: true, request: parsed.data };
  }
  const name = requestConnectionName(body, storedName);
  return invalid(
    parsed.error.issues.map((issue) => {
      const path = issue.path.filter(
        (part): part is string | number => typeof part === "string" || typeof part === "number",
      );
      const message =
        isActivityIntervalPath(path) && name !== undefined
          ? `The Cloud_Connection ${JSON.stringify(name)}: ${issue.message}`
          : issue.message;
      return { path, message };
    }),
  );
}

/** The given values of a record of optional values. */
function valuesOf<V>(
  record: Readonly<Record<string, V | undefined>> | undefined,
): Record<string, V> {
  const values: Record<string, V> = {};
  for (const [key, value] of Object.entries(record ?? {})) {
    if (value !== undefined) values[key] = value;
  }
  return values;
}

/** The stored credentials that the request's AWS credential form replaces (design choice 18). */
function supersededAwsCredentials(
  given: Readonly<Record<string, string>>,
  stored: readonly string[],
): string[] {
  if (Object.hasOwn(given, "roleArn")) {
    return stored.filter((name) => (AWS_ACCESS_KEY as readonly string[]).includes(name));
  }
  if (Object.hasOwn(given, "accessKeyId") || Object.hasOwn(given, "secretAccessKey")) {
    return stored.filter((name) => name === "roleArn");
  }
  return [];
}

/** Merges a request over the stored Cloud_Connection, or over nothing for a create (Req 1.3). */
function draftOf(request: AdminConnectionRequest, existing: Existing | undefined): Draft {
  const same = existing?.settings.adapterType === request.adapterType ? existing : undefined;
  const credentials = valuesOf<string>(request.credentials);
  const signInSecrets = valuesOf<string>(request.cloudSignIn?.credentials);
  const storedCredentials = existing?.credentialNames ?? [];
  const storedSecrets = existing?.secretNames ?? [];
  const connectionKind =
    request.adapterType === "simulated"
      ? undefined
      : (request.connectionKind ?? same?.settings.connectionKind ?? "stored-key");
  // A Connection_Kind holds only its own read credentials, so a change to it drops the others
  // (keyless-connections design choice 3), as the AWS credential forms replace each other.
  const held = heldCredentials(request.adapterType, connectionKind);
  const notHeld =
    held === undefined ? [] : storedCredentials.filter((name) => !held.includes(name));
  const dropCredential = unique([
    ...(same === undefined
      ? storedCredentials.filter((name) => !Object.hasOwn(credentials, name))
      : request.adapterType === "aws"
        ? supersededAwsCredentials(credentials, storedCredentials)
        : []),
    ...notHeld,
  ]);
  const dropSignIn =
    same === undefined ? storedSecrets.filter((name) => !Object.hasOwn(signInSecrets, name)) : [];
  const credentialNames = new Set([
    ...storedCredentials.filter((name) => !dropCredential.includes(name)),
    ...Object.keys(credentials),
  ]);

  const givenOptions =
    request.cloudSignIn?.options === undefined
      ? undefined
      : valuesOf<string | number | boolean>(request.cloudSignIn.options);
  const baseOptions = same?.settings.cloudSignInOptions;
  const signInOptions =
    baseOptions === undefined && request.cloudSignIn === undefined
      ? undefined
      : { ...baseOptions, ...givenOptions };

  const endpoint =
    request.adapterType === "aws" ? undefined : (request.endpoint ?? same?.settings.endpoint);
  const simSettings =
    request.adapterType !== "simulated"
      ? undefined
      : request.simulated !== undefined
        ? simSettingsOf(request.simulated)
        : same?.settings.simSettings;
  const activityInterval =
    request.adapterType === "simulated"
      ? undefined
      : request.activityIntervalSeconds !== undefined
        ? request.activityIntervalSeconds * MS_PER_SECOND
        : same?.settings.activityInterval;

  return {
    name: request.name ?? existing?.settings.name,
    adapterType: request.adapterType,
    endpoint,
    simSettings,
    simGiven: request.adapterType === "simulated" && request.simulated !== undefined,
    activityInterval,
    capabilityRemovals: request.capabilityRemovals ?? existing?.settings.capabilityRemovals ?? [],
    excludedResourceTypes:
      request.excludedResourceTypes ?? existing?.settings.excludedResourceTypes ?? [],
    signInOptions,
    credentials,
    signInSecrets,
    credentialNames,
    drop: { credential: dropCredential, signIn: dropSignIn },
    connectionKind,
  };
}

/**
 * The issues of the read credentials of an AWS or Azure Quick_Connect or Always_On draft
 * (keyless-connections design choices 3 and 10): a credential that the Connection_Kind does not
 * hold, a missing one, and a `roleArn` that is no IAM role ARN.
 */
function kindCredentialIssues(
  draft: Draft,
  adapterType: "aws" | "azure",
  kind: "quick-connect" | "always-on",
): AdminRequestIssue[] {
  const issues: AdminRequestIssue[] = [];
  const held = kind === "quick-connect" ? [] : ALWAYS_ON_CREDENTIALS[adapterType];
  const label = `${adapterType === "aws" ? "An AWS" : "An Azure"} ${KIND_LABELS[kind]} Cloud_Connection`;
  for (const name of Object.keys(draft.credentials)) {
    if (!held.includes(name)) {
      issues.push({ path: ["credentials", name], message: `${label} holds no ${name}` });
    }
  }
  for (const name of held) {
    if (!draft.credentialNames.has(name)) {
      issues.push({ path: ["credentials", name], message: `${label} needs ${name}` });
    }
  }
  const roleArn = draft.credentials.roleArn;
  if (kind === "always-on" && roleArn !== undefined && !IAM_ROLE_ARN.test(roleArn)) {
    issues.push({
      path: ["credentials", "roleArn"],
      message: "The roleArn must be the ARN of an IAM role (arn:aws:iam::<account>:role/<name>)",
    });
  }
  return issues;
}

/**
 * The fields that the adapter type and the Connection_Kind need and that the draft lacks
 * (design choice 18; keyless-connections design choice 3). A Stored_Key draft is checked as
 * before the fix, except that the Rackwalk_Entra_App, where the deployment names one, gives the
 * Azure Cloud_Sign_In client (keyless-connections design choice 13).
 */
function missingFields(draft: Draft, setup: KindSetup): AdminRequestIssue[] {
  const issues: AdminRequestIssue[] = [];
  if (draft.name === undefined) {
    issues.push({ path: ["name"], message: "A Cloud_Connection name is required" });
  }
  const names = draft.credentialNames;
  const kind = draft.connectionKind;
  if (draft.adapterType !== "simulated" && (kind === "quick-connect" || kind === "always-on")) {
    issues.push(...kindCredentialIssues(draft, draft.adapterType, kind));
  } else
    switch (draft.adapterType) {
      case "simulated":
        if (draft.simSettings === undefined) {
          issues.push({
            path: ["simulated"],
            message:
              'A Cloud_Connection with adapterType "simulated" needs its Simulated_Adapter settings in "simulated"',
          });
        }
        break;
      case "aws":
        if (!(names.has("roleArn") || (names.has("accessKeyId") && names.has("secretAccessKey")))) {
          issues.push({
            path: ["credentials"],
            message:
              "The AWS credentials need an access key (accessKeyId and secretAccessKey) or a roleArn",
          });
        }
        break;
      case "azure":
        for (const name of AZURE_CREDENTIALS) {
          if (!names.has(name)) {
            issues.push({
              path: ["credentials", name],
              message: `The Azure credentials need ${name}`,
            });
          }
        }
        break;
    }
  for (const option of requiredSignInOptions(draft, setup)) {
    if (draft.signInOptions === undefined || !Object.hasOwn(draft.signInOptions, option)) {
      issues.push({
        path: ["cloudSignIn", "options", option],
        message: `The Cloud_Sign_In settings need ${option}`,
      });
    }
  }
  return issues;
}

/** The saved settings of a checked draft. */
function settingsOf(draft: Draft): SavedConnectionSettings {
  return {
    name: draft.name ?? "",
    adapterType: draft.adapterType,
    capabilityRemovals: [...draft.capabilityRemovals],
    excludedResourceTypes: [...draft.excludedResourceTypes],
    ...(draft.endpoint !== undefined ? { endpoint: draft.endpoint } : {}),
    ...(draft.simSettings !== undefined ? { simSettings: structuredClone(draft.simSettings) } : {}),
    ...(draft.activityInterval !== undefined ? { activityInterval: draft.activityInterval } : {}),
    ...(draft.signInOptions !== undefined
      ? { cloudSignInOptions: { ...draft.signInOptions } }
      : {}),
    ...(draft.connectionKind !== undefined ? { connectionKind: draft.connectionKind } : {}),
  };
}

/** What a draft merges over, from a loaded Cloud_Connection. */
function existingOf(connection: CloudConnection): Existing {
  return {
    settings: {
      name: connection.name,
      adapterType: connection.adapterType,
      capabilityRemovals: [...connection.capabilityRemovals],
      excludedResourceTypes: [...connection.excludedResourceTypes],
      ...(connection.endpoint !== undefined ? { endpoint: connection.endpoint } : {}),
      ...(connection.simSettings !== undefined
        ? { simSettings: structuredClone(connection.simSettings) }
        : {}),
      ...(connection.activityInterval !== undefined
        ? { activityInterval: connection.activityInterval }
        : {}),
      ...(connection.cloudSignIn !== undefined
        ? { cloudSignInOptions: { ...connection.cloudSignIn.options } }
        : {}),
      ...(connection.connectionKind !== undefined
        ? { connectionKind: connection.connectionKind }
        : {}),
    },
    credentialNames: Object.keys(connection.credentials),
    secretNames: Object.keys(connection.cloudSignIn?.credentials ?? {}),
  };
}

/** The settings that a saved Cloud_Connection's view holds, for a rollback. */
function settingsOfView(view: ConnectionView): SavedConnectionSettings {
  return {
    name: view.name,
    adapterType: view.adapterType,
    capabilityRemovals: [...view.capabilityRemovals],
    excludedResourceTypes: [...view.excludedResourceTypes],
    ...(view.endpoint !== undefined ? { endpoint: view.endpoint } : {}),
    ...(view.simSettings !== undefined ? { simSettings: structuredClone(view.simSettings) } : {}),
    ...(view.activityIntervalSeconds !== undefined
      ? { activityInterval: view.activityIntervalSeconds * MS_PER_SECOND }
      : {}),
    ...(view.cloudSignIn !== undefined
      ? { cloudSignInOptions: { ...view.cloudSignIn.options } }
      : {}),
    ...(view.connectionKind !== undefined ? { connectionKind: view.connectionKind } : {}),
  };
}

/** The view of a Backend_Configuration Cloud_Connection: names only, never a reference (Req 1.10). */
function configuredView(connection: CloudConnection): ConnectionView {
  return {
    id: connection.id,
    name: connection.name,
    adapterType: connection.adapterType,
    capabilityRemovals: [...connection.capabilityRemovals],
    excludedResourceTypes: [...connection.excludedResourceTypes],
    credentialNames: Object.keys(connection.credentials),
    definedInConfiguration: true,
    ...(connection.endpoint !== undefined ? { endpoint: connection.endpoint } : {}),
    ...(connection.simSettings !== undefined
      ? { simSettings: structuredClone(connection.simSettings) }
      : { activityIntervalSeconds: activityIntervalSecondsOf(connection) }),
    ...(connection.cloudSignIn !== undefined
      ? {
          cloudSignIn: {
            options: { ...connection.cloudSignIn.options },
            secretNames: Object.keys(connection.cloudSignIn.credentials),
          },
        }
      : {}),
  };
}

/**
 * The loaded form of a draft for a transient adapter; the credentials come from a source. With
 * `withKind`, it carries the draft's Connection_Kind, so its `AssumeRole` is that of a saved
 * Cloud_Connection, with the deployment's ExternalId (keyless-connections design choice 10).
 */
function transientConnection(id: ConnectionId, draft: Draft, withKind: boolean): CloudConnection {
  const settings = settingsOf(draft);
  return {
    id,
    name: settings.name,
    adapterType: settings.adapterType,
    credentials: {},
    capabilityRemovals: [...settings.capabilityRemovals],
    excludedResourceTypes: [...settings.excludedResourceTypes],
    ...(settings.endpoint !== undefined ? { endpoint: settings.endpoint } : {}),
    ...(settings.simSettings !== undefined ? { simSettings: settings.simSettings } : {}),
    ...(settings.activityInterval !== undefined
      ? { activityInterval: settings.activityInterval }
      : {}),
    ...(settings.cloudSignInOptions !== undefined
      ? { cloudSignIn: { options: { ...settings.cloudSignInOptions }, credentials: {} } }
      : {}),
    ...(withKind && settings.connectionKind !== undefined
      ? { connectionKind: settings.connectionKind }
      : {}),
  };
}

/** The Cloud_Connection with the seed of `previous`, where the draft keeps the settings. */
function withSeedOf(
  connection: CloudConnection,
  previous: CloudConnection | undefined,
  draft: Draft,
): CloudConnection {
  const seed = previous?.simSettings?.seed;
  const settings = connection.simSettings;
  if (
    draft.simGiven ||
    seed === undefined ||
    settings === undefined ||
    settings.seed !== undefined
  ) {
    return connection;
  }
  return { ...connection, simSettings: { ...settings, seed } };
}

/** A change that failed after its Audit_Entry, with a reason that holds no value. */
class ChangeFailure extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.name = "ChangeFailure";
    this.reason = reason;
  }
}

/** The reason of a failure: the ChangeFailure's fixed text, else the error's name only. */
function reasonOf(error: unknown): string {
  if (error instanceof ChangeFailure) {
    return error.reason;
  }
  const name = error instanceof Error ? error.name : "a non-error value";
  return `The change failed unexpectedly (${name}) and was rolled back.`;
}

/** Runs each step, ignoring failures: a rollback restores what it can. */
async function bestEffort(steps: readonly (() => unknown)[]): Promise<void> {
  for (const step of steps) {
    try {
      await step();
    } catch {
      // The other steps of the rollback still run.
    }
  }
}

function unique<T>(values: Iterable<T>): T[] {
  return [...new Set(values)];
}

// ---------------------------------------------------------------------------------------------
// Layout_Definition export (pure)
// ---------------------------------------------------------------------------------------------

function byPosition<T extends { readonly position: number }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => a.position - b.position);
}

/** The provider identifier of an entity of the Cloud_Connection, from its key (`core/keys.ts`). */
function providerIdOf(connectionId: ConnectionId, key: string): ProviderId {
  const prefix = entityKey(connectionId, "" as ProviderId);
  return (key.startsWith(prefix) ? key.slice(prefix.length) : key) as ProviderId;
}

/**
 * The Layout_Definition of a Data_Hall's current Layout (Req 3.11): the Data_Hall's Cloud_Connection
 * identifier and Region name; the options in effect, which are Host_Slots_Per_Rack,
 * VM_Slots_Per_Rack, Racks_Per_Row, and the number of Rack_Slots of every other Rack_Kind of the
 * enabled declarations; every Row in Row order with its position and its Availability_Zone or
 * `null`; every Rack of each Row in Rack order with its position and Rack_Kind, empty Rows and
 * Racks included; and one entry per Equipment placement with its Equipment_Kind, Row, Rack, and
 * first Rack_Slot. Applied back to the Data_Hall with the same Inventory and declarations, the
 * Layout_Mapper gives the same Layout (Req 3.12). Pure, no I/O.
 *
 * @param options The layout options in effect for the Data_Hall: the options without a
 *   Layout_Definition, with the applied Layout_Definition's values (`withLayoutDefinitionOptions`).
 */
export function layoutDefinitionOfDataHall(
  dataHall: DataHall,
  options: LayoutOptions,
  declarations: readonly Pick<ResolvedDeclaration, "rackKinds">[],
): LayoutDefinition {
  const rackKindSlots: Record<KindName, number> = {};
  for (const { name, slotCount } of declarations.flatMap(({ rackKinds }) => rackKinds)) {
    if (name === COMPUTE_KINDS.hostRack || name === COMPUTE_KINDS.vmRack) continue;
    if (Object.hasOwn(rackKindSlots, name)) continue;
    // `Object.defineProperty` keeps a Rack_Kind name such as `__proto__` an own property.
    Object.defineProperty(rackKindSlots, name, {
      value: slotCountIn(options, name) ?? slotCount,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  const rows = byPosition(dataHall.rows);
  const racks: LayoutDefinitionRack[] = [];
  const entries: LayoutDefinitionEntry[] = [];
  for (const row of rows) {
    for (const rack of byPosition(row.racks)) {
      racks.push({ rowPosition: row.position, position: rack.position, rackKind: rack.rackKind });
      const placements = [...rack.placements].sort((a, b) => a.firstSlot - b.firstSlot);
      for (const placement of placements) {
        entries.push({
          providerId: providerIdOf(dataHall.connectionId, placement.entityKey),
          equipmentKind: placement.equipmentKind,
          rowPosition: row.position,
          rackPosition: rack.position,
          firstSlot: placement.firstSlot,
        });
      }
    }
  }

  return {
    connectionId: dataHall.connectionId,
    regionName: dataHall.regionName,
    options: {
      hostSlotsPerRack: options.hostSlotsPerRack,
      vmSlotsPerRack: options.vmSlotsPerRack,
      racksPerRow: options.racksPerRow,
      rackKindSlots,
    },
    rows: rows.map(({ position, availabilityZone }) => ({ position, availabilityZone })),
    racks,
    entries,
  };
}

// ---------------------------------------------------------------------------------------------
// The service
// ---------------------------------------------------------------------------------------------

export class AdministrationService {
  readonly #registry: ExtensionRegistry;
  readonly #configured: ReadonlyMap<ConnectionId, CloudConnection>;
  readonly #store: AdministrationServiceOptions["store"];
  readonly #definitions: AdministrationServiceOptions["definitions"];
  readonly #storage: AdministrationServiceOptions["storage"];
  readonly #inventory: AdministrationServiceOptions["inventory"];
  readonly #sync: AdministrationServiceOptions["sync"];
  readonly #search: AdministrationServiceOptions["search"];
  readonly #scheduler: AdministrationServiceOptions["scheduler"];
  readonly #hallData: AdministrationServiceOptions["hallData"];
  readonly #audit: AdministrationServiceOptions["audit"];
  readonly #secrets: AdministrationServiceOptions["secrets"];
  readonly #credentialKey: SecretReference | undefined;
  readonly #settings: WorldSettings;
  readonly #refreshInterval: number;
  readonly #runtime: AdapterRuntime;
  readonly #constructors: AdapterConstructors;
  readonly #cloudSignInFlows: CloudSignInFlows | undefined;
  readonly #randomUuid: () => string;
  readonly #onProblem: ((problem: AdministrationProblem) => void) | undefined;
  readonly #onConnectionRemoved: ((id: ConnectionId) => void) | undefined;
  readonly #storedLayoutProblems: readonly StoredLayoutProblem[];
  readonly #consoleLinks: AdministrationServiceOptions["consoleLinks"];
  readonly #kindSetup: KindSetup;
  readonly #deploymentExternalId: (() => string) | undefined;
  readonly #connectionKinds: ConnectionKindsConfig | undefined;
  readonly #drafts: AdministrationServiceOptions["drafts"];
  readonly #vault: AdministrationServiceOptions["vault"];
  readonly #publicUrl: string | undefined;
  /** The tail of the queue of creates, changes, and deletes; it never rejects. */
  #tail: Promise<unknown> = Promise.resolve();
  /** The immediate refreshes that run. */
  readonly #background = new Set<Promise<void>>();

  constructor(options: AdministrationServiceOptions) {
    this.#registry = options.registry;
    this.#configured = new Map(options.configured.map((connection) => [connection.id, connection]));
    this.#store = options.store;
    this.#definitions = options.definitions;
    this.#storage = options.storage;
    this.#inventory = options.inventory;
    this.#sync = options.sync;
    this.#search = options.search;
    this.#scheduler = options.scheduler;
    this.#hallData = options.hallData;
    this.#audit = options.audit;
    this.#secrets = options.secrets;
    this.#credentialKey = options.credentialKey;
    this.#settings = options.settings;
    this.#refreshInterval = options.refreshInterval;
    this.#runtime = options.runtime;
    this.#constructors = options.constructors ?? DEFAULT_ADAPTER_CONSTRUCTORS;
    this.#cloudSignInFlows = options.cloudSignInFlows;
    this.#randomUuid = options.randomUuid ?? randomUUID;
    this.#onProblem = options.onProblem;
    this.#onConnectionRemoved = options.onConnectionRemoved;
    this.#storedLayoutProblems = options.storedLayoutProblems ?? [];
    this.#consoleLinks = options.consoleLinks;
    this.#kindSetup = {
      awsAlwaysOn: options.connectionKinds?.aws !== undefined,
      entraApp: options.connectionKinds?.azure?.entraApp !== undefined,
      storedKeys: options.connectionKinds?.storedKeys,
    };
    this.#deploymentExternalId = options.deploymentExternalId;
    this.#connectionKinds = options.connectionKinds;
    this.#drafts = options.drafts;
    this.#vault = options.vault;
    this.#publicUrl = options.publicUrl;
  }

  // -- Connection setup and ConnectionDrafts (keyless-connections design choices 5, 10, 16) ----

  /**
   * What the connection form shows for each Connection_Kind that the deployment offers (design
   * choice 16): whether stored keys are allowed, AWS Always_On with the Rackwalk_AWS_Role ARN, the
   * deployment's ExternalId (generated at the first call through the ExternalIdStore), the
   * quick-create link, and the trust and read policy texts, and the Rackwalk_Entra_App's client ID
   * and redirect URI. No credential and no Secret_Reference.
   */
  connectionSetup(): ConnectionSetupView {
    const kinds = this.#connectionKinds;
    const aws = kinds?.aws;
    const externalId = aws === undefined ? undefined : this.#deploymentExternalId?.();
    const entraApp = kinds?.azure?.entraApp;
    return {
      storedKeysAllowed: kinds?.storedKeys !== "refused",
      aws: {
        alwaysOn:
          aws === undefined || externalId === undefined
            ? null
            : {
                rackwalkRoleArn: aws.rackwalkRoleArn,
                externalId,
                quickCreateLink: quickCreateLink(
                  aws.readerTemplateUrl,
                  externalId,
                  aws.rackwalkRoleArn,
                ),
                trustPolicy: trustPolicyText(aws.rackwalkRoleArn, externalId),
                readPolicy: readPolicyText(),
              },
      },
      azure: {
        entraApp:
          entraApp === undefined || this.#publicUrl === undefined
            ? null
            : {
                clientId: entraApp.clientId,
                redirectUri: new URL(AUTH_PATHS.cloudSignInCallback, this.#publicUrl).href,
              },
      },
    };
  }

  /**
   * Opens a ConnectionDraft for the Session (design choice 5): the Cloud_Connection's identifier is
   * drawn as for a create and recorded as used at once, so a draft that is never saved leaves its
   * identifier used, as a deleted Cloud_Connection does. Only AWS Quick_Connect, Azure
   * Quick_Connect, and Azure Always_On are set up through a draft. Writes no Audit_Entry; the
   * sign-in of the draft and the save write theirs.
   */
  createDraft(body: unknown, session: SessionKey): AdminResult<ConnectionDraftCreated> {
    const drafts = this.#drafts;
    if (drafts === undefined) return invalid([{ message: NO_DRAFTS_MESSAGE }]);
    const parsed = connectionDraftRequestSchema.safeParse(body);
    if (!parsed.success) {
      return invalid(
        parsed.error.issues.map((issue) => ({
          path: issue.path.filter(
            (part): part is string | number => typeof part === "string" || typeof part === "number",
          ),
          message: issue.message,
        })),
      );
    }
    const request = parsed.data;
    const issues = draftRequestIssues(request);
    if (issues === "not-needed") {
      return invalid([{ path: ["connectionKind"], message: DRAFT_NOT_NEEDED_MESSAGE }]);
    }
    const notOffered = kindIssue(request, this.#kindSetup);
    if (notOffered !== undefined) return failed(notOffered);
    if (issues.length > 0) return invalid(issues);

    const connectionId = this.#drawId();
    this.#store.recordUsed([connectionId]);
    const draft = drafts.open(session, {
      connectionId,
      adapterType: request.adapterType,
      name: request.name,
      connectionKind: request.connectionKind,
      ...(request.region !== undefined ? { region: request.region } : {}),
      ...(request.issuerUrl !== undefined ? { issuerUrl: request.issuerUrl } : {}),
      ...(request.tenantId !== undefined ? { tenantId: request.tenantId } : {}),
      ...(request.subscriptionId !== undefined ? { subscriptionId: request.subscriptionId } : {}),
    });
    return { ok: true, value: { draftId: draft.draftId, connectionId } };
  }

  /**
   * The completed `setup-aws` or `setup-azure` draft that a Quick_Connect create names, or the
   * error: `draft-not-found` where the Session holds no such draft of the request's adapter type,
   * and the not-qualifying issue for an Azure selection that cannot read the whole subscription.
   */
  #quickConnectDraft(
    request: AdminConnectionRequest,
    actor: AdminActor,
  ): AdminResult<ConnectionDraft> {
    const notFoundError = failed({ kind: "draft-not-found", message: DRAFT_NOT_FOUND_MESSAGE });
    const session = actor.session;
    if (session === undefined || request.adapterType === "simulated") return notFoundError;
    const draftId = request.draftId;
    const draft = draftId === undefined ? undefined : this.#drafts?.find(session.key, draftId);
    if (
      draft === undefined ||
      draft.adapterType !== request.adapterType ||
      draft.connectionKind !== "quick-connect" ||
      draft.result?.kind !== "setup"
    ) {
      return notFoundError;
    }
    const selection = draft.result.selection;
    if ("accountId" in selection !== (request.adapterType === "aws")) return notFoundError;
    if ("qualifies" in selection && !selection.qualifies) {
      return invalid([{ path: ["draftId"], message: NOT_QUALIFYING_MESSAGE }]);
    }
    return { ok: true, value: draft };
  }

  /**
   * The Session's `verify-azure` draft whose passed ownership check read the tenant and the
   * subscription (design choice 12), or `ownership-not-verified`. The store keeps a draft no
   * longer than 10 minutes from its creation, so a draft that it finds is not older.
   */
  #ownershipDraft(
    actor: AdminActor,
    draftId: string | undefined,
    tenantId: string | undefined,
    subscriptionId: string | undefined,
  ): AdminResult<ConnectionDraft> {
    const session = actor.session;
    const draft =
      session === undefined || draftId === undefined
        ? undefined
        : this.#drafts?.find(session.key, draftId);
    const result = draft?.result;
    if (
      draft === undefined ||
      draft.adapterType !== "azure" ||
      draft.connectionKind !== "always-on" ||
      result?.kind !== "ownership" ||
      !sameAzureId(result.tenantId, tenantId) ||
      !sameAzureId(result.subscriptionId, subscriptionId)
    ) {
      return failed({ kind: "ownership-not-verified", message: OWNERSHIP_NOT_VERIFIED_MESSAGE });
    }
    return { ok: true, value: draft };
  }

  /**
   * The ownership check of a change (design choice 12): needed where the change makes an Azure
   * Cloud_Connection Always_On or gives it another tenant or subscription. The stored tenant and
   * subscription are read through their Secret_References only where the request gives one of
   * them, to tell whether it changes; a stored value that cannot be read counts as changed. The
   * value is the draft to drop after the change, or none where no check was needed.
   */
  async #changeOwnership(
    request: AdminConnectionRequest,
    draft: Draft,
    stored: CloudConnection,
    actor: AdminActor,
  ): Promise<AdminResult<ConnectionDraft | undefined>> {
    if (draft.adapterType !== "azure" || draft.connectionKind !== "always-on") {
      return { ok: true, value: undefined };
    }
    const wasAlwaysOn = stored.adapterType === "azure" && stored.connectionKind === "always-on";
    const given = {
      tenantId: draft.credentials.tenantId,
      subscriptionId: draft.credentials.subscriptionId,
    };
    const effective: { tenantId?: string; subscriptionId?: string } = {};
    let changed = !wasAlwaysOn;
    const storedRefs = Object.fromEntries(
      (["tenantId", "subscriptionId"] as const).flatMap((name) => {
        const reference = wasAlwaysOn ? stored.credentials[name] : undefined;
        return reference === undefined ? [] : [[name, reference]];
      }),
    );
    const anyGiven = given.tenantId !== undefined || given.subscriptionId !== undefined;
    const resolved =
      anyGiven || changed
        ? await this.#secrets.resolveAll(storedRefs).catch(() => undefined)
        : undefined;
    for (const name of ["tenantId", "subscriptionId"] as const) {
      const storedValue = resolved?.ok === true ? resolved.values[name]?.reveal() : undefined;
      const value = given[name] ?? storedValue;
      if (value !== undefined) effective[name] = value;
      if (given[name] !== undefined && !sameAzureId(given[name], storedValue)) changed = true;
    }
    if (!changed) return { ok: true, value: undefined };
    const found = this.#ownershipDraft(
      actor,
      request.adapterType === "azure" ? request.draftId : undefined,
      effective.tenantId,
      effective.subscriptionId,
    );
    return found.ok ? { ok: true, value: found.value } : found;
  }

  /**
   * Hands the draft's Cloud_Identity over to the vault for the Administrator's Session and the new
   * Cloud_Connection (criterion 2.8) and writes `cloud-sign-in` after `cloud-connection-created`.
   * Where the draft has expired meanwhile, its store has revoked the Cloud_Identity and nothing is
   * connected; the Cloud_Connection is then in the No_Reader state until a User connects.
   */
  async #connectDraftIdentity(
    draft: ConnectionDraft,
    actor: AdminActor,
    connection: { readonly id: ConnectionId; readonly name: string },
  ): Promise<void> {
    const session = actor.session;
    const vault = this.#vault;
    // Without a vault the draft stays, so its store revokes the Cloud_Identity at its expiry.
    if (session === undefined || vault === undefined) return;
    const taken = this.#drafts?.take(session.key, draft.draftId);
    if (taken?.result?.kind !== "setup") return;
    const { identity } = taken.result;
    vault.connect(
      session.key,
      session.userId,
      connection.id,
      {
        kind: "connected",
        identityName: identity.identityName,
        credentials: identity.credentials,
        ...(identity.expiresAt !== undefined ? { expiresAt: identity.expiresAt } : {}),
        renewable: identity.renewable,
      },
      this.#runtime.clock.now(),
    );
    // A failed write is recorded by the AuditLog itself; the Cloud_Identity stays connected.
    await this.#audit.write({
      type: "cloud-sign-in",
      ...fieldsOf(actor),
      connection: { id: connection.id, name: connection.name },
      cloudIdentity: identity.identityName,
    });
  }

  /** The configured, then the saved Cloud_Connections, with no credential value (Req 1.10, 1.17). */
  connections(): ConnectionView[] {
    return [
      ...[...this.#configured.values()].map(configuredView),
      ...this.#store.load().connections.map((saved) => this.#savedView(saved.view)),
    ];
  }

  /** Resolves once every immediate refresh that runs has been applied or dropped. */
  async idle(): Promise<void> {
    while (this.#background.size > 0) {
      await Promise.all([...this.#background]);
    }
  }

  // -- Create ----------------------------------------------------------------------------------

  /** Creates a saved Cloud_Connection (file header; Req 1.1, 1.2, 1.4, 1.12, 1.17, 1.19). */
  async create(body: unknown, actor: AdminActor): Promise<AdminResult<ConnectionSaved>> {
    const saved = await this.#exclusive(() => this.#create(body, actor));
    return saved.ok ? this.#report(saved.value) : saved;
  }

  async #create(body: unknown, actor: AdminActor): Promise<AdminResult<SavedRuntime>> {
    const parsed = parseRequest(body);
    if (!parsed.ok) return parsed;
    let request = parsed.request;
    const notOffered = kindIssue(draftOf(request, undefined), this.#kindSetup);
    if (notOffered !== undefined) return failed(notOffered);
    // A Quick_Connect create takes its values and its Cloud_Identity from a completed draft
    // (keyless-connections design choice 5).
    let quickConnect: ConnectionDraft | undefined;
    if (request.adapterType !== "simulated" && request.connectionKind === "quick-connect") {
      const found = this.#quickConnectDraft(request, actor);
      if (!found.ok) return found;
      quickConnect = found.value;
      request = withDraftValues(request, quickConnect);
    }
    const draft = draftOf(request, undefined);
    const checked = await this.#check(draft);
    if (!checked.ok) return checked;
    // An Azure Always_On create needs the Session's ownership check of its subscription
    // (keyless-connections design choice 12).
    let ownership: ConnectionDraft | undefined;
    if (draft.adapterType === "azure" && draft.connectionKind === "always-on") {
      const found = this.#ownershipDraft(
        actor,
        request.adapterType === "azure" ? request.draftId : undefined,
        draft.credentials.tenantId,
        draft.credentials.subscriptionId,
      );
      if (!found.ok) return found;
      ownership = found.value;
    }

    // A draft's identifier was drawn and recorded as used when the draft was opened.
    const id = (quickConnect ?? ownership)?.connectionId ?? this.#drawId();
    const settings = settingsOf(draft);
    const target: AuditCloudConnectionTarget = {
      type: "cloud-connection",
      id,
      name: settings.name,
    };
    const accepted = await this.#audit.write({
      type: "cloud-connection-created",
      ...fieldsOf(actor),
      target,
    });
    if (!accepted.ok) return failed(auditUnavailable());

    let stage = 0;
    let created: SavedRuntime;
    try {
      const result = this.#store.save(
        id,
        settings,
        { credentials: draft.credentials, cloudSignIn: draft.signInSecrets },
        checked.key,
      );
      if (!result.ok) throw new ChangeFailure(result.message);
      stage = 1;
      const runtime = await this.#register(result.saved.connection);
      stage = 2;
      const initial = createWorldState({
        connectionId: id,
        connectionName: settings.name,
        settings: this.#worldSettings(id),
        capabilitySet: runtime.capabilitySet,
        refreshInterval: this.#refreshInterval,
        activityIntervalSeconds: activityIntervalSecondsOf(result.saved.connection),
      });
      this.#sync.addConnection(initial, runtime.adapter);
      stage = 3;
      this.#search.load(initial);
      this.#scheduler.addConnection({ connectionId: id, refreshInterval: this.#refreshInterval });
      stage = 4;
      this.#hallData.invalidateConnection(id);
      created = { saved: result.saved, runtime };
    } catch (error) {
      await bestEffort([
        () => stage >= 4 && this.#scheduler.removeConnection(id),
        () => stage >= 3 && this.#search.removeConnection(id),
        () => stage >= 3 && this.#sync.removeConnection(id),
        () => stage >= 2 && this.#inventory.remove(id),
        // Always: a save that threw after writing the row but before a ciphertext left the row.
        () => this.#store.delete(id),
        () => this.#hallData.invalidateConnection(id),
      ]);
      // The draft stays, so its store revokes a Cloud_Identity that it holds at its expiry.
      return this.#failed("cloud-connection-create-failed", actor, target, error);
    }
    // After the save, outside the rollback: the draft's Cloud_Identity reads for the new
    // Cloud_Connection, and the immediate refresh of `#report` follows (keyless-connections design
    // choice 5). A used ownership check is dropped.
    if (quickConnect !== undefined) {
      await this.#connectDraftIdentity(quickConnect, actor, target);
    }
    if (ownership !== undefined && actor.session !== undefined) {
      this.#drafts?.take(actor.session.key, ownership.draftId);
    }
    return { ok: true, value: created };
  }

  // -- Change ----------------------------------------------------------------------------------

  /** Changes a saved Cloud_Connection, keeping what the request leaves out (Req 1.2, 1.3, 1.4, 1.8). */
  async change(
    id: ConnectionId,
    body: unknown,
    actor: AdminActor,
  ): Promise<AdminResult<ConnectionSaved>> {
    const saved = await this.#exclusive(() => this.#change(id, body, actor));
    return saved.ok ? this.#report(saved.value) : saved;
  }

  async #change(
    id: ConnectionId,
    body: unknown,
    actor: AdminActor,
  ): Promise<AdminResult<SavedRuntime>> {
    const existing = this.#savedOrError(id);
    if (!existing.ok) return existing;
    const old = existing.value;
    const parsed = parseRequest(body, old.view.name);
    if (!parsed.ok) return parsed;
    const draft = draftOf(parsed.request, existingOf(old.connection));
    const checked = await this.#check(draft);
    if (!checked.ok) return checked;
    const ownership = await this.#changeOwnership(parsed.request, draft, old.connection, actor);
    if (!ownership.ok) return ownership;

    const settings = settingsOf(draft);
    const target: AuditCloudConnectionTarget = {
      type: "cloud-connection",
      id,
      name: old.view.name,
    };
    const accepted = await this.#audit.write({
      type: "cloud-connection-changed",
      ...fieldsOf(actor),
      target,
    });
    if (!accepted.ok) return failed(auditUnavailable());

    const oldCredentials = this.#storage.loadCredentials(id);
    const previous = this.#inventory.connection(id);
    const previousState = this.#sync.state(id);
    let stage = 0;
    try {
      const result = this.#store.save(
        id,
        settings,
        { credentials: draft.credentials, cloudSignIn: draft.signInSecrets },
        checked.key,
      );
      if (!result.ok) throw new ChangeFailure(result.message);
      stage = 1;
      for (const setting of draft.drop.credential) {
        this.#storage.deleteCredential(id, "credential", setting);
      }
      for (const setting of draft.drop.signIn) {
        this.#storage.deleteCredential(id, "cloud-sign-in", setting);
      }
      const current = this.#store.get(id);
      if (current === undefined) {
        throw new ChangeFailure(
          "The saved Cloud_Connection could not be read back after the save.",
        );
      }
      const connection = withSeedOf(current.connection, previous?.connection, draft);
      stage = 2;
      const runtime = await this.#register(connection);
      this.#swap(id, runtime, previousState, settings.name);
      stage = 3;
      // A used ownership check is dropped (keyless-connections design choice 12).
      if (ownership.value !== undefined && actor.session !== undefined) {
        this.#drafts?.take(actor.session.key, ownership.value.draftId);
      }
      return { ok: true, value: { saved: current, runtime } };
    } catch (error) {
      await bestEffort([
        async () => {
          if (stage < 2 || previous === undefined) return;
          const restored = await this.#register(previous.connection);
          this.#swap(id, restored, previousState, previousState?.connectionName ?? old.view.name);
        },
        // Always: a save that threw part-way may have changed the row or some ciphertexts.
        () => this.#restoreStore(id, settingsOfView(old.view), oldCredentials),
      ]);
      return this.#failed("cloud-connection-change-failed", actor, target, error);
    }
  }

  /**
   * Puts a re-registered Cloud_Connection into the running components: the State_Sync entry with
   * the new adapter over the WorldState it had, renamed where the name changed, the
   * Search_Service, the scheduler entry, and the HallDataService memo.
   */
  #swap(
    id: ConnectionId,
    runtime: ConnectionRuntime,
    previousState: WorldState | undefined,
    name: string,
  ): void {
    const initial =
      previousState === undefined
        ? createWorldState({
            connectionId: id,
            connectionName: name,
            settings: this.#worldSettings(id),
            capabilitySet: runtime.capabilitySet,
            refreshInterval: this.#refreshInterval,
            activityIntervalSeconds: activityIntervalSecondsOf(runtime.connection),
          })
        : { ...previousState, capabilitySet: runtime.capabilitySet };
    this.#sync.removeConnection(id);
    this.#sync.addConnection(initial, runtime.adapter);
    this.#sync.renameConnection(id, name);
    this.#search.load(this.#sync.state(id) ?? initial);
    const scheduled = { connectionId: id, refreshInterval: this.#refreshInterval };
    try {
      this.#scheduler.replaceConnection(scheduled);
    } catch {
      // Not scheduled, as before startup was wired: schedule it now.
      this.#scheduler.addConnection(scheduled);
    }
    this.#hallData.invalidateConnection(id);
  }

  // -- Delete ----------------------------------------------------------------------------------

  /** Deletes a saved Cloud_Connection and everything that names it (Req 1.6, 1.8; design choice 8). */
  async delete(id: ConnectionId, actor: AdminActor): Promise<AdminResult<void>> {
    return this.#exclusive(() => this.#delete(id, actor));
  }

  async #delete(id: ConnectionId, actor: AdminActor): Promise<AdminResult<void>> {
    const existing = this.#savedOrError(id);
    if (!existing.ok) return existing;
    const old = existing.value;
    const target: AuditCloudConnectionTarget = {
      type: "cloud-connection",
      id,
      name: old.view.name,
    };
    const accepted = await this.#audit.write({
      type: "cloud-connection-deleted",
      ...fieldsOf(actor),
      target,
    });
    if (!accepted.ok) return failed(auditUnavailable());

    // What a rollback restores.
    const previous = this.#inventory.connection(id);
    const previousState = this.#sync.state(id);
    const oldCredentials = this.#storage.loadCredentials(id);
    const stored = this.#storage.loadLayouts();
    const storedHalls = stored.dataHalls.filter((hall) => hall.connectionId === id);
    const halls: readonly DataHall[] = [...storedHalls, ...(previousState?.layout.dataHalls ?? [])];
    const hallIds: DataHallId[] = unique([
      ...halls.map((hall) => hall.id),
      ...stored.problems.filter((problem) => problem.connectionId === id).map((p) => p.dataHall),
    ]);
    const applied = this.#appliedDefinitions(id, unique(halls.map((hall) => hall.regionName)));

    let stage = 0;
    try {
      this.#inventory.remove(id);
      this.#scheduler.removeConnection(id);
      this.#search.removeConnection(id);
      stage = 1;
      this.#store.delete(id);
      stage = 2;
      for (const hall of hallIds) {
        this.#storage.deleteLayout(hall);
      }
      stage = 3;
      this.#definitions.removeConnection(id);
      stage = 4;
      // Last, so a delete that failed before has taken no Data_Hall off a client's list.
      this.#sync.removeConnection(id, { announce: true });
      this.#hallData.invalidateConnection(id);
    } catch (error) {
      await bestEffort([
        () => {
          if (stage < 3) return;
          for (const item of applied) this.#definitions.apply(item);
        },
        () => {
          if (stage < 2) return;
          for (const hall of storedHalls) {
            this.#storage.saveLayout(hall, stored.middleOut.has(hall.id));
          }
        },
        () => stage >= 1 && this.#restoreStore(id, settingsOfView(old.view), oldCredentials),
        async () => {
          if (previous === undefined) return;
          const restored = await this.#register(previous.connection);
          this.#swap(id, restored, previousState, previousState?.connectionName ?? old.view.name);
        },
      ]);
      return this.#failed("cloud-connection-delete-failed", actor, target, error);
    }
    // After the delete, outside the rollback: the deleted Cloud_Connection's active Operations
    // fail with Not_Found (vm-operations, "The Cloud_Connection was removed.").
    this.#onConnectionRemoved?.(id);
    return { ok: true, value: undefined };
  }

  /** The Layout_Definitions and Topology_Definitions in effect for the Data_Halls of the Regions. */
  #appliedDefinitions(id: ConnectionId, regions: readonly string[]): Definition[] {
    const items: Definition[] = [];
    for (const region of regions) {
      const layout = this.#definitions.applied("layout", id, region);
      if (layout !== undefined) items.push({ kind: "layout", definition: structuredClone(layout) });
      const topology = this.#definitions.applied("topology", id, region);
      if (topology !== undefined) {
        items.push({ kind: "topology", definition: structuredClone(topology) });
      }
    }
    return items;
  }

  // -- Test ------------------------------------------------------------------------------------

  /**
   * Authenticates a transient adapter of the request's values, over an existing Cloud_Connection's
   * where `connectionId` is given, within 30 seconds, and changes nothing (Req 1.5; design choice 5).
   */
  async test(request: TestConnectionRequest): Promise<AdminResult<AdminTestResult>> {
    const parsed = parseRequest(request.values);
    if (!parsed.ok) return parsed;

    let base: CloudConnection | undefined;
    if (request.connectionId !== undefined) {
      base =
        this.#inventory.connection(request.connectionId)?.connection ??
        this.#configured.get(request.connectionId) ??
        this.#store.get(request.connectionId)?.connection;
      if (base === undefined) return failed(notFound(request.connectionId));
    }
    const draft = draftOf(parsed.request, base === undefined ? undefined : existingOf(base));
    const notOffered = kindIssue(draft, this.#kindSetup);
    if (notOffered !== undefined) return failed(notOffered);
    // The Stored_Keys_Setting does not touch Backend_Configuration Cloud_Connections (criterion 3.4).
    const configuredBase =
      request.connectionId !== undefined && this.#configured.has(request.connectionId);
    const storedKey = configuredBase
      ? undefined
      : storedKeyIssues(draft, this.#kindSetup.storedKeys);
    if (storedKey !== undefined) return failed(storedKey);
    const issues = [...missingFields(draft, this.#kindSetup), ...this.#countIssues(draft)];
    if (issues.length > 0) return invalid(issues);
    const typeIssue = this.#adapterTypeIssue(draft);
    if (typeIssue !== undefined) return invalid([typeIssue]);

    const values: Record<string, SecretValue> = {};
    if (base !== undefined && base.adapterType === draft.adapterType) {
      const kept = Object.fromEntries(
        Object.entries(base.credentials).filter(
          ([name]) =>
            !Object.hasOwn(draft.credentials, name) && !draft.drop.credential.includes(name),
        ),
      );
      const resolved = await this.#secrets.resolveAll(kept);
      if (!resolved.ok) {
        return {
          ok: true,
          value: { ok: false, providerError: resolved.errors.map((e) => e.message).join(" ") },
        };
      }
      Object.assign(values, resolved.values);
    }
    for (const [name, value] of Object.entries(draft.credentials)) {
      values[name] = new SecretValue(value);
    }

    // A saved or new Cloud_Connection assumes its role with the deployment's ExternalId; a
    // Backend_Configuration one as before (keyless-connections design choices 10 and 11).
    const asSaved =
      this.#deploymentExternalId !== undefined &&
      (base === undefined || !this.#configured.has(base.id));
    const connection = withSeedOf(
      transientConnection(base?.id ?? TEST_CONNECTION_ID, draft, asSaved),
      base,
      draft,
    );
    const source: CredentialSource = { current: () => values };
    const creation = createCloudAdapter(connection, {
      registry: this.#registry,
      runtime: this.#runtime,
      constructors: this.#constructors,
      ...(this.#cloudSignInFlows !== undefined ? { cloudSignInFlows: this.#cloudSignInFlows } : {}),
      ...(asSaved && this.#deploymentExternalId !== undefined
        ? { deploymentExternalId: this.#deploymentExternalId }
        : {}),
      credentialsOf: () => source,
    });
    if (!creation.ok) return invalid([{ path: ["adapterType"], message: creation.fault.message }]);
    return { ok: true, value: await this.#authenticate(creation.created.adapter) };
  }

  // -- Layout_Definitions ----------------------------------------------------------------------

  /**
   * Checks an uploaded Layout_Definition file (Req 3.1): the Layout_Parser's errors (criteria 2,
   * 3, 18, and 22), then, for a parsed file, the errors of criteria 4 to 8, 23, and 24
   * (`checkLayoutFile`), then, for a file without those, whether the Data_Hall that it names exists
   * (Req 3.19). A valid file waits in the `DefinitionStore` under the returned token for the
   * Session (design choice 6). No Layout changes.
   */
  uploadLayout(file: string, session: SessionKey): AdminUploadResult {
    const declarations = this.#registry.declarations;
    const parsed = parseLayoutDefinitionFile(file, {
      equipmentKinds: declarations.flatMap(({ equipmentKinds }) =>
        equipmentKinds.map((k) => k.name),
      ),
      rackKinds: declarations.flatMap(({ rackKinds }) => rackKinds.map((k) => k.name)),
    });
    if (!parsed.ok) return { valid: false, errors: parsed.errors };
    const { definition } = parsed;
    const errors = checkLayoutFile(definition, this.#registry, this.#settings.layoutOptions);
    if (errors.length > 0) return { valid: false, errors };
    if (this.#dataHall(definition.connectionId, definition.regionName) === undefined) {
      return {
        valid: false,
        errors: [{ reason: noDataHallText(definition.connectionId, definition.regionName) }],
      };
    }
    const token = this.#definitions.upload({ kind: "layout", definition }, session);
    return { valid: true, token };
  }

  /**
   * Applies an uploaded Layout_Definition (Req 3.13, 3.17, 3.19; design, "What administration adds
   * to the existing flows", item 3): an expired, unknown, or other Session's token, or a token of a
   * Topology_Definition, is `upload-not-found`, and a Data_Hall that no longer exists is
   * `data-hall-not-found`, both before anything changes. Then the Audit_Entry (Req 4.1, 4.2), the
   * definition put in effect for its Data_Hall in place of the one before, and one `definitions`
   * step of the State_Sync. A failure after the Audit_Entry puts the definition in effect before
   * back and writes the `-failed` entry (Req 4.3). The token stays until the apply succeeds.
   */
  async applyLayout(
    token: string,
    session: SessionKey,
    actor: AdminActor,
  ): Promise<AdminResult<void>> {
    return this.#exclusive(() => this.#applyLayout(token, session, actor));
  }

  async #applyLayout(
    token: string,
    session: SessionKey,
    actor: AdminActor,
  ): Promise<AdminResult<void>> {
    const uploaded = this.#definitions.get(token, session);
    if (uploaded?.kind !== "layout") return failed(uploadNotFound());
    const definition = structuredClone(uploaded.definition);
    const { connectionId, regionName } = definition;
    const hall = this.#dataHall(connectionId, regionName);
    if (hall === undefined) return failed(dataHallNotFound(connectionId, regionName));

    const target: AuditDataHallTarget = {
      type: "data-hall",
      id: hall.id,
      connectionId,
      regionName,
    };
    const accepted = await this.#audit.write({
      type: "layout-definition-applied",
      ...fieldsOf(actor),
      target,
    });
    if (!accepted.ok) return failed(auditUnavailable());

    const before = this.#definitions.applied("layout", connectionId, regionName);
    const previous = before === undefined ? undefined : structuredClone(before);
    let stage = 0;
    try {
      this.#definitions.apply({ kind: "layout", definition });
      stage = 1;
      this.#sync.applyDefinitions(connectionId);
      // A `definitions` step that failed is recorded by the State_Sync and changes nothing, so
      // the WorldState's settings tell whether the definition took effect.
      const inEffect = this.#sync
        .state(connectionId)
        ?.settings.layoutDefinitions.find(
          (item) => dataHallId(item.connectionId, item.regionName) === hall.id,
        );
      if (
        !isDeepStrictEqual(inEffect, this.#definitions.applied("layout", connectionId, regionName))
      ) {
        throw new ChangeFailure(
          "The State_Sync could not map the Data_Hall with the Layout_Definition.",
        );
      }
      this.#definitions.take(token, session);
      return { ok: true, value: undefined };
    } catch (error) {
      await bestEffort([
        () => {
          if (stage < 1) return;
          if (previous === undefined) {
            this.#definitions.withdraw("layout", connectionId, regionName);
          } else {
            this.#definitions.apply({ kind: "layout", definition: previous });
          }
        },
        () => stage >= 1 && this.#sync.applyDefinitions(connectionId),
      ]);
      return this.#definitionFailed("layout-definition-apply-failed", actor, target, error);
    }
  }

  /**
   * The Layout_Definition file of a Data_Hall's current Layout (Req 3.11), from the options in
   * effect for it (`layoutDefinitionOfDataHall`); `data-hall-not-found` where no Data_Hall has the
   * Cloud_Connection identifier and the Region name.
   */
  exportLayout(connectionId: ConnectionId, regionName: string): AdminResult<string> {
    const state = this.#sync.state(connectionId);
    const hall = this.#dataHall(connectionId, regionName);
    if (state === undefined || hall === undefined) {
      return failed(dataHallNotFound(connectionId, regionName));
    }
    const applied =
      state.settings.layoutDefinitions.find(
        (item) => dataHallId(item.connectionId, item.regionName) === hall.id,
      ) ?? null;
    const declarations = this.#registry.declarations;
    const options = withLayoutDefinitionOptions(
      state.settings.layoutOptions,
      applied,
      declarations,
    );
    return {
      ok: true,
      value: printLayoutDefinitionFile(layoutDefinitionOfDataHall(hall, options, declarations)),
    };
  }

  // -- Topology_Definitions --------------------------------------------------------------------

  /**
   * Checks an uploaded Topology_Definition file (Req 5.1): the Topology_Parser's errors (criteria
   * 3 to 6 and 8), then, for a parsed file, the duplicate keys (criterion 7, `checkTopologyKeys`),
   * then, for a file without those, whether the Data_Hall that it names exists (criterion 10), and
   * then the references that neither the file nor the reported Inventory of that Data_Hall holds
   * (criterion 9, `checkTopologyReferences`), together with each identifier that names a derived
   * item (network-topology design choice 23, `checkDerivedReferences`). A valid file waits in the `DefinitionStore` under the
   * returned token for the Session (design choice 6). No Inventory changes.
   */
  uploadTopology(file: string, session: SessionKey): AdminUploadResult {
    const parsed = parseTopologyDefinitionFile(
      file,
      this.#registry.declarations.map(({ declaration }) => declaration),
    );
    if (!parsed.ok) return { valid: false, errors: parsed.errors };
    const { definition } = parsed;
    const keyErrors = checkTopologyKeys(definition);
    if (keyErrors.length > 0) return { valid: false, errors: keyErrors };
    const { connectionId, regionName } = definition;
    if (this.#dataHall(connectionId, regionName) === undefined) {
      return { valid: false, errors: [{ reason: noDataHallText(connectionId, regionName) }] };
    }
    const referenceErrors = [
      ...checkDerivedReferences(definition),
      ...checkTopologyReferences(definition, this.#reportedHallItems(connectionId, regionName)),
    ];
    if (referenceErrors.length > 0) return { valid: false, errors: referenceErrors };
    const token = this.#definitions.upload({ kind: "topology", definition }, session);
    return { valid: true, token };
  }

  /**
   * Applies an uploaded Topology_Definition (Req 5.10, 5.11, 5.12, 5.15; design, "What
   * administration adds to the existing flows", item 4): the token and the Data_Hall are checked as
   * `applyLayout` checks them, before anything changes. Then the Audit_Entry (Req 4.1, 4.2), the
   * definition put in effect for its Data_Hall in place of the one before (Req 5.11), and one
   * immediate refresh of the Cloud_Connection, whose normalization merges the new items and records
   * the supersessions (Req 5.13), so the result reaches every client in one State_Sync update
   * (Req 5.15). A failure after the Audit_Entry puts the definition in effect before back and
   * writes the `-failed` entry (Req 4.3). The refresh runs in the background; `idle()` waits for
   * it, and a refresh that fails is reported as an `immediate-refresh-failed` problem, with the
   * definition in effect for the next refresh.
   */
  async applyTopology(
    token: string,
    session: SessionKey,
    actor: AdminActor,
  ): Promise<AdminResult<void>> {
    return this.#exclusive(() => this.#applyTopology(token, session, actor));
  }

  async #applyTopology(
    token: string,
    session: SessionKey,
    actor: AdminActor,
  ): Promise<AdminResult<void>> {
    const uploaded = this.#definitions.get(token, session);
    if (uploaded?.kind !== "topology") return failed(uploadNotFound());
    const definition = structuredClone(uploaded.definition);
    const { connectionId, regionName } = definition;
    const hall = this.#dataHall(connectionId, regionName);
    if (hall === undefined) return failed(dataHallNotFound(connectionId, regionName));

    const target: AuditDataHallTarget = {
      type: "data-hall",
      id: hall.id,
      connectionId,
      regionName,
    };
    const accepted = await this.#audit.write({
      type: "topology-definition-applied",
      ...fieldsOf(actor),
      target,
    });
    if (!accepted.ok) return failed(auditUnavailable());

    const before = this.#definitions.applied("topology", connectionId, regionName);
    const previous = before === undefined ? undefined : structuredClone(before);
    let stage = 0;
    try {
      const runtime = this.#inventory.connection(connectionId);
      if (runtime === undefined) {
        throw new ChangeFailure("The Inventory_Service holds no such Cloud_Connection to refresh.");
      }
      this.#definitions.apply({ kind: "topology", definition });
      stage = 1;
      this.#definitions.take(token, session);
      this.#refreshNow(connectionId, runtime);
      return { ok: true, value: undefined };
    } catch (error) {
      await bestEffort([
        () => {
          if (stage < 1) return;
          if (previous === undefined) {
            this.#definitions.withdraw("topology", connectionId, regionName);
          } else {
            this.#definitions.apply({ kind: "topology", definition: previous });
          }
        },
      ]);
      return this.#definitionFailed("topology-definition-apply-failed", actor, target, error);
    }
  }

  /**
   * The Topology_Definition file in effect for a Data_Hall (Req 5.18): every entry whose kind an
   * enabled declaration declares, superseded entries included, in the order of the definition; a
   * file without entries where none is in effect. `data-hall-not-found` where no Data_Hall has the
   * Cloud_Connection identifier and the Region name.
   */
  exportTopology(connectionId: ConnectionId, regionName: string): AdminResult<string> {
    if (this.#dataHall(connectionId, regionName) === undefined) {
      return failed(dataHallNotFound(connectionId, regionName));
    }
    const applied = this.#definitions.applied("topology", connectionId, regionName);
    const declarations = this.#registry.declarations.map(({ declaration }) => declaration);
    const declared = (names: Iterable<{ readonly name: KindName }>) =>
      new Set<string>([...names].map(({ name }) => name));
    const entityKinds = declared(declarations.flatMap((d) => d.entityKinds));
    const componentKinds = declared(declarations.flatMap((d) => d.componentKinds));
    const linkKinds = declared(declarations.flatMap((d) => d.linkKinds));
    const associationKinds = declared(declarations.flatMap((d) => d.associationKinds));
    const file: TopologyDefinitionFile = {
      connectionId,
      regionName,
      entities: (applied?.entities ?? []).filter((entry) => entityKinds.has(entry.kind)),
      components: (applied?.components ?? []).filter((entry) => componentKinds.has(entry.kind)),
      links: (applied?.links ?? []).filter((entry) => linkKinds.has(entry.kind)),
      memberships: (applied?.memberships ?? []).filter((entry) =>
        associationKinds.has(entry.associationKind),
      ),
    };
    return { ok: true, value: printTopologyDefinitionFile(file) };
  }

  /**
   * The reported Inventory of a Data_Hall, as `checkTopologyReferences` reads it: the
   * Cloud_Connection's Inventory without the items that the Topology_Definition in effect for the
   * Data_Hall adds. An item of that definition that a reported item superseded, as the last full
   * read recorded it, is reported and stays (Req 5.13).
   */
  #reportedHallItems(connectionId: ConnectionId, regionName: string): ReportedHallItems {
    const inventory = this.#sync.state(connectionId)?.inventory;
    if (inventory === undefined) return { entities: [], components: [], links: [] };
    const applied = this.#definitions.applied("topology", connectionId, regionName);
    if (applied === undefined) return inventory;
    const hall = dataHallId(connectionId, regionName);
    const superseded = new Set<string>();
    for (const problem of this.#inventory.recordedProblems(connectionId)) {
      if (
        problem.kind === "topology-entry-superseded" &&
        problem.dataHall === hall &&
        problem.entryCategory !== "membership"
      ) {
        superseded.add(problem.key);
      }
    }
    const added = new Set<string>(
      [
        ...applied.entities.map((entry) => entityKey(connectionId, entry.id)),
        ...applied.components.map((entry) => componentKey(connectionId, entry.id)),
        ...applied.links.map((entry) => linkKey(connectionId, entry.id)),
      ].filter((key) => !superseded.has(key)),
    );
    return {
      entities: inventory.entities.filter((entity) => !added.has(entity.key)),
      components: inventory.components.filter((component) => !added.has(component.key)),
      links: inventory.links.filter((link) => !added.has(link.key)),
    };
  }

  // -- Records ---------------------------------------------------------------------------------

  /**
   * The records shown to Administrators (Req 1.11, 1.13 to 1.15, 1.18, 3.15, 3.16, 3.25, 5.13;
   * design choice 15), per configured and saved Cloud_Connection, read from the running components
   * by `collectRecords`, which re-derives nothing.
   */
  records(): AdministratorRecords {
    return collectRecords({
      connections: this.connections().map(({ id, name }) => ({ id, name })),
      inventory: this.#inventory,
      stateSync: this.#sync,
      storedLayoutProblems: this.#storedLayoutProblems,
      ...(this.#consoleLinks !== undefined ? { consoleLinks: this.#consoleLinks } : {}),
    });
  }

  /** The Data_Hall of the Region of a Cloud_Connection that the State_Sync holds, if any. */
  #dataHall(connectionId: ConnectionId, regionName: string): DataHall | undefined {
    const id = dataHallId(connectionId, regionName);
    return this.#sync.state(connectionId)?.layout.dataHalls.find((hall) => hall.id === id);
  }

  /** Writes the `-failed` Audit_Entry of a definition apply and returns the change-failed error. */
  async #definitionFailed<T>(
    type: "layout-definition-apply-failed" | "topology-definition-apply-failed",
    actor: AdminActor,
    target: AuditDataHallTarget,
    error: unknown,
  ): Promise<AdminResult<T>> {
    const reason = reasonOf(error);
    await this.#audit.write({ type, ...fieldsOf(actor), target, reason });
    return failed({
      kind: "change-failed",
      message: "The change failed and was rolled back.",
      reason,
    });
  }

  // -- Shared steps ----------------------------------------------------------------------------

  /** Runs one create, change, or delete after those before it. */
  #exclusive<T>(run: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(run, run);
    this.#tail = result.catch(() => undefined);
    return result;
  }

  /** The saved Cloud_Connection, or the error of a configured or unknown identifier (Req 1.8). */
  #savedOrError(id: ConnectionId): AdminResult<SavedConnection> {
    if (this.#configured.has(id)) {
      return failed({
        kind: "defined-in-configuration",
        message: DEFINED_IN_CONFIGURATION_MESSAGE,
      });
    }
    const saved = this.#store.get(id);
    return saved === undefined ? failed(notFound(id)) : { ok: true, value: saved };
  }

  /**
   * A copy of a saved Cloud_Connection's view; a row that holds a stored key the Stored_Keys_Setting
   * refuses keeps loading and reading, and its view carries `storedKeysRefused` (design choice 14).
   */
  #savedView(view: ConnectionView): ConnectionView {
    const copy = structuredClone(view);
    return this.#kindSetup.storedKeys === "refused" &&
      holdsStoredKey(view.adapterType, view.credentialNames)
      ? { ...copy, storedKeysRefused: true }
      : copy;
  }

  /** The checks of a draft before anything changes, and the credential key that its save needs. */
  async #check(
    draft: Draft,
  ): Promise<
    { readonly ok: true; readonly key: Uint8Array | undefined } | { ok: false; error: AdminError }
  > {
    const notOffered = kindIssue(draft, this.#kindSetup);
    if (notOffered !== undefined) return failed(notOffered);
    const storedKey = storedKeyIssues(draft, this.#kindSetup.storedKeys);
    if (storedKey !== undefined) return failed(storedKey);
    const issues = [...missingFields(draft, this.#kindSetup), ...this.#countIssues(draft)];
    if (issues.length > 0) return invalid(issues);
    const typeIssue = this.#adapterTypeIssue(draft);
    if (typeIssue !== undefined) return invalid([typeIssue]);
    const holdsSecret =
      Object.keys(draft.credentials).length > 0 || Object.keys(draft.signInSecrets).length > 0;
    if (!holdsSecret) return { ok: true, key: undefined };
    const key = await this.#readCredentialKey();
    if (key === undefined) {
      return failed({ kind: "credential-key-unavailable", message: NO_CREDENTIAL_KEY_MESSAGE });
    }
    return { ok: true, key };
  }

  /** Each simulation count outside its declared range, with the Extension, count, and range (Req 1.12). */
  #countIssues(draft: Draft): AdminRequestIssue[] {
    if (!draft.simGiven || draft.simSettings === undefined) return [];
    const faults = checkSimulationCounts(
      this.#registry.declarations.map(({ declaration }) => declaration),
      [{ connection: draft.name ?? "", extensionCounts: draft.simSettings.extensionCounts }],
    );
    return faults.map((fault) => ({
      path: [
        "simulated",
        "extensionCounts",
        ...fault.extensions.slice(0, 1),
        ...(fault.setting !== undefined ? [fault.setting] : []),
      ],
      message: fault.message,
    }));
  }

  /** The issue of an adapter type that this build does not provide. */
  #adapterTypeIssue(draft: Draft): AdminRequestIssue | undefined {
    const faults = adapterTypeFaults(
      [{ id: TEST_CONNECTION_ID, name: draft.name ?? "", adapterType: draft.adapterType }],
      this.#constructors,
    );
    if (faults.length === 0) return undefined;
    return {
      path: ["adapterType"],
      message: `This build of the Rackwalk_Backend does not provide the adapter type ${JSON.stringify(draft.adapterType)}`,
    };
  }

  /** The 32 bytes of `storage.credentialKey`, read again now; `undefined` where none can be read. */
  async #readCredentialKey(): Promise<Uint8Array | undefined> {
    if (this.#credentialKey === undefined) return undefined;
    try {
      const resolved = await this.#secrets.resolve(this.#credentialKey);
      return resolved.ok ? decodeCredentialKey(resolved.value) : undefined;
    } catch {
      return undefined;
    }
  }

  /** A version-4 UUID that no Cloud_Connection has held (design choice 3); the save records it. */
  #drawId(): ConnectionId {
    for (let draw = 0; draw < MAX_ID_DRAWS; draw += 1) {
      const candidate = this.#randomUuid() as ConnectionId;
      if (!this.#configured.has(candidate) && !this.#store.isUsed(candidate)) {
        return candidate;
      }
    }
    throw new Error(`No unused Cloud_Connection identifier was drawn in ${MAX_ID_DRAWS} draws.`);
  }

  #worldSettings(id: ConnectionId): WorldSettings {
    return { ...this.#settings, layoutDefinitions: [...this.#definitions.layoutDefinitions(id)] };
  }

  async #register(connection: CloudConnection): Promise<ConnectionRuntime> {
    const registered = await this.#inventory.register(connection);
    if (!registered.ok) throw new ChangeFailure(registered.fault.message);
    return registered.connection;
  }

  /** Puts a saved row and its ciphertexts back as they were. */
  #restoreStore(
    id: ConnectionId,
    settings: SavedConnectionSettings,
    credentials: readonly SavedCredential[],
  ): void {
    this.#store.save(id, settings, {});
    const kept = new Set(credentials.map(({ scope, setting }) => `${scope}/${setting}`));
    for (const row of this.#storage.loadCredentials(id)) {
      if (!kept.has(`${row.scope}/${row.setting}`)) {
        this.#storage.deleteCredential(id, row.scope, row.setting);
      }
    }
    for (const row of credentials) {
      this.#storage.saveCredential(row);
    }
  }

  /** Writes the `-failed` Audit_Entry with the reason and returns the change-failed error (Req 4.3). */
  async #failed<T>(
    type:
      | "cloud-connection-create-failed"
      | "cloud-connection-change-failed"
      | "cloud-connection-delete-failed",
    actor: AdminActor,
    target: AuditCloudConnectionTarget,
    error: unknown,
  ): Promise<AdminResult<T>> {
    const reason = reasonOf(error);
    // A failed write is recorded by the AuditLog itself; the change is reported failed either way.
    await this.#audit.write({ type, ...fieldsOf(actor), target, reason });
    return failed({
      kind: "change-failed",
      message: "The change failed and was rolled back.",
      reason,
    });
  }

  /** Starts the immediate refresh of a saved Cloud_Connection and reports its authentication. */
  async #report({ saved, runtime }: SavedRuntime): Promise<AdminResult<ConnectionSaved>> {
    this.#refreshNow(saved.connection.id, runtime);
    const authentication = await this.#authenticate(runtime.adapter);
    return { ok: true, value: { connection: structuredClone(saved.view), authentication } };
  }

  /**
   * One refresh at once (Req 1.3), fed to the State_Sync as the scheduler feeds a `tick` result. A
   * result that arrives after the Cloud_Connection was changed again or deleted is dropped.
   */
  #refreshNow(id: ConnectionId, runtime: ConnectionRuntime): void {
    const run = (async () => {
      let result: TickResult;
      try {
        result = await this.#inventory.tick(id);
      } catch (error) {
        this.#problem(id, `The immediate refresh could not run (${nameOf(error)}).`);
        return;
      }
      if (this.#inventory.connection(id)?.adapter !== runtime.adapter) return;
      try {
        this.#feed(id, result);
      } catch (error) {
        this.#problem(id, `The immediate refresh could not be applied (${nameOf(error)}).`);
      }
    })();
    this.#background.add(run);
    void run.finally(() => this.#background.delete(run));
  }

  #feed(id: ConnectionId, result: TickResult): void {
    const state = this.#sync.state(id);
    if (state === undefined) return;
    const current = state.connectionStatus;
    const { availability } = result;
    const refreshed = result.outcome === "refreshed";
    const status: CloudConnectionStatus = {
      lastSuccessfulRefresh: refreshed ? this.#runtime.clock.now() : current.lastSuccessfulRefresh,
      refreshInterval: this.#refreshInterval,
      readRequestsFailing: refreshed ? false : current.readRequestsFailing,
      unavailable: availability.unavailable,
      ...(availability.unavailable && availability.unavailableError !== undefined
        ? { unavailableError: availability.unavailableError }
        : {}),
      // The activity reads have a timer of their own (hall-polish Req 26.14); kept as they are.
      lastActivityRead: current.lastActivityRead ?? null,
      activityIntervalSeconds: current.activityIntervalSeconds ?? 0,
      // Only a Quick_Connect Cloud_Connection in the No_Reader state carries it (keyless-connections
      // design choice 8).
      ...(availability.noReader === true ? { noReader: true as const } : {}),
    };
    const change: ConnectionStatusChange = {
      status,
      connectionErrors: availability.connectionErrors,
    };
    if (result.outcome === "refreshed") {
      this.#sync.applyFullRefresh(id, result.refresh, change);
    } else {
      this.#sync.updateStatus(id, change);
    }
  }

  /** Authenticates, raced against 30 seconds (Req 1.4, 1.5). */
  async #authenticate(adapter: Pick<CloudAdapter, "authenticate">): Promise<AdminTestResult> {
    let cancel: (() => void) | undefined;
    const timeout = new Promise<AdminTestResult>((resolve) => {
      cancel = this.#runtime.timers.setTimeout(
        () => resolve({ ok: false, providerError: PROVIDER_TIMEOUT_ERROR }),
        AUTHENTICATION_TIMEOUT_MS,
      );
    });
    const attempt = (async (): Promise<AdminTestResult> => {
      try {
        const result = await adapter.authenticate();
        return result.outcome === "ok"
          ? { ok: true }
          : { ok: false, providerError: result.problem };
      } catch {
        return { ok: false, providerError: "The authentication attempt failed unexpectedly." };
      }
    })();
    try {
      return await Promise.race([attempt, timeout]);
    } finally {
      cancel?.();
    }
  }

  #problem(connectionId: ConnectionId, problem: string): void {
    try {
      this.#onProblem?.({ kind: "immediate-refresh-failed", connectionId, problem });
    } catch {
      // A listener that throws does not stop the service.
    }
  }
}

/** A saved Cloud_Connection with its registration, before its report. */
interface SavedRuntime {
  readonly saved: SavedConnection;
  readonly runtime: ConnectionRuntime;
}

function fieldsOf(actor: AdminActor): AdminActor {
  return { user: actor.user, role: actor.role, clientIp: actor.clientIp };
}

function auditUnavailable(): AdminError {
  return { kind: "audit-unavailable", message: AUDIT_UNAVAILABLE_MESSAGE };
}

/** The fixed message of an apply whose upload token is expired, unknown, or another Session's. */
export const UPLOAD_NOT_FOUND_MESSAGE =
  "The uploaded file is no longer waiting to be applied. Upload the file again.";

function uploadNotFound(): AdminError {
  return { kind: "upload-not-found", message: UPLOAD_NOT_FOUND_MESSAGE };
}

function noDataHallText(connectionId: ConnectionId, regionName: string): string {
  return `No Data_Hall has the Cloud_Connection identifier ${JSON.stringify(connectionId)} and the Region name ${JSON.stringify(regionName)}.`;
}

function dataHallNotFound(connectionId: ConnectionId, regionName: string): AdminError {
  return {
    kind: "data-hall-not-found",
    message: noDataHallText(connectionId, regionName),
    connectionId,
    regionName,
  };
}

function notFound(id: ConnectionId): AdminError {
  return {
    kind: "not-found",
    message: `No Cloud_Connection has the identifier ${JSON.stringify(id)}.`,
  };
}

function nameOf(error: unknown): string {
  return error instanceof Error ? error.name : "a non-error value";
}
