import type { ConnectionId, DataHallId } from "@rackwalk/contract";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import {
  APPLIED_DEFINITION_SCHEMA_VERSION,
  SqliteStorage,
  STORED_CONNECTION_SCHEMA_VERSION,
} from "./sqlite-storage.js";
import type { DecodeStored } from "./storage.js";

const connA = "conn-a" as ConnectionId;
const connB = "conn-b" as ConnectionId;
const hallA = "conn-a:eu-west-1" as DataHallId;
const hallB = "conn-a:eu-north-1" as DataHallId;

interface View {
  id: string;
  name: string;
}

/** Accepts an object with string `id` and `name`, as a store's decoder would check its shape. */
const decodeView: DecodeStored<View> = (json) => {
  if (typeof json !== "object" || json === null) return undefined;
  const { id, name } = json as Record<string, unknown>;
  return typeof id === "string" && typeof name === "string" ? { id, name } : undefined;
};

interface Definition {
  connectionId: string;
  regionName: string;
}

const decodeDefinition: DecodeStored<Definition> = (json) => {
  if (typeof json !== "object" || json === null) return undefined;
  const { connectionId, regionName } = json as Record<string, unknown>;
  return typeof connectionId === "string" && typeof regionName === "string"
    ? { connectionId, regionName }
    : undefined;
};

function openMemory(): { db: Database.Database; storage: SqliteStorage } {
  const db = new Database(":memory:");
  return { db, storage: new SqliteStorage(db) };
}

const bytes = (...values: number[]) => Uint8Array.from(values);

describe("SqliteStorage administration tables", () => {
  it("creates the five tables when it opens, and a reopen keeps their rows", () => {
    const { db, storage } = openMemory();
    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]
    ).map(({ name }) => name);
    expect(tables).toEqual(
      expect.arrayContaining([
        "saved_connection",
        "saved_credential",
        "used_connection_id",
        "applied_layout_definition",
        "applied_topology_definition",
      ]),
    );
    storage.saveConnection(connA, { id: connA, name: "A" }, 1_000);
    const reopened = new SqliteStorage(db);
    expect(reopened.loadSavedConnections(decodeView)).toEqual({
      connections: [{ id: connA, connection: { id: connA, name: "A" }, updatedAt: 1_000 }],
      problems: [],
    });
    reopened.close();
  });

  it("saves, replaces, orders, and deletes saved Cloud_Connections with their ciphertexts", () => {
    const { db, storage } = openMemory();
    storage.saveConnection(connB, { id: connB, name: "B" }, 1);
    storage.saveConnection(connA, { id: connA, name: "A" }, 2);
    storage.saveConnection(connA, { id: connA, name: "A2" }, 3);
    expect(storage.loadSavedConnections(decodeView).connections).toEqual([
      { id: connA, connection: { id: connA, name: "A2" }, updatedAt: 3 },
      { id: connB, connection: { id: connB, name: "B" }, updatedAt: 1 },
    ]);
    const row = db.prepare("SELECT schema_version FROM saved_connection WHERE id = ?").get(connA);
    expect(row).toEqual({ schema_version: STORED_CONNECTION_SCHEMA_VERSION });

    storage.saveCredential({
      connectionId: connA,
      scope: "credential",
      setting: "secretAccessKey",
      iv: bytes(1),
      tag: bytes(2),
      ciphertext: bytes(3),
    });
    storage.saveCredential({
      connectionId: connB,
      scope: "credential",
      setting: "secretAccessKey",
      iv: bytes(9),
      tag: bytes(9),
      ciphertext: bytes(9),
    });
    storage.deleteConnection(connA);
    expect(storage.loadSavedConnections(decodeView).connections.map(({ id }) => id)).toEqual([
      connB,
    ]);
    expect(storage.loadCredentials(connA)).toEqual([]);
    expect(storage.loadCredentials(connB)).toHaveLength(1);
    storage.close();
  });

  it("stores ciphertexts per Cloud_Connection, scope, and setting", () => {
    const { storage } = openMemory();
    const base = { connectionId: connA, iv: bytes(1, 2), tag: bytes(3, 4) };
    storage.saveCredential({ ...base, scope: "credential", setting: "k", ciphertext: bytes(5) });
    storage.saveCredential({ ...base, scope: "cloud-sign-in", setting: "k", ciphertext: bytes(6) });
    storage.saveCredential({ ...base, scope: "credential", setting: "k", ciphertext: bytes(7, 8) });

    const read = storage.loadCredential(connA, "credential", "k");
    expect(read && Buffer.from(read.ciphertext)).toEqual(Buffer.from([7, 8]));
    expect(read && Buffer.from(read.iv)).toEqual(Buffer.from([1, 2]));
    expect(read && Buffer.from(read.tag)).toEqual(Buffer.from([3, 4]));
    expect(storage.loadCredential(connA, "credential", "other")).toBeUndefined();
    expect(
      storage.loadCredentials(connA).map(({ scope, setting, ciphertext }) => ({
        scope,
        setting,
        ciphertext: [...ciphertext],
      })),
    ).toEqual([
      { scope: "cloud-sign-in", setting: "k", ciphertext: [6] },
      { scope: "credential", setting: "k", ciphertext: [7, 8] },
    ]);

    storage.deleteCredential(connA, "cloud-sign-in", "k");
    expect(storage.loadCredential(connA, "cloud-sign-in", "k")).toBeUndefined();
    expect(storage.loadCredentials(connA)).toHaveLength(1);
    storage.close();
  });

  it("records used identifiers idempotently and keeps them after a delete", () => {
    const { storage } = openMemory();
    expect(storage.isConnectionIdUsed(connA)).toBe(false);
    storage.recordUsedConnectionIds([connA, connB]);
    storage.recordUsedConnectionIds([connA]);
    storage.recordUsedConnectionIds([]);
    expect(storage.isConnectionIdUsed(connA)).toBe(true);
    expect(storage.isConnectionIdUsed(connB)).toBe(true);
    storage.saveConnection(connA, { id: connA, name: "A" }, 1);
    storage.deleteConnection(connA);
    expect(storage.isConnectionIdUsed(connA)).toBe(true);
    storage.close();
  });

  it("reads an unusable saved Cloud_Connection row as not found with a problem", () => {
    const { db, storage } = openMemory();
    const insert = db.prepare(
      "INSERT INTO saved_connection (id, connection_json, schema_version, updated_at) VALUES (?, ?, ?, 0)",
    );
    const v = STORED_CONNECTION_SCHEMA_VERSION;
    insert.run("c1", JSON.stringify({ id: "c1", name: "secret-name" }), v + 1);
    insert.run("c2", "{not json", v);
    insert.run("c3", JSON.stringify({ id: "c3" }), v);
    insert.run("c4", JSON.stringify({ id: "c4", name: "ok" }), v);
    const throwing: DecodeStored<View> = (json) => {
      if ((json as View).id === "c4") return json as View;
      throw new Error("decoder failure");
    };

    const loaded = storage.loadSavedConnections(decodeView);
    expect(loaded.connections.map(({ id }) => id)).toEqual(["c4"]);
    expect(loaded.problems.map((p) => [p.kind, p.connectionId, p.reason])).toEqual([
      ["stored-connection-unreadable", "c1", "schema-version-mismatch"],
      ["stored-connection-unreadable", "c2", "unparsable-json"],
      ["stored-connection-unreadable", "c3", "invalid-content"],
    ]);
    for (const problem of loaded.problems) expect(problem.problem).not.toContain("secret-name");

    expect(storage.loadSavedConnections(throwing).connections.map(({ id }) => id)).toEqual(["c4"]);
    storage.close();
  });

  it("saves, replaces, loads, and deletes applied definitions per Data_Hall and kind", () => {
    const { db, storage } = openMemory();
    storage.saveAppliedDefinition("layout", hallA, connA, { connectionId: connA, regionName: "w" });
    storage.saveAppliedDefinition("layout", hallA, connA, {
      connectionId: connA,
      regionName: "w2",
    });
    storage.saveAppliedDefinition("layout", hallB, connA, { connectionId: connA, regionName: "n" });
    storage.saveAppliedDefinition("topology", hallA, connA, {
      connectionId: connA,
      regionName: "t",
    });

    expect(storage.loadAppliedDefinitions("layout", decodeDefinition)).toEqual({
      definitions: [
        {
          dataHall: hallB,
          connectionId: connA,
          definition: { connectionId: connA, regionName: "n" },
        },
        {
          dataHall: hallA,
          connectionId: connA,
          definition: { connectionId: connA, regionName: "w2" },
        },
      ],
      problems: [],
    });
    expect(storage.loadAppliedDefinitions("topology", decodeDefinition).definitions).toEqual([
      {
        dataHall: hallA,
        connectionId: connA,
        definition: { connectionId: connA, regionName: "t" },
      },
    ]);
    const row = db.prepare("SELECT schema_version FROM applied_topology_definition").get();
    expect(row).toEqual({ schema_version: APPLIED_DEFINITION_SCHEMA_VERSION });

    storage.deleteAppliedDefinition("layout", hallA);
    expect(
      storage.loadAppliedDefinitions("layout", decodeDefinition).definitions.map((d) => d.dataHall),
    ).toEqual([hallB]);
    expect(storage.loadAppliedDefinitions("topology", decodeDefinition).definitions).toHaveLength(
      1,
    );
    storage.close();
  });

  it("reads an unusable applied definition row as not found with a problem of its kind", () => {
    const { db, storage } = openMemory();
    const v = APPLIED_DEFINITION_SCHEMA_VERSION;
    const sql = (table: string) =>
      `INSERT INTO ${table} (data_hall_id, connection_id, definition_json, schema_version) VALUES (?, ?, ?, ?)`;
    db.prepare(sql("applied_layout_definition")).run("h1", connA, "[", v);
    db.prepare(sql("applied_layout_definition")).run("h2", connA, "{}", v);
    db.prepare(sql("applied_topology_definition")).run("h3", connB, "{}", v + 1);

    const layout = storage.loadAppliedDefinitions("layout", decodeDefinition);
    expect(layout.definitions).toEqual([]);
    expect(layout.problems.map((p) => [p.kind, p.dataHall, p.connectionId, p.reason])).toEqual([
      ["stored-layout-definition-unreadable", "h1", connA, "unparsable-json"],
      ["stored-layout-definition-unreadable", "h2", connA, "invalid-content"],
    ]);
    const topology = storage.loadAppliedDefinitions("topology", decodeDefinition);
    expect(topology.problems.map((p) => [p.kind, p.dataHall, p.reason])).toEqual([
      ["stored-topology-definition-unreadable", "h3", "schema-version-mismatch"],
    ]);
    storage.close();
  });

  it("deletes the stored Layout of one Data_Hall only", () => {
    const { db, storage } = openMemory();
    const insert = db.prepare(
      "INSERT INTO stored_layout (data_hall_id, connection_id, layout_json, schema_version) VALUES (?, ?, '{}', 1)",
    );
    insert.run(hallA, connA);
    insert.run(hallB, connA);
    storage.deleteLayout(hallA);
    storage.deleteLayout("conn-x:none" as DataHallId);
    const left = db.prepare("SELECT data_hall_id FROM stored_layout").all();
    expect(left).toEqual([{ data_hall_id: hallB }]);
    storage.close();
  });
});
