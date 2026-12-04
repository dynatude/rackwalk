// SavedConnectionStore and the identifier allocator (administration design.md, design choices 1,
// 2, and 3, "SavedConnectionStore, DefinitionStore, and the cipher", and "SQLite tables";
// Req 1.1, 1.2, 1.3, 1.9, 1.17, 1.19).
//
// A Cloud_Connection saved through Cloud_Connection management is kept in SQLite as one
// `saved_connection` row and one `saved_credential` ciphertext per credential and Cloud_Sign_In
// secret. The store gives it back as an ordinary `CloudConnection` whose `credentials` and
// `cloudSignIn.credentials` hold `saved` Secret_References, so the Inventory_Service reaches the
// values through the SavedSecretResolver without a special case, and as the `ConnectionView` that
// the admin routes show.
//
// Rules:
// - The `saved_connection` row holds the `ConnectionView` without the parts that other places
//   hold: the identifier is the row's key, the credential and Cloud_Sign_In secret names are
//   derived from the `saved_credential` rows, and `definedInConfiguration` is always false for a
//   saved Cloud_Connection. So the row holds no credential value, and the presence of each
//   credential cannot disagree with its ciphertext.
// - `save` replaces the document, and replaces only the ciphertexts of the secrets that it is
//   given; every other stored ciphertext stays (Req 1.3). A secret whose value is `undefined` is
//   not given. Every value is encrypted before anything is written, so a failed encryption writes
//   nothing.
// - The allocator draws a version-4 UUID, draws again while `used_connection_id` holds it, and
//   records it before returning it, so no identifier is given twice, even after a delete
//   (design choice 3). `save` records its identifier as used too. `recordUsed` records the
//   Backend_Configuration identifiers; recording one twice adds nothing.
// - A stored document that this build cannot use reads as not found with the storage's
//   `stored-connection-unreadable` problem, so a restart never throws on a stored row.
// - No value, key, or ciphertext appears in a result, an error, or a log. This module logs
//   nothing.
import { randomUUID } from "node:crypto";
import {
  activityIntervalSecondsOf,
  type CloudAdapterType,
  type CloudConnection,
  CONNECTION_KINDS,
  type ConnectionId,
  type ConnectionKind,
  type ConnectionView,
  type FeatureId,
  type SecretReference,
  type SimSettings,
} from "@rackwalk/contract";
import { z } from "zod";
import type { Clock } from "../adapters/runtime.js";
import type {
  CredentialScope,
  SavedCredential,
  Storage,
  StoredConnectionProblem,
} from "../storage/storage.js";
import { type CipherFailureReason, encrypt } from "./credential-cipher.js";
import { savedCredentialReference } from "./saved-secret-resolver.js";

/** The scalar options of a Cloud_Sign_In flow. */
export type SignInOptions = Record<string, string | number | boolean>;

/**
 * The settings of one saved Cloud_Connection apart from its identifier and its secrets: what the
 * `saved_connection` row holds.
 */
export interface SavedConnectionSettings {
  readonly name: string;
  readonly adapterType: CloudAdapterType;
  readonly endpoint?: string;
  /** Present exactly when `adapterType` is `simulated`. */
  readonly simSettings?: SimSettings;
  /**
   * The Activity_Interval of an AWS or Azure Cloud_Connection in milliseconds (hall-polish
   * Req 26.1); absent means the default of 0. A simulated one keeps it in `simSettings`.
   */
  readonly activityInterval?: number;
  readonly capabilityRemovals: readonly FeatureId[];
  readonly excludedResourceTypes: readonly string[];
  /** The scalar Cloud_Sign_In options, present where the Cloud_Connection has any Cloud_Sign_In settings. */
  readonly cloudSignInOptions?: Readonly<SignInOptions>;
  /**
   * The Connection_Kind of an AWS or Azure Cloud_Connection (keyless-connections design choice 3);
   * absent means `stored-key`. Ignored for a simulated Cloud_Connection, which has none.
   */
  readonly connectionKind?: ConnectionKind;
}

/**
 * The plaintext secrets that one save encrypts, by setting name. A setting that is absent, or
 * whose value is `undefined`, keeps its stored ciphertext (Req 1.3).
 */
export interface SavedSecretValues {
  readonly credentials?: Readonly<Record<string, string | undefined>>;
  readonly cloudSignIn?: Readonly<Record<string, string | undefined>>;
}

/** One saved Cloud_Connection as the Inventory_Service loads it and the admin routes show it. */
export interface SavedConnection {
  /** The loaded form, with `saved` references in place of every secret. */
  readonly connection: CloudConnection;
  /** The view without any credential value (Req 1.10). */
  readonly view: ConnectionView;
  /** Epoch ms of the most recent save. */
  readonly updatedAt: number;
}

/** What `load` returns: every usable saved Cloud_Connection, ordered by identifier, and the problems. */
export interface SavedConnections {
  readonly connections: readonly SavedConnection[];
  readonly problems: readonly StoredConnectionProblem[];
}

/**
 * Why a save wrote nothing:
 * - `no-key`: a secret was given but no credential key.
 * - `key-length`: the credential key is not 32 bytes.
 * - `empty-setting-name`: a secret was given under an empty setting name, which no `saved`
 *   reference can name.
 * - `sim-settings`: the Simulated_Adapter settings are absent for a simulated Cloud_Connection, or
 *   present for another adapter type, so the row could not be read back.
 */
export type SaveFailureReason =
  | "no-key"
  | "empty-setting-name"
  | "sim-settings"
  | Extract<CipherFailureReason, "key-length">;

export type SaveResult =
  | { readonly ok: true; readonly saved: SavedConnection }
  | { readonly ok: false; readonly reason: SaveFailureReason; readonly message: string };

export interface SavedConnectionStoreOptions {
  readonly storage: Pick<
    Storage,
    | "loadSavedConnections"
    | "saveConnection"
    | "deleteConnection"
    | "saveCredential"
    | "loadCredentials"
    | "recordUsedConnectionIds"
    | "isConnectionIdUsed"
  >;
  readonly clock: Clock;
  /** Draws a version-4 UUID; `crypto.randomUUID` unless a test gives another. */
  readonly randomUuid?: () => string;
}

/** How many draws the allocator makes before it gives up; a fresh UUID is found at the first. */
const MAX_DRAWS = 1_000;

/** The document of one `saved_connection` row. */
interface StoredConnectionDocument {
  name: string;
  adapterType: CloudAdapterType;
  endpoint?: string;
  simSettings?: SimSettings;
  /** Milliseconds; AWS and Azure only (hall-polish Req 26.1). */
  activityInterval?: number;
  capabilityRemovals: FeatureId[];
  excludedResourceTypes: string[];
  cloudSignIn?: { options: SignInOptions };
  /**
   * AWS and Azure only (keyless-connections design choice 3). A row written before the fix has
   * none and reads as `stored-key`; the next save writes it.
   */
  connectionKind?: ConnectionKind;
}

const scalarSchema = z.union([z.string(), z.number(), z.boolean()]);
const countSchema = z.number();

const simSettingsSchema = z.object({
  seed: countSchema.optional(),
  hideHosts: z.boolean().optional(),
  regionCount: countSchema,
  availabilityZonesPerRegion: countSchema,
  hostsPerAvailabilityZone: countSchema,
  vmsPerAvailabilityZone: countSchema,
  migrationRate: countSchema.optional(),
  faultRate: countSchema.optional(),
  faultDuration: countSchema.optional(),
  readFailurePercentage: countSchema.optional(),
  rateLimitRate: countSchema.optional(),
  authenticationFailurePeriod: z.object({ start: countSchema, length: countSchema }).optional(),
  operationDelay: countSchema.optional(),
  operationFailurePercentage: countSchema.optional(),
  operationPermittedGroups: z.array(z.string()).optional(),
  extensionCounts: z.record(z.string(), z.record(z.string(), countSchema)),
  /** Milliseconds; a row from before hall-polish has none, which means the default of 60 s. */
  activityInterval: countSchema.optional(),
});

const documentSchema = z
  .object({
    name: z.string(),
    adapterType: z.enum(["simulated", "aws", "azure"]),
    endpoint: z.string().optional(),
    simSettings: simSettingsSchema.optional(),
    activityInterval: countSchema.optional(),
    capabilityRemovals: z.array(z.string()),
    excludedResourceTypes: z.array(z.string()),
    cloudSignIn: z.object({ options: z.record(z.string(), scalarSchema) }).optional(),
    connectionKind: z.enum(CONNECTION_KINDS).optional(),
  })
  .refine((doc) => (doc.adapterType === "simulated") === (doc.simSettings !== undefined));

/**
 * Reads a stored document, or `undefined` where this build cannot use it. Never throws. An AWS or
 * Azure document without a Connection_Kind reads as `stored-key`, and a simulated document reads
 * with none (keyless-connections design choice 3; criteria 3.5, 3.12). No SQL migration and no
 * `schema_version` change are needed, because the field is optional.
 */
function decodeDocument(json: unknown): StoredConnectionDocument | undefined {
  const parsed = documentSchema.safeParse(json);
  if (!parsed.success) return undefined;
  // JSON holds no `undefined`, so the parsed optional fields are absent rather than undefined.
  const { connectionKind, ...rest } = parsed.data as StoredConnectionDocument;
  return withConnectionKind(rest, connectionKind);
}

/** The document with the Connection_Kind that its adapter type allows: none for simulated. */
function withConnectionKind(
  doc: Omit<StoredConnectionDocument, "connectionKind">,
  connectionKind: ConnectionKind | undefined,
): StoredConnectionDocument {
  return doc.adapterType === "simulated"
    ? doc
    : { ...doc, connectionKind: connectionKind ?? "stored-key" };
}

/** Persists saved Cloud_Connections with encrypted secrets, and allocates their identifiers. */
export class SavedConnectionStore {
  readonly #storage: SavedConnectionStoreOptions["storage"];
  readonly #clock: Clock;
  readonly #randomUuid: () => string;

  constructor(options: SavedConnectionStoreOptions) {
    this.#storage = options.storage;
    this.#clock = options.clock;
    this.#randomUuid = options.randomUuid ?? randomUUID;
  }

  /**
   * Gives a fresh identifier for a new Cloud_Connection: a version-4 UUID that no Cloud_Connection
   * ever held, recorded as used before it is returned (design choice 3; Req 1.17).
   */
  allocateId(): ConnectionId {
    for (let draw = 0; draw < MAX_DRAWS; draw += 1) {
      const candidate = this.#randomUuid() as ConnectionId;
      if (!this.#storage.isConnectionIdUsed(candidate)) {
        this.#storage.recordUsedConnectionIds([candidate]);
        return candidate;
      }
    }
    throw new Error(`No unused Cloud_Connection identifier was drawn in ${MAX_DRAWS} draws.`);
  }

  /** Records the Backend_Configuration identifiers as used; recording one again adds nothing. */
  recordUsed(ids: readonly ConnectionId[]): void {
    this.#storage.recordUsedConnectionIds(ids);
  }

  /** Whether a Cloud_Connection ever held the identifier, a deleted one included. */
  isUsed(id: ConnectionId): boolean {
    return this.#storage.isConnectionIdUsed(id);
  }

  /**
   * Saves one Cloud_Connection: replaces its document, encrypts each given secret under `key` and
   * replaces that secret's ciphertext, and keeps every other stored ciphertext (Req 1.3, 1.9).
   * `key` is needed only where a secret is given.
   */
  save(
    id: ConnectionId,
    settings: SavedConnectionSettings,
    secrets: SavedSecretValues,
    key?: Uint8Array,
  ): SaveResult {
    if ((settings.adapterType === "simulated") !== (settings.simSettings !== undefined)) {
      return failure(
        "sim-settings",
        "A Cloud_Connection has Simulated_Adapter settings exactly when its adapter type is simulated.",
      );
    }
    const given = givenSecrets(secrets);
    if (given.some((secret) => secret.setting === "")) {
      return failure("empty-setting-name", "A credential setting name must not be empty.");
    }
    const encrypted: SavedCredential[] = [];
    if (given.length > 0) {
      if (key === undefined) {
        return failure("no-key", "No credential key (storage.credentialKey) is available.");
      }
      for (const secret of given) {
        const result = encrypt(secret.value, key);
        if (!result.ok) {
          return failure(
            "key-length",
            "The credential key (storage.credentialKey) is not 32 bytes.",
          );
        }
        encrypted.push({
          connectionId: id,
          scope: secret.scope,
          setting: secret.setting,
          ...result.encrypted,
        });
      }
    }
    const doc = documentOf(settings);
    const now = this.#clock.now();
    this.#storage.recordUsedConnectionIds([id]);
    this.#storage.saveConnection(id, doc, now);
    for (const credential of encrypted) {
      this.#storage.saveCredential(credential);
    }
    return { ok: true, saved: this.#build(id, doc, now) };
  }

  /** Loads every saved Cloud_Connection whose row this build can use (Req 1.7). */
  load(): SavedConnections {
    const stored = this.#storage.loadSavedConnections(decodeDocument);
    return {
      connections: stored.connections.map((record) =>
        this.#build(record.id, record.connection, record.updatedAt),
      ),
      problems: stored.problems,
    };
  }

  /** Loads one saved Cloud_Connection, or `undefined` where none usable is saved under `id`. */
  get(id: ConnectionId): SavedConnection | undefined {
    return this.load().connections.find((saved) => saved.connection.id === id);
  }

  /** Removes one saved Cloud_Connection and every ciphertext of it; its identifier stays used. */
  delete(id: ConnectionId): void {
    this.#storage.deleteConnection(id);
  }

  #build(id: ConnectionId, doc: StoredConnectionDocument, updatedAt: number): SavedConnection {
    const credentials: Record<string, SecretReference> = {};
    const signInCredentials: Record<string, SecretReference> = {};
    const credentialNames: string[] = [];
    const secretNames: string[] = [];
    for (const row of this.#storage.loadCredentials(id)) {
      const reference = savedCredentialReference({
        connectionId: id,
        scope: row.scope,
        setting: row.setting,
      });
      if (row.scope === "credential") {
        credentials[row.setting] = reference;
        credentialNames.push(row.setting);
      } else {
        signInCredentials[row.setting] = reference;
        secretNames.push(row.setting);
      }
    }
    const hasSignIn = doc.cloudSignIn !== undefined || secretNames.length > 0;
    const options = doc.cloudSignIn?.options ?? {};

    const connection: CloudConnection = {
      id,
      name: doc.name,
      adapterType: doc.adapterType,
      credentials,
      capabilityRemovals: [...doc.capabilityRemovals],
      excludedResourceTypes: [...doc.excludedResourceTypes],
      ...(doc.endpoint !== undefined ? { endpoint: doc.endpoint } : {}),
      ...(doc.simSettings !== undefined ? { simSettings: structuredClone(doc.simSettings) } : {}),
      ...(doc.simSettings === undefined && doc.activityInterval !== undefined
        ? { activityInterval: doc.activityInterval }
        : {}),
      ...(hasSignIn
        ? { cloudSignIn: { options: { ...options }, credentials: signInCredentials } }
        : {}),
      ...(doc.connectionKind !== undefined ? { connectionKind: doc.connectionKind } : {}),
    };
    const view: ConnectionView = {
      id,
      name: doc.name,
      adapterType: doc.adapterType,
      capabilityRemovals: [...doc.capabilityRemovals],
      excludedResourceTypes: [...doc.excludedResourceTypes],
      credentialNames,
      definedInConfiguration: false,
      ...(doc.endpoint !== undefined ? { endpoint: doc.endpoint } : {}),
      ...(doc.simSettings !== undefined
        ? { simSettings: structuredClone(doc.simSettings) }
        : { activityIntervalSeconds: activityIntervalSecondsOf(connection) }),
      ...(hasSignIn ? { cloudSignIn: { options: { ...options }, secretNames } } : {}),
      ...(doc.connectionKind !== undefined ? { connectionKind: doc.connectionKind } : {}),
    };
    return { connection, view, updatedAt };
  }
}

/** The secrets of a save that hold a value, in scope then setting order. */
function givenSecrets(
  secrets: SavedSecretValues,
): { scope: CredentialScope; setting: string; value: string }[] {
  const given: { scope: CredentialScope; setting: string; value: string }[] = [];
  const add = (scope: CredentialScope, values: SavedSecretValues["credentials"]): void => {
    for (const [setting, value] of Object.entries(values ?? {})) {
      if (value !== undefined) given.push({ scope, setting, value });
    }
  };
  add("credential", secrets.credentials);
  add("cloud-sign-in", secrets.cloudSignIn);
  return given;
}

/** The `saved_connection` document of a save: the settings, with no secret. */
function documentOf(settings: SavedConnectionSettings): StoredConnectionDocument {
  // The next save writes the Connection_Kind of an AWS or Azure Cloud_Connection (design choice 3).
  return withConnectionKind(baseDocumentOf(settings), settings.connectionKind);
}

/** The document of a save without its Connection_Kind. */
function baseDocumentOf(
  settings: SavedConnectionSettings,
): Omit<StoredConnectionDocument, "connectionKind"> {
  return {
    name: settings.name,
    adapterType: settings.adapterType,
    capabilityRemovals: [...settings.capabilityRemovals],
    excludedResourceTypes: [...settings.excludedResourceTypes],
    ...(settings.endpoint !== undefined ? { endpoint: settings.endpoint } : {}),
    ...(settings.simSettings !== undefined
      ? { simSettings: structuredClone(settings.simSettings) }
      : {}),
    ...(settings.simSettings === undefined && settings.activityInterval !== undefined
      ? { activityInterval: settings.activityInterval }
      : {}),
    ...(settings.cloudSignInOptions !== undefined
      ? { cloudSignIn: { options: { ...settings.cloudSignInOptions } } }
      : {}),
  };
}

function failure(reason: SaveFailureReason, message: string): SaveResult {
  return { ok: false, reason, message };
}
