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
// access-and-audit adds the `user_settings` table (access-and-audit design choice 15; Data Models,
// "Backend: SQLite"): one row per User with the User's Rackwalk_Settings as JSON. Both tables are
// created with `CREATE TABLE IF NOT EXISTS`, so a database written before this table existed opens
// unchanged and gains the empty table. A settings row is read as `readStoredLayoutRow` reads a
// layout row: one whose schema version differs from STORED_SETTINGS_SCHEMA_VERSION, whose JSON does
// not parse, or whose JSON fails `rackwalkSettingsSchema` reads as not found with a problem, and the
// next `saveSettings` of that User replaces it. Every statement takes its values as parameters.
import {
  type ConnectionId,
  type DataHall,
  type DataHallId,
  type EntityKey,
  type KindName,
  type RackId,
  type RackwalkSettings,
  type RowId,
  rackwalkSettingsSchema,
} from "@rackwalk/contract";
import Database from "better-sqlite3";
import { z } from "zod";
import type { UserId } from "../auth/session-store.js";
import type {
  Storage,
  StoredLayoutProblem,
  StoredLayouts,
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
  schema_version INTEGER NOT NULL
)`;

const SELECT_STORED_LAYOUTS = `
SELECT data_hall_id, connection_id, layout_json, schema_version
FROM stored_layout
ORDER BY data_hall_id`;

const UPSERT_STORED_LAYOUT = `
INSERT INTO stored_layout (data_hall_id, connection_id, layout_json, schema_version)
VALUES (@dataHallId, @connectionId, @layoutJson, @schemaVersion)
ON CONFLICT (data_hall_id) DO UPDATE SET
  connection_id = excluded.connection_id,
  layout_json = excluded.layout_json,
  schema_version = excluded.schema_version`;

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
}

interface StoredLayoutParams {
  dataHallId: string;
  connectionId: string;
  layoutJson: string;
  schemaVersion: number;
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
  return { found: true, settings: parsed.data };
}

export class SqliteStorage implements Storage {
  readonly #db: Database.Database;
  readonly #select: Database.Statement<[], StoredLayoutRow>;
  readonly #upsert: Database.Statement<[StoredLayoutParams], Database.RunResult>;
  readonly #selectSettings: Database.Statement<[string], StoredSettingsRow>;
  readonly #upsertSettings: Database.Statement<[StoredSettingsParams], Database.RunResult>;

  /**
   * Opens the storage over an open database and creates the `stored_layout` and `user_settings`
   * tables where the database does not hold them; existing rows stay as they are. The storage owns
   * the database from then on and closes it on `close`.
   */
  constructor(db: Database.Database) {
    this.#db = db;
    db.exec(CREATE_STORED_LAYOUT);
    db.exec(CREATE_USER_SETTINGS);
    this.#select = db.prepare<[], StoredLayoutRow>(SELECT_STORED_LAYOUTS);
    this.#upsert = db.prepare<[StoredLayoutParams], Database.RunResult>(UPSERT_STORED_LAYOUT);
    this.#selectSettings = db.prepare<[string], StoredSettingsRow>(SELECT_USER_SETTINGS);
    this.#upsertSettings = db.prepare<[StoredSettingsParams], Database.RunResult>(
      UPSERT_USER_SETTINGS,
    );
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
    const problems: StoredLayoutProblem[] = [];
    for (const row of this.#select.all()) {
      const read = readStoredLayoutRow(row);
      if (read.ok) dataHalls.push(read.dataHall);
      else problems.push(read.problem);
    }
    return { dataHalls, problems };
  }

  saveLayout(dataHall: DataHall): void {
    this.#upsert.run({
      dataHallId: dataHall.id,
      connectionId: dataHall.connectionId,
      layoutJson: JSON.stringify(dataHall),
      schemaVersion: STORED_LAYOUT_SCHEMA_VERSION,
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

  close(): void {
    if (this.#db.open) this.#db.close();
  }
}
