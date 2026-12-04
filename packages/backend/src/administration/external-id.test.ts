// The ExternalIdStore (keyless-connections design choice 10; criterion 2.17).
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SqliteStorage } from "../storage/sqlite-storage.js";
import { EXTERNAL_ID_BYTES, EXTERNAL_ID_NAME, ExternalIdStore } from "./external-id.js";

const clock = { now: () => 1_000 };

/** A random source that returns `fill` bytes and counts its draws. */
function source(fill: number): { draws: number[]; randomBytes: (size: number) => Buffer } {
  const draws: number[] = [];
  return {
    draws,
    randomBytes: (size) => {
      draws.push(size);
      return Buffer.alloc(size, fill);
    },
  };
}

describe("ExternalIdStore", () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "rackwalk-external-id-"));
    file = join(dir, "rackwalk.sqlite");
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("generates 32 random bytes as base64url at the first read and stores them", () => {
    const storage = SqliteStorage.open(":memory:");
    const random = source(7);
    const store = new ExternalIdStore({ storage, clock, randomBytes: random.randomBytes });
    expect(storage.loadDeploymentValue(EXTERNAL_ID_NAME)).toBeUndefined();

    const value = store.get();
    expect(value).toBe(Buffer.alloc(32, 7).toString("base64url"));
    expect(value).toHaveLength(43);
    expect(value).toMatch(/^[\w+=,.@:/-]+$/);
    expect(random.draws).toEqual([EXTERNAL_ID_BYTES]);
    expect(storage.loadDeploymentValue(EXTERNAL_ID_NAME)).toBe(value);
    storage.close();
  });

  it("returns the same value at later reads and after a restart over the same file", () => {
    const first = SqliteStorage.open(file);
    const random = source(1);
    const store = new ExternalIdStore({ storage: first, clock, randomBytes: random.randomBytes });
    const value = store.get();
    expect(store.get()).toBe(value);
    expect(store.get()).toBe(value);
    expect(random.draws).toHaveLength(1);
    first.close();

    const reopened = SqliteStorage.open(file);
    const restarted = new ExternalIdStore({
      storage: reopened,
      clock,
      randomBytes: source(2).randomBytes,
    });
    expect(restarted.get()).toBe(value);
    reopened.close();
  });

  it("gives one value to two concurrent first reads", async () => {
    const a = SqliteStorage.open(file);
    const b = SqliteStorage.open(file);
    const storeA = new ExternalIdStore({ storage: a, clock, randomBytes: source(3).randomBytes });
    const storeB = new ExternalIdStore({ storage: b, clock, randomBytes: source(4).randomBytes });

    const [fromA, fromB] = await Promise.all([
      Promise.resolve().then(() => storeA.get()),
      Promise.resolve().then(() => storeB.get()),
    ]);
    expect(fromB).toBe(fromA);
    expect(a.loadDeploymentValue(EXTERNAL_ID_NAME)).toBe(fromA);
    a.close();
    b.close();
  });

  it("keeps the first value when another store wrote one between its load and its insert", () => {
    const storage = SqliteStorage.open(":memory:");
    const raced = {
      loadDeploymentValue: () => undefined,
      ensureDeploymentValue: (name: string, value: string, now: number) => {
        storage.ensureDeploymentValue(name, "written-first", now);
        return storage.ensureDeploymentValue(name, value, now);
      },
    };
    const store = new ExternalIdStore({
      storage: raced,
      clock,
      randomBytes: source(5).randomBytes,
    });
    expect(store.get()).toBe("written-first");
    storage.close();
  });
});
