// The `deployment_value` table (keyless-connections design choice 10; criterion 2.17): a value is
// written once under its name and every later call returns the first value, across reopening the
// same database file.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SqliteStorage } from "./sqlite-storage.js";

describe("SqliteStorage deployment values", () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "rackwalk-deployment-value-"));
    file = join(dir, "rackwalk.sqlite");
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("creates the table when it opens, and an unknown name loads as undefined", () => {
    const db = new Database(":memory:");
    const storage = new SqliteStorage(db);
    const columns = db.prepare("PRAGMA table_info(deployment_value)").all() as { name: string }[];
    expect(columns.map(({ name }) => name)).toEqual(["name", "value", "created_at"]);
    expect(storage.loadDeploymentValue("aws-external-id")).toBeUndefined();
    storage.close();
  });

  it("returns the first value at a second ensureDeploymentValue and keeps its time", () => {
    const db = new Database(":memory:");
    const storage = new SqliteStorage(db);
    expect(storage.ensureDeploymentValue("aws-external-id", "first", 1_000)).toBe("first");
    expect(storage.ensureDeploymentValue("aws-external-id", "second", 2_000)).toBe("first");
    expect(storage.loadDeploymentValue("aws-external-id")).toBe("first");
    expect(storage.ensureDeploymentValue("other", "x", 3_000)).toBe("x");
    expect(
      db.prepare("SELECT name, value, created_at FROM deployment_value ORDER BY name").all(),
    ).toEqual([
      { name: "aws-external-id", value: "first", created_at: 1_000 },
      { name: "other", value: "x", created_at: 3_000 },
    ]);
    storage.close();
  });

  it("keeps the table and its value when the same file is reopened", () => {
    const first = SqliteStorage.open(file);
    expect(first.ensureDeploymentValue("aws-external-id", "kept", 1_000)).toBe("kept");
    first.close();

    const reopened = SqliteStorage.open(file);
    expect(reopened.loadDeploymentValue("aws-external-id")).toBe("kept");
    expect(reopened.ensureDeploymentValue("aws-external-id", "replacement", 2_000)).toBe("kept");
    reopened.close();
  });

  it("gives one value to two storages over the same file", () => {
    const a = SqliteStorage.open(file);
    const b = SqliteStorage.open(file);
    expect(a.ensureDeploymentValue("aws-external-id", "from-a", 1_000)).toBe("from-a");
    expect(b.ensureDeploymentValue("aws-external-id", "from-b", 1_001)).toBe("from-a");
    a.close();
    b.close();
  });
});
