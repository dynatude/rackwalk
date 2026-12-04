// The durable storage of the Rackwalk_Backend (design.md, "Durable storage (SQLite)", design
// choice 3). This spec stores the most recent Layout of each Data_Hall (Req 3.18), which the
// Rackwalk_Backend loads after a restart and hands to `createWorldState` as the Previous_Layout
// (Req 3.19). A Data_Hall without a stored Layout is absent from what `loadLayouts` returns, so the
// Layout_Mapper maps it as if the Previous_Layout were empty (Req 3.20).
//
// The interface hides the driver: `SqliteStorage` implements it over `better-sqlite3`, and a later
// implementation over `node:sqlite` can replace it without changes to the callers. Later specs add
// their tables through this interface. No credential is stored in plain text: administration
// stores only AES-256-GCM ciphertexts of saved credentials (administration design choice 1).
//
// access-and-audit adds the Rackwalk_Settings of each User (access-and-audit design choice 15;
// Req 1.15, 1.16): `loadSettings` returns what `saveSettings` stored last for the User, and a
// stored value that this build cannot use reads as not found, with a problem for the caller to
// record, so the User starts from the defaults and the next save replaces it.
//
// vm-operations adds the active Operations (vm-operations design, Data Models, "Storage"; design
// choice 8; Req 5.24): one row per Submitted or In_Progress Operation with its OperationRecord as
// JSON, so that the Operation_Service continues tracking after a restart (Req 5.25). The record
// holds no credential: tracking after a restart needs only reads, which use the Cloud_Connection's
// credentials.
//
// keyless-connections adds the values of the deployment (keyless-connections design choice 10;
// criterion 2.17): one row per name, written once and never replaced, such as the ExternalId that
// the ExternalIdStore keeps under `aws-external-id`.
import type {
  ConnectionId,
  DataHall,
  DataHallId,
  ExpectTrue,
  FieldScalar,
  IsJson,
  Layout,
  OperationId,
  RackwalkSettings,
  SessionOperation,
} from "@rackwalk/contract";
import type { SessionKey, UserId } from "../auth/session-store.js";

/**
 * Why a stored row was not used as a Previous_Layout.
 * - `schema-version-mismatch`: the row was written with another schema version than this build reads.
 * - `unparsable-json`: the row's serialized Layout is not JSON.
 * - `invalid-layout`: the JSON is not a Data_Hall Layout, or names another Data_Hall or
 *   Cloud_Connection than the row does.
 */
export type StoredLayoutProblemReason =
  | "schema-version-mismatch"
  | "unparsable-json"
  | "invalid-layout";

/**
 * A stored row that `loadLayouts` did not use. The Data_Hall is mapped as if no Layout were stored
 * (Req 3.20), and the next save of its Layout replaces the row. The caller records the problem for
 * Administrators. The problem text names the Data_Hall and the reason, never stored content.
 */
export interface StoredLayoutProblem {
  kind: "stored-layout-unreadable";
  connectionId: ConnectionId;
  dataHall: DataHallId;
  reason: StoredLayoutProblemReason;
  problem: string;
}

/** What `loadLayouts` returns: every usable stored Layout and every row that was not usable. */
export interface StoredLayouts {
  /** The stored Layout of each Data_Hall, ordered by Data_Hall identifier. */
  readonly dataHalls: readonly DataHall[];
  /**
   * The Data_Halls of `dataHalls` whose stored Layout carries the Middle_Out_Order marker: the
   * Layout_Mapper placed it in the Middle_Out_Order (hall-polish design choice 24). A stored Layout
   * without the marker, such as a row written before the marker existed, was placed before the
   * Middle_Out_Order, and its next mapping re-places it once (hall-polish Req 24.5, 24.6).
   */
  readonly middleOut: ReadonlySet<DataHallId>;
  readonly problems: readonly StoredLayoutProblem[];
}

/**
 * Why the stored Rackwalk_Settings of a User were not used.
 * - `schema-version-mismatch`: the row was written with another schema version than this build reads.
 * - `unparsable-json`: the row's serialized settings are not JSON.
 * - `invalid-settings`: the JSON fails `rackwalkSettingsSchema`.
 */
export type StoredSettingsProblemReason =
  | "schema-version-mismatch"
  | "unparsable-json"
  | "invalid-settings";

/**
 * A stored settings row that `loadSettings` did not use. The User gets no stored settings, and the
 * next save of the User's settings replaces the row. The problem text gives the reason only, never
 * stored content or the User's identity; `userId` lets the caller say whose row it was.
 */
export interface StoredSettingsProblem {
  kind: "stored-settings-unreadable";
  userId: UserId;
  reason: StoredSettingsProblemReason;
  problem: string;
}

/** What `loadSettings` returns: the User's stored settings, or none with the problem, if any. */
export type StoredSettings =
  | { found: true; settings: RackwalkSettings }
  | { found: false; problem?: StoredSettingsProblem };

// ---------------------------------------------------------------------------------------------
// administration (administration design, "SQLite tables"; design choices 1 and 3; Req 1.6, 1.7,
// 1.9, 1.17, 3.14, 5.14). Saved Cloud_Connections, their encrypted credentials, the identifiers
// that were ever used, and the applied Layout_Definitions and Topology_Definitions of each
// Data_Hall. Every stored document is JSON with a schema version; no row holds a credential value
// in plain text. The storage checks the schema version and that the JSON parses, and the caller's
// `decode` checks the shape, so the storage needs no knowledge of the stored types. A row that
// fails any of the three reads as not found with a problem, so a restart never throws on a row.
// ---------------------------------------------------------------------------------------------

/**
 * Why a stored administration row was not used.
 * - `schema-version-mismatch`: the row was written with another schema version than this build reads.
 * - `unparsable-json`: the row's serialized document is not JSON.
 * - `invalid-content`: the caller's `decode` did not accept the JSON.
 */
export type StoredRowProblemReason =
  | "schema-version-mismatch"
  | "unparsable-json"
  | "invalid-content";

/**
 * Checks the shape of a stored document's parsed JSON: the document, or `undefined` where this
 * build cannot use it. Must not throw.
 */
export type DecodeStored<T> = (json: unknown) => T | undefined;

/**
 * A `saved_connection` row that `loadSavedConnections` did not use. The Cloud_Connection is not
 * loaded until an Administrator saves it again. The problem text names the identifier and the
 * reason, never stored content.
 */
export interface StoredConnectionProblem {
  kind: "stored-connection-unreadable";
  connectionId: ConnectionId;
  reason: StoredRowProblemReason;
  problem: string;
}

/** One saved Cloud_Connection as stored: its `ConnectionView` document and the time of its save. */
export interface SavedConnectionRecord<T> {
  readonly id: ConnectionId;
  readonly connection: T;
  /** Epoch ms of the most recent save. */
  readonly updatedAt: number;
}

/** What `loadSavedConnections` returns: every usable row, ordered by identifier, and the problems. */
export interface StoredConnections<T> {
  readonly connections: readonly SavedConnectionRecord<T>[];
  readonly problems: readonly StoredConnectionProblem[];
}

/** Whether a saved secret is a credential or a Cloud_Sign_In secret of its Cloud_Connection. */
export type CredentialScope = "credential" | "cloud-sign-in";

/** One AES-256-GCM ciphertext with its 12-byte IV and 16-byte tag (design choice 1). */
export interface StoredCiphertext {
  readonly iv: Uint8Array;
  readonly tag: Uint8Array;
  readonly ciphertext: Uint8Array;
}

/** One `saved_credential` row: the ciphertext of one setting of one Cloud_Connection. */
export interface SavedCredential extends StoredCiphertext {
  readonly connectionId: ConnectionId;
  readonly scope: CredentialScope;
  /** The credential or Cloud_Sign_In setting name, such as `secretAccessKey`. */
  readonly setting: string;
}

/** Which applied definition table a call addresses. */
export type AppliedDefinitionKind = "layout" | "topology";

/**
 * An `applied_layout_definition` or `applied_topology_definition` row that
 * `loadAppliedDefinitions` did not use. The Data_Hall has no applied definition of that kind until
 * an Administrator applies one again. The problem text names the Data_Hall and the reason only.
 */
export interface StoredDefinitionProblem {
  kind: "stored-layout-definition-unreadable" | "stored-topology-definition-unreadable";
  connectionId: ConnectionId;
  dataHall: DataHallId;
  reason: StoredRowProblemReason;
  problem: string;
}

/** One applied definition of one Data_Hall. */
export interface AppliedDefinitionRecord<T> {
  readonly dataHall: DataHallId;
  readonly connectionId: ConnectionId;
  readonly definition: T;
}

/** What `loadAppliedDefinitions` returns: every usable row, ordered by Data_Hall, and the problems. */
export interface StoredDefinitions<T> {
  readonly definitions: readonly AppliedDefinitionRecord<T>[];
  readonly problems: readonly StoredDefinitionProblem[];
}

// ---------------------------------------------------------------------------------------------
// vm-operations (vm-operations design, Data Models, "Backend records" and "Storage").
// ---------------------------------------------------------------------------------------------

/**
 * The Operation_Service's record of one Operation; the SessionOperation is its projection. A JSON
 * type without any credential, so it is stored as it is (Req 5.24).
 */
export interface OperationRecord extends SessionOperation {
  sessionKey: SessionKey;
  userId: UserId;
  /** The submitting User's displayed name. */
  submittedBy: string;
  /** The expected resulting state: `validity.expectedResult`. */
  expected: FieldScalar;
  /** `isSelfLoop(decl)` of the Operation (Req 5.18). */
  selfLoop: boolean;
  /** Epoch ms at which the Operation entered In_Progress: the start of the Operation_Timeout. */
  inProgressSince?: number;
}

// The record is JSON data, so it holds no `SecretValue`, `SecretText`, or `CloudCredentials`,
// which all have methods.
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type OperationRecordIsJson = ExpectTrue<IsJson<OperationRecord>>;

export interface Storage {
  /** Loads the stored Layout of every Data_Hall. Never throws for the content of a row. */
  loadLayouts(): StoredLayouts;
  /**
   * Stores the Layout of one Data_Hall, replacing the Layout stored for it before (Req 3.18), with
   * the Middle_Out_Order marker where `middleOut` is true, the default: every Layout that this
   * build's Layout_Mapper gives is placed in the Middle_Out_Order (hall-polish design choice 24).
   * `false` stores a Layout placed before the Middle_Out_Order as it was, such as one restored.
   */
  saveLayout(dataHall: DataHall, middleOut?: boolean): void;
  /**
   * Loads the Rackwalk_Settings stored for one User (Req 1.15). Never throws for the content of a
   * row: an unusable row reads as not found with a problem.
   */
  loadSettings(userId: UserId): StoredSettings;
  /**
   * Stores the Rackwalk_Settings of one User at the time `now` (epoch ms), replacing what was
   * stored for the User before (Req 1.16).
   */
  saveSettings(userId: UserId, settings: RackwalkSettings, now: number): void;

  /** Removes the stored Layout of one Data_Hall, if any; its next mapping starts from empty. */
  deleteLayout(dataHallId: DataHallId): void;

  /**
   * Loads every saved Cloud_Connection whose row this build can use, through `decode`. Never throws
   * for the content of a row: an unusable row is left out with a problem.
   */
  loadSavedConnections<T>(decode: DecodeStored<T>): StoredConnections<T>;
  /**
   * Stores the `ConnectionView` document of one saved Cloud_Connection at `now` (epoch ms),
   * replacing what was stored for the identifier before. The document holds no credential value.
   */
  saveConnection(id: ConnectionId, connection: object, now: number): void;
  /** Removes one saved Cloud_Connection and every ciphertext of it. Its identifier stays used. */
  deleteConnection(id: ConnectionId): void;

  /** Stores one ciphertext, replacing the one stored for its Cloud_Connection, scope, and setting. */
  saveCredential(credential: SavedCredential): void;
  /** Loads one ciphertext, or `undefined` where none is stored. */
  loadCredential(
    connectionId: ConnectionId,
    scope: CredentialScope,
    setting: string,
  ): StoredCiphertext | undefined;
  /** Loads every ciphertext of one Cloud_Connection, ordered by scope and setting. */
  loadCredentials(connectionId: ConnectionId): readonly SavedCredential[];
  /** Removes one ciphertext, if stored. */
  deleteCredential(connectionId: ConnectionId, scope: CredentialScope, setting: string): void;

  /** Records identifiers as used; an identifier recorded before stays recorded (design choice 3). */
  recordUsedConnectionIds(ids: readonly ConnectionId[]): void;
  /** Whether an identifier was ever recorded as used, including by a deleted Cloud_Connection. */
  isConnectionIdUsed(id: ConnectionId): boolean;

  /**
   * Loads every applied definition of `kind` whose row this build can use, through `decode`. Never
   * throws for the content of a row: an unusable row is left out with a problem.
   */
  loadAppliedDefinitions<T>(
    kind: AppliedDefinitionKind,
    decode: DecodeStored<T>,
  ): StoredDefinitions<T>;
  /** Stores the applied definition of `kind` of one Data_Hall, replacing the one before. */
  saveAppliedDefinition(
    kind: AppliedDefinitionKind,
    dataHallId: DataHallId,
    connectionId: ConnectionId,
    definition: object,
  ): void;
  /** Removes the applied definition of `kind` of one Data_Hall, if any. */
  deleteAppliedDefinition(kind: AppliedDefinitionKind, dataHallId: DataHallId): void;

  /**
   * Stores the record of one active Operation, replacing the one stored for its identifier before
   * (Req 5.24). The caller keeps a row exactly while the Operation is Submitted or In_Progress.
   */
  saveActiveOperation(record: OperationRecord): void;
  /** Removes the record of one Operation, if stored. */
  deleteActiveOperation(id: OperationId): void;
  /**
   * Loads every stored active Operation, ordered by identifier (Req 5.25). Never throws for the
   * content of a row: a row whose JSON does not parse or names another Operation is left out.
   */
  loadActiveOperations(): OperationRecord[];

  /**
   * Loads one value of the deployment, such as the ExternalId under `aws-external-id`
   * (keyless-connections design choice 10), or `undefined` where none is stored. The value is not
   * a credential, but the caller does not log it.
   */
  loadDeploymentValue(name: string): string | undefined;
  /**
   * Stores `value` under `name` at `now` (epoch ms) where nothing is stored under `name` yet, and
   * returns the stored value: `value` on the first call, the first call's value on every later
   * call. Insert and read run in one transaction, so concurrent first calls give one value.
   */
  ensureDeploymentValue(name: string, value: string, now: number): string;

  /** Closes the storage. Further loads and saves throw; a second close does nothing. */
  close(): void;
}

/**
 * The stored Layout of the Data_Halls of one Cloud_Connection, as `createWorldState` takes it. A
 * Cloud_Connection with nothing stored gets a Layout without Data_Halls, the empty
 * Previous_Layout (Req 3.20).
 */
export function storedLayoutOf(stored: StoredLayouts, connectionId: ConnectionId): Layout {
  return { dataHalls: stored.dataHalls.filter((hall) => hall.connectionId === connectionId) };
}

/**
 * The Data_Halls of one Cloud_Connection whose stored Layout carries the Middle_Out_Order marker,
 * as `createWorldState` takes them (hall-polish design choice 24).
 */
export function storedMiddleOutOf(
  stored: StoredLayouts,
  connectionId: ConnectionId,
): ReadonlySet<DataHallId> {
  return new Set(
    stored.dataHalls
      .filter((hall) => hall.connectionId === connectionId && stored.middleOut.has(hall.id))
      .map((hall) => hall.id),
  );
}
