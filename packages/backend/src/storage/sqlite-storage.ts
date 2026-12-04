// The `Storage` over SQLite through `better-sqlite3` (design.md, "Durable storage (SQLite)").
// One row per Data_Hall in the `stored_layout` table, which the storage creates when it opens. Every
// row carries the schema version of its serialized Layout.
//
// Loading never fails on the content of a row. A row whose schema version differs from
// STORED_LAYOUT_SCHEMA_VERSION, whose JSON does not parse, or whose JSON is not a Layout of the
// Data_Hall that the row names is not used: `loadLayouts` leaves the Data_Hall out, so it is mapped
// as if no Layout were stored (Req 3.20), and reports a StoredLayoutProblem for the caller to record
// for Administrators. The next `saveLayout` of that Data_Hall replaces the row. Errors of the
// database itself, such as a file that is not a SQLite database, are thrown at open and stop startup.
//
// hall-polish adds the `middle_out` column of `stored_layout` (hall-polish design choice 24; Req
// 24.5, 24.6): 1 where the row's Layout carries the Middle_Out_Order marker. The storage adds the
// column through `ALTER TABLE` when it opens a table without it, with the default 0, and keeps
// STORED_LAYOUT_SCHEMA_VERSION, so a row written before the column existed stays usable and reads
// as placed before the Middle_Out_Order.
//
// access-and-audit adds the `user_settings` table (access-and-audit design choice 15; Data Models,
// "Backend: SQLite"): one row per User with the User's Rackwalk_Settings as JSON. Both tables are
// created with `CREATE TABLE IF NOT EXISTS`, so a database written before this table existed opens
// unchanged and gains the empty table. A settings row is read as `readStoredLayoutRow` reads a
// layout row: one whose schema version differs from STORED_SETTINGS_SCHEMA_VERSION, whose JSON does
// not parse, or whose JSON fails `rackwalkSettingsSchema` reads as not found with a problem, and the
// next `saveSettings` of that User replaces it. Every statement takes its values as parameters.
//
// administration adds `saved_connection`, `saved_credential`, `used_connection_id`,
// `applied_layout_definition`, and `applied_topology_definition` (administration design, "SQLite
// tables"), also with `CREATE TABLE IF NOT EXISTS`. A saved Cloud_Connection or applied definition
// row is read as a layout row is: a schema version this build does not read, JSON that does not
// parse, or JSON that the caller's `decode` rejects reads as not found with a
// `stored-...-unreadable` problem. `saved_credential` holds ciphertexts only (design choice 1).
//
// vm-operations adds `active_operations` (vm-operations design, Data Models, "Storage"), also with
// `CREATE TABLE IF NOT EXISTS`: one row per Submitted or In_Progress Operation, holding its
// OperationRecord as JSON, which carries no credential (Req 5.24). A row whose JSON does not parse,
// is not an object, or names another identifier than the row is left out by
// `loadActiveOperations`.
//
// keyless-connections adds `deployment_value` (keyless-connections design choice 10), also with
// `CREATE TABLE IF NOT EXISTS`: one value per name, such as the ExternalId. `ensureDeploymentValue`
// runs `INSERT OR IGNORE` and then `SELECT` in one transaction, so the first value stays.
import {
  type ConnectionId,
  completeSettings,
  type DataHall,
  type DataHallId,
  type EntityKey,
  type KindName,
  type OperationId,
  type RackId,
  type RackwalkSettings,
  type RowId,
  rackwalkSettingsSchema,
} from "@rackwalk/contract";
import Database from "better-sqlite3";
import { z } from "zod";
import type { UserId } from "../auth/session-store.js";
import type {
  AppliedDefinitionKind,
  AppliedDefinitionRecord,
  CredentialScope,
  DecodeStored,
  OperationRecord,
  SavedConnectionRecord,
  SavedCredential,
  Storage,
  StoredCiphertext,
  StoredConnectionProblem,
  StoredConnections,
  StoredDefinitionProblem,
  StoredDefinitions,
  StoredLayoutProblem,
  StoredLayouts,
  StoredRowProblemReason,
  StoredSettings,
  StoredSettingsProblem,
} from "./storage.js";

/**
 * The schema version of the serialized Layout that this build writes and reads. Raise it whenever
 * the stored shape of a Layout changes; rows of another version are then not used.
 */
export const STORED_LAYOUT_SCHEMA_VERSION = 1;

const CREATE_STORED_LAYOUT = `
CREATE TABLE IF NOT EXISTS stored_layout (
  data_hall_id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL,
  layout_json TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  middle_out INTEGER NOT NULL DEFAULT 0
)`;

/**
 * The schema migration of `stored_layout`: the `middle_out` column, 1 where the Layout_Mapper placed
 * the row's Layout in the Middle_Out_Order (hall-polish design choice 24). A table created before
 * the column existed gains it with the default 0, so its rows stay usable under the same
 * STORED_LAYOUT_SCHEMA_VERSION and read as placed before the Middle_Out_Order.
 */
const ADD_STORED_LAYOUT_MIDDLE_OUT =
  "ALTER TABLE stored_layout ADD COLUMN middle_out INTEGER NOT NULL DEFAULT 0";

const SELECT_STORED_LAYOUTS = `
SELECT data_hall_id, connection_id, layout_json, schema_version, middle_out
FROM stored_layout
ORDER BY data_hall_id`;

const UPSERT_STORED_LAYOUT = `
INSERT INTO stored_layout (data_hall_id, connection_id, layout_json, schema_version, middle_out)
VALUES (@dataHallId, @connectionId, @layoutJson, @schemaVersion, @middleOut)
ON CONFLICT (data_hall_id) DO UPDATE SET
  connection_id = excluded.connection_id,
  layout_json = excluded.layout_json,
  schema_version = excluded.schema_version,
  middle_out = excluded.middle_out`;

/**
 * The schema version of the serialized Rackwalk_Settings that this build writes and reads. Raise it
 * whenever the stored shape of the settings changes; rows of another version are then not used.
 */
export const STORED_SETTINGS_SCHEMA_VERSION = 1;

const CREATE_USER_SETTINGS = `
CREATE TABLE IF NOT EXISTS user_settings (
  user_id TEXT PRIMARY KEY,
  settings_json TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
)`;

const SELECT_USER_SETTINGS = `
SELECT settings_json, schema_version
FROM user_settings
WHERE user_id = ?`;

const UPSERT_USER_SETTINGS = `
INSERT INTO user_settings (user_id, settings_json, schema_version, updated_at)
VALUES (@userId, @settingsJson, @schemaVersion, @updatedAt)
ON CONFLICT (user_id) DO UPDATE SET
  settings_json = excluded.settings_json,
  schema_version = excluded.schema_version,
  updated_at = excluded.updated_at`;

const DELETE_STORED_LAYOUT = "DELETE FROM stored_layout WHERE data_hall_id = ?";

// administration's tables (administration design, "SQLite tables").

/**
 * The schema version of the serialized `ConnectionView` of a saved Cloud_Connection that this
 * build writes and reads. Raise it whenever the stored shape changes.
 */
export const STORED_CONNECTION_SCHEMA_VERSION = 1;

/**
 * The schema version of the serialized applied Layout_Definitions and Topology_Definitions that
 * this build writes and reads. Raise it whenever the stored shape of either changes.
 */
export const APPLIED_DEFINITION_SCHEMA_VERSION = 1;

const CREATE_ADMINISTRATION_TABLES = `
CREATE TABLE IF NOT EXISTS saved_connection (
  id TEXT PRIMARY KEY,
  connection_json TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS saved_credential (
  connection_id TEXT NOT NULL,
  setting TEXT NOT NULL,
  scope TEXT NOT NULL,
  iv BLOB NOT NULL,
  tag BLOB NOT NULL,
  ciphertext BLOB NOT NULL,
  PRIMARY KEY (connection_id, scope, setting)
);
CREATE TABLE IF NOT EXISTS used_connection_id (id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS applied_layout_definition (
  data_hall_id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL,
  definition_json TEXT NOT NULL,
  schema_version INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS applied_topology_definition (
  data_hall_id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL,
  definition_json TEXT NOT NULL,
  schema_version INTEGER NOT NULL
)`;

// vm-operations' table (vm-operations design, Data Models, "Storage").
const CREATE_ACTIVE_OPERATIONS = `
CREATE TABLE IF NOT EXISTS active_operations (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL,
  record_json TEXT NOT NULL
)`;

// keyless-connections' table (keyless-connections design choice 10): one value per name, written
// once by `ensureDeploymentValue` and never replaced.
const CREATE_DEPLOYMENT_VALUE = `
CREATE TABLE IF NOT EXISTS deployment_value (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  created_at INTEGER NOT NULL
)`;

/** One `active_operations` row, as `loadActiveOperations` selects it. */
export interface ActiveOperationRow {
  id: string;
  connection_id: string;
  record_json: string;
}

/**
 * Reads one `active_operations` row: its record, or `undefined` where the JSON does not parse, is
 * not an object, or names another identifier than the row. Pure; exported for the tests.
 */
export function readActiveOperationRow(row: ActiveOperationRow): OperationRecord | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.record_json);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const record = parsed as OperationRecord;
  return record.id === row.id ? record : undefined;
}

/** The table of each applied definition kind; fixed names, never from input. */
const DEFINITION_TABLE: Readonly<Record<AppliedDefinitionKind, string>> = {
  layout: "applied_layout_definition",
  topology: "applied_topology_definition",
};

/** One `saved_connection` row, as `loadSavedConnections` selects it. */
export interface StoredConnectionRow {
  id: string;
  connection_json: string;
  schema_version: number;
  updated_at: number;
}

/** One applied definition row, as `loadAppliedDefinitions` selects it. */
export interface StoredDefinitionRow {
  data_hall_id: string;
  connection_id: string;
  definition_json: string;
  schema_version: number;
}

interface SavedCredentialRow {
  connection_id: string;
  setting: string;
  scope: string;
  iv: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
}

/**
 * Checks the schema version of a stored document and parses its JSON through `decode`. Pure. The
 * `describe` texts never quote stored content.
 */
function readStoredDocument<T>(
  schemaVersion: number,
  expectedVersion: number,
  json: string,
  decode: DecodeStored<T>,
): { ok: true; value: T } | { ok: false; reason: StoredRowProblemReason; detail: string } {
  if (schemaVersion !== expectedVersion) {
    return {
      ok: false,
      reason: "schema-version-mismatch",
      detail: `it has schema version ${schemaVersion}, and this Rackwalk_Backend reads schema version ${expectedVersion}`,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return {
      ok: false,
      reason: "unparsable-json",
      detail: "its serialized form is not valid JSON",
    };
  }
  let value: T | undefined;
  try {
    value = decode(parsed);
  } catch {
    value = undefined;
  }
  if (value === undefined) {
    return {
      ok: false,
      reason: "invalid-content",
      detail: "its serialized form is not one that this Rackwalk_Backend can use",
    };
  }
  return { ok: true, value };
}

/** Reads one `saved_connection` row through `decode`. Pure; exported for the tests. */
export function readStoredConnectionRow<T>(
  row: StoredConnectionRow,
  decode: DecodeStored<T>,
):
  | { ok: true; record: SavedConnectionRecord<T> }
  | { ok: false; problem: StoredConnectionProblem } {
  const id = row.id as ConnectionId;
  const read = readStoredDocument(
    row.schema_version,
    STORED_CONNECTION_SCHEMA_VERSION,
    row.connection_json,
    decode,
  );
  if (read.ok)
    return { ok: true, record: { id, connection: read.value, updatedAt: row.updated_at } };
  return {
    ok: false,
    problem: {
      kind: "stored-connection-unreadable",
      connectionId: id,
      reason: read.reason,
      problem: `The saved Cloud_Connection ${id} is not used: ${read.detail}. It is not loaded until an Administrator saves it again.`,
    },
  };
}

/** Reads one applied definition row of `kind` through `decode`. Pure; exported for the tests. */
export function readStoredDefinitionRow<T>(
  kind: AppliedDefinitionKind,
  row: StoredDefinitionRow,
  decode: DecodeStored<T>,
):
  | { ok: true; record: AppliedDefinitionRecord<T> }
  | { ok: false; problem: StoredDefinitionProblem } {
  const dataHall = row.data_hall_id as DataHallId;
  const connectionId = row.connection_id as ConnectionId;
  const read = readStoredDocument(
    row.schema_version,
    APPLIED_DEFINITION_SCHEMA_VERSION,
    row.definition_json,
    decode,
  );
  if (read.ok) return { ok: true, record: { dataHall, connectionId, definition: read.value } };
  const name = kind === "layout" ? "Layout_Definition" : "Topology_Definition";
  return {
    ok: false,
    problem: {
      kind:
        kind === "layout"
          ? "stored-layout-definition-unreadable"
          : "stored-topology-definition-unreadable",
      connectionId,
      dataHall,
      reason: read.reason,
      problem: `The applied ${name} of Data_Hall ${dataHall} is not used: ${read.detail}. The Data_Hall has no applied ${name} until an Administrator applies one again.`,
    },
  };
}

/** One stored settings row, as `loadSettings` selects it. */
export interface StoredSettingsRow {
  settings_json: string;
  schema_version: number;
}

interface StoredSettingsParams {
  userId: string;
  settingsJson: string;
  schemaVersion: number;
  updatedAt: number;
}

interface StoredLayoutRow {
  data_hall_id: string;
  connection_id: string;
  layout_json: string;
  schema_version: number;
  /** 1 where the Layout carries the Middle_Out_Order marker; absent reads as 0. */
  middle_out?: number;
}

interface StoredLayoutParams {
  dataHallId: string;
  connectionId: string;
  layoutJson: string;
  schemaVersion: number;
  middleOut: 0 | 1;
}

const position = z.number().int().min(1);

const brandedId = <B>() =>
  z
    .string()
    .min(1)
    .transform((value) => value as B);

// The shape of a serialized Data_Hall Layout. The Layout_Mapper checks the placements against the
// slot counts and Racks_Per_Row in effect (Req 3.23), so only the shape is checked here.
const storedDataHallSchema = z.object({
  id: brandedId<DataHallId>(),
  connectionId: brandedId<ConnectionId>(),
  regionName: z.string(),
  rows: z.array(
    z.object({
      id: brandedId<RowId>(),
      position,
      availabilityZone: z.string().nullable(),
      racks: z.array(
        z.object({
          id: brandedId<RackId>(),
          position,
          rackKind: brandedId<KindName>(),
          slotCount: position,
          placements: z.array(
            z.object({
              entityKey: brandedId<EntityKey>(),
              equipmentKind: brandedId<KindName>(),
              firstSlot: position,
              slotSpan: position,
            }),
          ),
        }),
      ),
    }),
  ),
});

/** The result of reading one row: its Layout, or the problem that keeps it from use. */
type RowRead = { ok: true; dataHall: DataHall } | { ok: false; problem: StoredLayoutProblem };

/** Reads one stored row. Pure; exported for the tests. */
export function readStoredLayoutRow(row: StoredLayoutRow): RowRead {
  const connectionId = row.connection_id as ConnectionId;
  const dataHall = row.data_hall_id as DataHallId;
  const unusable = (reason: StoredLayoutProblem["reason"], detail: string): RowRead => ({
    ok: false,
    problem: {
      kind: "stored-layout-unreadable",
      connectionId,
      dataHall,
      reason,
      problem: `The stored Layout of Data_Hall ${dataHall} is not used: ${detail}. The Data_Hall is mapped as if no Layout were stored, and its next stored Layout replaces it.`,
    },
  });

  if (row.schema_version !== STORED_LAYOUT_SCHEMA_VERSION) {
    return unusable(
      "schema-version-mismatch",
      `it has schema version ${row.schema_version}, and this Rackwalk_Backend reads schema version ${STORED_LAYOUT_SCHEMA_VERSION}`,
    );
  }
  let json: unknown;
  try {
    json = JSON.parse(row.layout_json);
  } catch {
    return unusable("unparsable-json", "its serialized Layout is not valid JSON");
  }
  const parsed = storedDataHallSchema.safeParse(json);
  if (!parsed.success) {
    return unusable("invalid-layout", "its serialized Layout is not a Data_Hall Layout");
  }
  if (parsed.data.id !== dataHall || parsed.data.connectionId !== connectionId) {
    return unusable(
      "invalid-layout",
      "its serialized Layout names another Data_Hall or Cloud_Connection than the stored row",
    );
  }
  return { ok: true, dataHall: parsed.data };
}

/**
 * Reads one stored settings row of `userId`: the settings, or not found with the problem that keeps
 * the row from use. Pure; exported for the tests.
 */
export function readStoredSettingsRow(userId: UserId, row: StoredSettingsRow): StoredSettings {
  const unusable = (reason: StoredSettingsProblem["reason"], detail: string): StoredSettings => ({
    found: false,
    problem: {
      kind: "stored-settings-unreadable",
      userId,
      reason,
      problem: `The stored Rackwalk_Settings of a User are not used: ${detail}. The User starts from the default Rackwalk_Settings, and the next stored Rackwalk_Settings of the User replace them.`,
    },
  });

  if (row.schema_version !== STORED_SETTINGS_SCHEMA_VERSION) {
    return unusable(
      "schema-version-mismatch",
      `they have schema version ${row.schema_version}, and this Rackwalk_Backend reads schema version ${STORED_SETTINGS_SCHEMA_VERSION}`,
    );
  }
  let json: unknown;
  try {
    json = JSON.parse(row.settings_json);
  } catch {
    return unusable("unparsable-json", "their serialized form is not valid JSON");
  }
  const parsed = rackwalkSettingsSchema.safeParse(json);
  if (!parsed.success) {
    return unusable("invalid-settings", "they are not Rackwalk_Settings within the allowed ranges");
  }
  return { found: true, settings: completeSettings(parsed.data) };
}

export class SqliteStorage implements Storage {
  readonly #db: Database.Database;
  readonly #select: Database.Statement<[], StoredLayoutRow>;
  readonly #upsert: Database.Statement<[StoredLayoutParams], Database.RunResult>;
  readonly #selectSettings: Database.Statement<[string], StoredSettingsRow>;
  readonly #upsertSettings: Database.Statement<[StoredSettingsParams], Database.RunResult>;
  readonly #deleteLayout: Database.Statement<[string], Database.RunResult>;
  readonly #selectConnections: Database.Statement<[], StoredConnectionRow>;
  readonly #upsertConnection: Database.Statement<[StoredConnectionRow], Database.RunResult>;
  readonly #deleteConnectionRow: Database.Statement<[string], Database.RunResult>;
  readonly #deleteCredentialsOf: Database.Statement<[string], Database.RunResult>;
  readonly #upsertCredential: Database.Statement<[SavedCredentialRow], Database.RunResult>;
  readonly #selectCredential: Database.Statement<[string, string, string], SavedCredentialRow>;
  readonly #selectCredentialsOf: Database.Statement<[string], SavedCredentialRow>;
  readonly #deleteCredentialRow: Database.Statement<[string, string, string], Database.RunResult>;
  readonly #insertUsedId: Database.Statement<[string], Database.RunResult>;
  readonly #selectUsedId: Database.Statement<[string], { id: string }>;
  readonly #definitions: Readonly<
    Record<
      AppliedDefinitionKind,
      {
        select: Database.Statement<[], StoredDefinitionRow>;
        upsert: Database.Statement<[StoredDefinitionRow], Database.RunResult>;
        remove: Database.Statement<[string], Database.RunResult>;
      }
    >
  >;
  readonly #selectActiveOperations: Database.Statement<[], ActiveOperationRow>;
  readonly #upsertActiveOperation: Database.Statement<[ActiveOperationRow], Database.RunResult>;
  readonly #deleteActiveOperation: Database.Statement<[string], Database.RunResult>;
  readonly #selectDeploymentValue: Database.Statement<[string], { value: string }>;
  readonly #deleteConnection: (id: string) => void;
  readonly #recordUsedIds: (ids: readonly string[]) => void;
  readonly #ensureDeploymentValue: (name: string, value: string, now: number) => string;

  /**
   * Opens the storage over an open database and creates the `stored_layout`, `user_settings`,
   * administration, `active_operations`, and `deployment_value` tables where the database does not hold them;
   * existing rows stay as they are.
   * The storage owns the database from then on and closes it on `close`.
   */
  constructor(db: Database.Database) {
    this.#db = db;
    db.exec(CREATE_STORED_LAYOUT);
    const layoutColumns = db.prepare("PRAGMA table_info(stored_layout)").all() as {
      name: string;
    }[];
    if (!layoutColumns.some(({ name }) => name === "middle_out")) {
      db.exec(ADD_STORED_LAYOUT_MIDDLE_OUT);
    }
    db.exec(CREATE_USER_SETTINGS);
    db.exec(CREATE_ADMINISTRATION_TABLES);
    db.exec(CREATE_ACTIVE_OPERATIONS);
    db.exec(CREATE_DEPLOYMENT_VALUE);
    this.#select = db.prepare<[], StoredLayoutRow>(SELECT_STORED_LAYOUTS);
    this.#upsert = db.prepare<[StoredLayoutParams], Database.RunResult>(UPSERT_STORED_LAYOUT);
    this.#selectSettings = db.prepare<[string], StoredSettingsRow>(SELECT_USER_SETTINGS);
    this.#upsertSettings = db.prepare<[StoredSettingsParams], Database.RunResult>(
      UPSERT_USER_SETTINGS,
    );
    this.#deleteLayout = db.prepare<[string], Database.RunResult>(DELETE_STORED_LAYOUT);

    this.#selectConnections = db.prepare<[], StoredConnectionRow>(
      "SELECT id, connection_json, schema_version, updated_at FROM saved_connection ORDER BY id",
    );
    this.#upsertConnection = db.prepare<[StoredConnectionRow], Database.RunResult>(`
      INSERT INTO saved_connection (id, connection_json, schema_version, updated_at)
      VALUES (@id, @connection_json, @schema_version, @updated_at)
      ON CONFLICT (id) DO UPDATE SET
        connection_json = excluded.connection_json,
        schema_version = excluded.schema_version,
        updated_at = excluded.updated_at`);
    this.#deleteConnectionRow = db.prepare<[string], Database.RunResult>(
      "DELETE FROM saved_connection WHERE id = ?",
    );
    this.#deleteCredentialsOf = db.prepare<[string], Database.RunResult>(
      "DELETE FROM saved_credential WHERE connection_id = ?",
    );
    this.#upsertCredential = db.prepare<[SavedCredentialRow], Database.RunResult>(`
      INSERT INTO saved_credential (connection_id, setting, scope, iv, tag, ciphertext)
      VALUES (@connection_id, @setting, @scope, @iv, @tag, @ciphertext)
      ON CONFLICT (connection_id, scope, setting) DO UPDATE SET
        iv = excluded.iv,
        tag = excluded.tag,
        ciphertext = excluded.ciphertext`);
    this.#selectCredential = db.prepare<[string, string, string], SavedCredentialRow>(`
      SELECT connection_id, setting, scope, iv, tag, ciphertext FROM saved_credential
      WHERE connection_id = ? AND scope = ? AND setting = ?`);
    this.#selectCredentialsOf = db.prepare<[string], SavedCredentialRow>(`
      SELECT connection_id, setting, scope, iv, tag, ciphertext FROM saved_credential
      WHERE connection_id = ? ORDER BY scope, setting`);
    this.#deleteCredentialRow = db.prepare<[string, string, string], Database.RunResult>(
      "DELETE FROM saved_credential WHERE connection_id = ? AND scope = ? AND setting = ?",
    );
    this.#insertUsedId = db.prepare<[string], Database.RunResult>(
      "INSERT OR IGNORE INTO used_connection_id (id) VALUES (?)",
    );
    this.#selectUsedId = db.prepare<[string], { id: string }>(
      "SELECT id FROM used_connection_id WHERE id = ?",
    );

    const definitionStatements = (table: string) => ({
      select: db.prepare<[], StoredDefinitionRow>(
        `SELECT data_hall_id, connection_id, definition_json, schema_version FROM ${table} ORDER BY data_hall_id`,
      ),
      upsert: db.prepare<[StoredDefinitionRow], Database.RunResult>(`
        INSERT INTO ${table} (data_hall_id, connection_id, definition_json, schema_version)
        VALUES (@data_hall_id, @connection_id, @definition_json, @schema_version)
        ON CONFLICT (data_hall_id) DO UPDATE SET
          connection_id = excluded.connection_id,
          definition_json = excluded.definition_json,
          schema_version = excluded.schema_version`),
      remove: db.prepare<[string], Database.RunResult>(
        `DELETE FROM ${table} WHERE data_hall_id = ?`,
      ),
    });
    this.#definitions = {
      layout: definitionStatements(DEFINITION_TABLE.layout),
      topology: definitionStatements(DEFINITION_TABLE.topology),
    };

    this.#selectActiveOperations = db.prepare<[], ActiveOperationRow>(
      "SELECT id, connection_id, record_json FROM active_operations ORDER BY id",
    );
    this.#upsertActiveOperation = db.prepare<[ActiveOperationRow], Database.RunResult>(`
      INSERT INTO active_operations (id, connection_id, record_json)
      VALUES (@id, @connection_id, @record_json)
      ON CONFLICT (id) DO UPDATE SET
        connection_id = excluded.connection_id,
        record_json = excluded.record_json`);
    this.#deleteActiveOperation = db.prepare<[string], Database.RunResult>(
      "DELETE FROM active_operations WHERE id = ?",
    );

    this.#deleteConnection = db.transaction((id: string) => {
      this.#deleteCredentialsOf.run(id);
      this.#deleteConnectionRow.run(id);
    });
    this.#recordUsedIds = db.transaction((ids: readonly string[]) => {
      for (const id of ids) this.#insertUsedId.run(id);
    });

    this.#selectDeploymentValue = db.prepare<[string], { value: string }>(
      "SELECT value FROM deployment_value WHERE name = ?",
    );
    const insertDeploymentValue = db.prepare<[string, string, number], Database.RunResult>(
      "INSERT OR IGNORE INTO deployment_value (name, value, created_at) VALUES (?, ?, ?)",
    );
    this.#ensureDeploymentValue = db.transaction((name: string, value: string, now: number) => {
      insertDeploymentValue.run(name, value, now);
      const row = this.#selectDeploymentValue.get(name);
      if (row === undefined) throw new Error(`The deployment value ${name} was not stored.`);
      return row.value;
    });
  }

  /**
   * Opens the SQLite database file at `filename`, creating it if absent; `:memory:` for tests.
   * Where the file is no SQLite database, the table cannot be created: the database is closed
   * again, so no file handle stays open, and the error is thrown.
   */
  static open(filename: string): SqliteStorage {
    const db = new Database(filename);
    try {
      return new SqliteStorage(db);
    } catch (error) {
      db.close();
      throw error;
    }
  }

  loadLayouts(): StoredLayouts {
    const dataHalls: DataHall[] = [];
    const middleOut = new Set<DataHallId>();
    const problems: StoredLayoutProblem[] = [];
    for (const row of this.#select.all()) {
      const read = readStoredLayoutRow(row);
      if (read.ok) {
        dataHalls.push(read.dataHall);
        if (row.middle_out === 1) middleOut.add(read.dataHall.id);
      } else problems.push(read.problem);
    }
    return { dataHalls, middleOut, problems };
  }

  saveLayout(dataHall: DataHall, middleOut = true): void {
    this.#upsert.run({
      dataHallId: dataHall.id,
      connectionId: dataHall.connectionId,
      layoutJson: JSON.stringify(dataHall),
      schemaVersion: STORED_LAYOUT_SCHEMA_VERSION,
      middleOut: middleOut ? 1 : 0,
    });
  }

  loadSettings(userId: UserId): StoredSettings {
    const row = this.#selectSettings.get(userId);
    return row === undefined ? { found: false } : readStoredSettingsRow(userId, row);
  }

  saveSettings(userId: UserId, settings: RackwalkSettings, now: number): void {
    this.#upsertSettings.run({
      userId,
      settingsJson: JSON.stringify(settings),
      schemaVersion: STORED_SETTINGS_SCHEMA_VERSION,
      updatedAt: now,
    });
  }

  deleteLayout(dataHallId: DataHallId): void {
    this.#deleteLayout.run(dataHallId);
  }

  loadSavedConnections<T>(decode: DecodeStored<T>): StoredConnections<T> {
    const connections: SavedConnectionRecord<T>[] = [];
    const problems: StoredConnectionProblem[] = [];
    for (const row of this.#selectConnections.all()) {
      const read = readStoredConnectionRow(row, decode);
      if (read.ok) connections.push(read.record);
      else problems.push(read.problem);
    }
    return { connections, problems };
  }

  saveConnection(id: ConnectionId, connection: object, now: number): void {
    this.#upsertConnection.run({
      id,
      connection_json: JSON.stringify(connection),
      schema_version: STORED_CONNECTION_SCHEMA_VERSION,
      updated_at: now,
    });
  }

  deleteConnection(id: ConnectionId): void {
    this.#deleteConnection(id);
  }

  saveCredential(credential: SavedCredential): void {
    this.#upsertCredential.run({
      connection_id: credential.connectionId,
      setting: credential.setting,
      scope: credential.scope,
      iv: Buffer.from(credential.iv),
      tag: Buffer.from(credential.tag),
      ciphertext: Buffer.from(credential.ciphertext),
    });
  }

  loadCredential(
    connectionId: ConnectionId,
    scope: CredentialScope,
    setting: string,
  ): StoredCiphertext | undefined {
    const row = this.#selectCredential.get(connectionId, scope, setting);
    return row === undefined ? undefined : { iv: row.iv, tag: row.tag, ciphertext: row.ciphertext };
  }

  loadCredentials(connectionId: ConnectionId): readonly SavedCredential[] {
    const credentials: SavedCredential[] = [];
    for (const row of this.#selectCredentialsOf.all(connectionId)) {
      // Only this build writes the scope; a value it does not know is left out, never thrown.
      if (row.scope !== "credential" && row.scope !== "cloud-sign-in") continue;
      credentials.push({
        connectionId,
        scope: row.scope,
        setting: row.setting,
        iv: row.iv,
        tag: row.tag,
        ciphertext: row.ciphertext,
      });
    }
    return credentials;
  }

  deleteCredential(connectionId: ConnectionId, scope: CredentialScope, setting: string): void {
    this.#deleteCredentialRow.run(connectionId, scope, setting);
  }

  recordUsedConnectionIds(ids: readonly ConnectionId[]): void {
    this.#recordUsedIds(ids);
  }

  isConnectionIdUsed(id: ConnectionId): boolean {
    return this.#selectUsedId.get(id) !== undefined;
  }

  loadAppliedDefinitions<T>(
    kind: AppliedDefinitionKind,
    decode: DecodeStored<T>,
  ): StoredDefinitions<T> {
    const definitions: AppliedDefinitionRecord<T>[] = [];
    const problems: StoredDefinitionProblem[] = [];
    for (const row of this.#definitions[kind].select.all()) {
      const read = readStoredDefinitionRow(kind, row, decode);
      if (read.ok) definitions.push(read.record);
      else problems.push(read.problem);
    }
    return { definitions, problems };
  }

  saveAppliedDefinition(
    kind: AppliedDefinitionKind,
    dataHallId: DataHallId,
    connectionId: ConnectionId,
    definition: object,
  ): void {
    this.#definitions[kind].upsert.run({
      data_hall_id: dataHallId,
      connection_id: connectionId,
      definition_json: JSON.stringify(definition),
      schema_version: APPLIED_DEFINITION_SCHEMA_VERSION,
    });
  }

  deleteAppliedDefinition(kind: AppliedDefinitionKind, dataHallId: DataHallId): void {
    this.#definitions[kind].remove.run(dataHallId);
  }

  saveActiveOperation(record: OperationRecord): void {
    this.#upsertActiveOperation.run({
      id: record.id,
      connection_id: record.target.connectionId,
      record_json: JSON.stringify(record),
    });
  }

  deleteActiveOperation(id: OperationId): void {
    this.#deleteActiveOperation.run(id);
  }

  loadActiveOperations(): OperationRecord[] {
    const records: OperationRecord[] = [];
    for (const row of this.#selectActiveOperations.all()) {
      const record = readActiveOperationRow(row);
      if (record !== undefined) records.push(record);
    }
    return records;
  }

  loadDeploymentValue(name: string): string | undefined {
    return this.#selectDeploymentValue.get(name)?.value;
  }

  ensureDeploymentValue(name: string, value: string, now: number): string {
    return this.#ensureDeploymentValue(name, value, now);
  }

  close(): void {
    if (this.#db.open) this.#db.close();
  }
}
