import type {
  ComponentKey,
  ConnectionId,
  DataHallId,
  EntityKey,
  KindName,
  OperationId,
  OperationName,
} from "@rackwalk/contract";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import type { SessionKey, UserId } from "../auth/session-store.js";
import { readActiveOperationRow, SqliteStorage } from "./sqlite-storage.js";
import type { OperationRecord } from "./storage.js";

const connA = "conn-a" as ConnectionId;
const connB = "conn-b" as ConnectionId;

function record(id: string, overrides: Partial<OperationRecord> = {}): OperationRecord {
  return {
    id: id as OperationId,
    operation: "Power_Off" as OperationName,
    target: {
      key: "conn-a:vm:i-1" as EntityKey,
      kind: "VM" as KindName,
      name: "web-1",
      connectionId: connA,
      dataHall: "conn-a:eu-west-1" as DataHallId,
    },
    status: "Submitted",
    submittedAt: 1_000,
    sessionKey: "session-a" as SessionKey,
    userId: '["https://idp","alice"]' as UserId,
    submittedBy: "Alice",
    expected: "Stopped",
    selfLoop: false,
    ...overrides,
  };
}

function openMemory(): { db: Database.Database; storage: SqliteStorage } {
  const db = new Database(":memory:");
  return { db, storage: new SqliteStorage(db) };
}

describe("SqliteStorage active_operations", () => {
  it("creates the table when it opens, and a reopen keeps its rows", () => {
    const { db, storage } = openMemory();
    const columns = (
      db.prepare("SELECT name FROM pragma_table_info('active_operations')").all() as {
        name: string;
      }[]
    ).map(({ name }) => name);
    expect(columns).toEqual(["id", "connection_id", "record_json"]);

    const saved = record("op-1");
    storage.saveActiveOperation(saved);
    const reopened = new SqliteStorage(db);
    expect(reopened.loadActiveOperations()).toEqual([saved]);
    reopened.close();
  });

  it("returns an equal record, with optional fields and a Component target, ordered by id", () => {
    const { storage } = openMemory();
    const inProgress = record("op-2", {
      operation: "Disconnect_Interface" as OperationName,
      target: {
        key: "conn-b:vif:eni-1" as ComponentKey,
        kind: "Virtual_Interface" as KindName,
        name: "eth0",
        entityName: "web-1",
        connectionId: connB,
        dataHall: "conn-b:westeurope" as DataHallId,
      },
      status: "In_Progress",
      requestId: "req-7",
      inProgressSince: 2_000,
      expected: "Disconnected",
    });
    storage.saveActiveOperation(inProgress);
    storage.saveActiveOperation(record("op-1"));
    expect(storage.loadActiveOperations()).toEqual([record("op-1"), inProgress]);
    storage.close();
  });

  it("replaces the row of an identifier on save and removes it on delete", () => {
    const { db, storage } = openMemory();
    storage.saveActiveOperation(record("op-1"));
    const updated = record("op-1", { status: "In_Progress", inProgressSince: 1_500 });
    storage.saveActiveOperation(updated);
    expect(storage.loadActiveOperations()).toEqual([updated]);
    expect(db.prepare("SELECT id, connection_id FROM active_operations").all()).toEqual([
      { id: "op-1", connection_id: connA },
    ]);

    storage.deleteActiveOperation("op-1" as OperationId);
    storage.deleteActiveOperation("op-unknown" as OperationId);
    expect(storage.loadActiveOperations()).toEqual([]);
    storage.close();
  });

  it("leaves out rows that do not parse, are not objects, or name another identifier", () => {
    const { db, storage } = openMemory();
    storage.saveActiveOperation(record("op-good"));
    const insert = db.prepare(
      "INSERT INTO active_operations (id, connection_id, record_json) VALUES (?, ?, ?)",
    );
    insert.run("op-bad-json", connA, "{not json");
    insert.run("op-array", connA, "[]");
    insert.run("op-other", connA, JSON.stringify(record("op-elsewhere")));
    expect(storage.loadActiveOperations()).toEqual([record("op-good")]);
    expect(
      readActiveOperationRow({ id: "op-null", connection_id: connA, record_json: "null" }),
    ).toBeUndefined();
    storage.close();
  });
});
