import {
  type ConnectionId,
  type DataHall,
  type DataHallId,
  DEFAULT_SETTINGS,
  type EntityKey,
  type KindName,
  type RackId,
  type RowId,
} from "@rackwalk/contract";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import type { UserId } from "../auth/session-store.js";
import {
  SqliteStorage,
  STORED_LAYOUT_SCHEMA_VERSION,
  STORED_SETTINGS_SCHEMA_VERSION,
} from "./sqlite-storage.js";
import { storedLayoutOf, storedMiddleOutOf } from "./storage.js";

const connA = "conn-a" as ConnectionId;
const connB = "conn-b" as ConnectionId;

function hall(connectionId: ConnectionId, regionName: string, firstSlot = 1): DataHall {
  return {
    id: `${connectionId}:${regionName}` as DataHallId,
    connectionId,
    regionName,
    rows: [
      {
        id: `${connectionId}:${regionName}:row-1` as RowId,
        position: 1,
        availabilityZone: `${regionName}a`,
        racks: [
          {
            id: `${connectionId}:${regionName}:rack-1` as RackId,
            position: 1,
            rackKind: "vm-rack" as KindName,
            slotCount: 40,
            placements: [
              {
                entityKey: `${connectionId}:vm-1` as EntityKey,
                equipmentKind: "vm-server" as KindName,
                firstSlot,
                slotSpan: 1,
              },
            ],
          },
        ],
      },
      {
        id: `${connectionId}:${regionName}:row-2` as RowId,
        position: 2,
        availabilityZone: null,
        racks: [],
      },
    ],
  };
}

/** A storage over an in-memory database, with the database handle for direct row edits. */
function openMemory(): { db: Database.Database; storage: SqliteStorage } {
  const db = new Database(":memory:");
  return { db, storage: new SqliteStorage(db) };
}

describe("SqliteStorage", () => {
  it("creates the stored_layout table when it opens", () => {
    const { db, storage } = openMemory();
    const columns = db.prepare("PRAGMA table_info(stored_layout)").all() as { name: string }[];
    expect(columns.map((c) => c.name)).toEqual([
      "data_hall_id",
      "connection_id",
      "layout_json",
      "schema_version",
      "middle_out",
    ]);
    expect(storage.loadLayouts()).toEqual({ dataHalls: [], middleOut: new Set(), problems: [] });
    storage.close();
  });

  it("adds the middle_out column to a table written before it, and reads the older rows as unmarked", () => {
    const db = new Database(":memory:");
    db.exec(
      "CREATE TABLE stored_layout (data_hall_id TEXT PRIMARY KEY, connection_id TEXT NOT NULL, layout_json TEXT NOT NULL, schema_version INTEGER NOT NULL)",
    );
    const older = hall(connA, "eu-west-1");
    db.prepare(
      "INSERT INTO stored_layout (data_hall_id, connection_id, layout_json, schema_version) VALUES (?, ?, ?, ?)",
    ).run(older.id, connA, JSON.stringify(older), STORED_LAYOUT_SCHEMA_VERSION);

    const storage = new SqliteStorage(db);
    const columns = db.prepare("PRAGMA table_info(stored_layout)").all() as { name: string }[];
    expect(columns.map((c) => c.name)).toContain("middle_out");
    // hall-polish Req 24.5: the older row stays usable and reads as placed before the order.
    expect(storage.loadLayouts()).toEqual({
      dataHalls: [older],
      middleOut: new Set(),
      problems: [],
    });

    // The next save marks it; a second open of the migrated table changes nothing.
    storage.saveLayout(older);
    const reopened = new SqliteStorage(db);
    expect(reopened.loadLayouts().middleOut).toEqual(new Set([older.id]));
    reopened.close();
  });

  it("stores the Middle_Out_Order marker by default and leaves it off where asked", () => {
    const { storage } = openMemory();
    const marked = hall(connA, "eu-west-1");
    const unmarked = hall(connA, "eu-north-1");
    storage.saveLayout(marked);
    storage.saveLayout(unmarked, false);
    const stored = storage.loadLayouts();
    expect(stored.dataHalls).toEqual([unmarked, marked]);
    expect(stored.middleOut).toEqual(new Set([marked.id]));
    expect(storedMiddleOutOf(stored, connA)).toEqual(new Set([marked.id]));
    expect(storedMiddleOutOf(stored, connB)).toEqual(new Set());
    storage.close();
  });

  it("keeps the rows of a database that already holds the table", () => {
    const { db, storage } = openMemory();
    storage.saveLayout(hall(connA, "eu-west-1"));
    const reopened = new SqliteStorage(db);
    expect(reopened.loadLayouts().dataHalls).toEqual([hall(connA, "eu-west-1")]);
    reopened.close();
  });

  it("loads a saved Layout equal to the original, with the schema version on the row", () => {
    const { db, storage } = openMemory();
    const saved = hall(connA, "eu-west-1");
    storage.saveLayout(saved);
    expect(storage.loadLayouts()).toEqual({
      dataHalls: [saved],
      middleOut: new Set([saved.id]),
      problems: [],
    });
    const row = db.prepare("SELECT connection_id, schema_version FROM stored_layout").get();
    expect(row).toEqual({ connection_id: connA, schema_version: STORED_LAYOUT_SCHEMA_VERSION });
    storage.close();
  });

  it("replaces the stored Layout of a Data_Hall on a later save", () => {
    const { db, storage } = openMemory();
    storage.saveLayout(hall(connA, "eu-west-1", 1));
    storage.saveLayout(hall(connA, "eu-west-1", 7));
    expect(storage.loadLayouts().dataHalls).toEqual([hall(connA, "eu-west-1", 7)]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM stored_layout").get()).toEqual({ n: 1 });
    storage.close();
  });

  it("gives each Cloud_Connection its own Data_Halls and an empty Layout when none is stored", () => {
    const { storage } = openMemory();
    storage.saveLayout(hall(connB, "us-east-1"));
    storage.saveLayout(hall(connA, "eu-west-1"));
    storage.saveLayout(hall(connA, "eu-north-1"));
    const stored = storage.loadLayouts();
    expect(stored.dataHalls.map((h) => h.id)).toEqual([
      "conn-a:eu-north-1",
      "conn-a:eu-west-1",
      "conn-b:us-east-1",
    ]);
    expect(storedLayoutOf(stored, connA).dataHalls.map((h) => h.id)).toEqual([
      "conn-a:eu-north-1",
      "conn-a:eu-west-1",
    ]);
    expect(storedLayoutOf(stored, "conn-unknown" as ConnectionId)).toEqual({ dataHalls: [] });
    storage.close();
  });

  it("leaves out a row of another schema version and reports it, until the next save", () => {
    const { db, storage } = openMemory();
    storage.saveLayout(hall(connA, "eu-west-1"));
    storage.saveLayout(hall(connA, "eu-north-1"));
    db.prepare("UPDATE stored_layout SET schema_version = ? WHERE data_hall_id = ?").run(
      STORED_LAYOUT_SCHEMA_VERSION + 1,
      "conn-a:eu-west-1",
    );
    const stored = storage.loadLayouts();
    expect(stored.dataHalls).toEqual([hall(connA, "eu-north-1")]);
    expect(stored.problems).toEqual([
      expect.objectContaining({
        kind: "stored-layout-unreadable",
        connectionId: connA,
        dataHall: "conn-a:eu-west-1",
        reason: "schema-version-mismatch",
      }),
    ]);

    storage.saveLayout(hall(connA, "eu-west-1"));
    expect(storage.loadLayouts()).toEqual({
      dataHalls: [hall(connA, "eu-north-1"), hall(connA, "eu-west-1")],
      middleOut: new Set([hall(connA, "eu-north-1").id, hall(connA, "eu-west-1").id]),
      problems: [],
    });
    storage.close();
  });

  it("leaves out a row whose JSON does not parse or is not a Layout of that Data_Hall", () => {
    const { db, storage } = openMemory();
    const insert = db.prepare(
      "INSERT INTO stored_layout (data_hall_id, connection_id, layout_json, schema_version) VALUES (?, ?, ?, ?)",
    );
    const v = STORED_LAYOUT_SCHEMA_VERSION;
    insert.run("conn-a:r1", connA, "{not json", v);
    insert.run("conn-a:r2", connA, JSON.stringify({ rows: "none" }), v);
    insert.run("conn-a:r3", connA, JSON.stringify(hall(connA, "other")), v);
    const stored = storage.loadLayouts();
    expect(stored.dataHalls).toEqual([]);
    expect(stored.problems.map((p) => [p.dataHall, p.reason])).toEqual([
      ["conn-a:r1", "unparsable-json"],
      ["conn-a:r2", "invalid-layout"],
      ["conn-a:r3", "invalid-layout"],
    ]);
    for (const p of stored.problems) expect(p.problem).not.toContain("{not json");
    storage.close();
  });

  it("reads a settings row of another schema version as not found with a problem, until the next save", () => {
    const { db, storage } = openMemory();
    const user = JSON.stringify(["https://idp.test", "ana"]) as UserId;
    const settings = { ...DEFAULT_SETTINGS, walkingSpeed: 2.5, viewLayersOn: { network: true } };
    storage.saveSettings(user, settings, 1_000);
    expect(storage.loadSettings(user)).toEqual({ found: true, settings });

    db.prepare("UPDATE user_settings SET schema_version = ? WHERE user_id = ?").run(
      STORED_SETTINGS_SCHEMA_VERSION + 1,
      user,
    );
    const stored = storage.loadSettings(user);
    expect(stored).toEqual({
      found: false,
      problem: expect.objectContaining({
        kind: "stored-settings-unreadable",
        userId: user,
        reason: "schema-version-mismatch",
      }),
    });
    if (!stored.found) expect(stored.problem?.problem).not.toContain("network");

    storage.saveSettings(user, DEFAULT_SETTINGS, 2_000);
    expect(storage.loadSettings(user)).toEqual({ found: true, settings: DEFAULT_SETTINGS });
    storage.close();
  });

  it("reads a settings row of the earlier shape with each added field at its default, and the next save writes the new shape", () => {
    const { db, storage } = openMemory();
    const user = JSON.stringify(["https://idp.test", "ana"]) as UserId;
    const earlier = {
      walkingSpeed: 2.5,
      reducedMotion: true,
      focusSwitchKey: "F8",
      componentDrawDistance: 20,
      viewLayersOn: { network: true },
      reducedDetailMode: true,
    };
    db.prepare(
      "INSERT INTO user_settings (user_id, settings_json, schema_version, updated_at) VALUES (?, ?, ?, ?)",
    ).run(user, JSON.stringify(earlier), STORED_SETTINGS_SCHEMA_VERSION, 1_000);
    expect(STORED_SETTINGS_SCHEMA_VERSION).toBe(1);
    const loaded = storage.loadSettings(user);
    expect(loaded).toStrictEqual({ found: true, settings: { ...DEFAULT_SETTINGS, ...earlier } });

    if (loaded.found) storage.saveSettings(user, loaded.settings, 2_000);
    const row = db
      .prepare("SELECT settings_json FROM user_settings WHERE user_id = ?")
      .get(user) as {
      settings_json: string;
    };
    expect(JSON.parse(row.settings_json)).toStrictEqual({ ...DEFAULT_SETTINGS, ...earlier });
    storage.close();
  });

  it("closes the database, rejects later use, and ignores a second close", () => {
    const { db, storage } = openMemory();
    storage.close();
    expect(db.open).toBe(false);
    expect(() => storage.saveLayout(hall(connA, "eu-west-1"))).toThrow();
    expect(() => storage.loadLayouts()).toThrow();
    expect(() => storage.close()).not.toThrow();
  });

  it("opens an in-memory database by file name", () => {
    const storage = SqliteStorage.open(":memory:");
    storage.saveLayout(hall(connA, "eu-west-1"));
    expect(storage.loadLayouts().dataHalls).toEqual([hall(connA, "eu-west-1")]);
    storage.close();
  });
});
