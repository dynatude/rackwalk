import { randomBytes } from "node:crypto";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { SqliteStorage } from "../storage/sqlite-storage.js";
import { type SavedConnectionSettings, SavedConnectionStore } from "./saved-connection-store.js";

const KEY = new Uint8Array(randomBytes(32));

const AWS: SavedConnectionSettings = {
  name: "Production AWS",
  adapterType: "aws",
  capabilityRemovals: [],
  excludedResourceTypes: [],
  cloudSignInOptions: { region: "eu-west-1" },
};

const ACCESS_KEY = "clear-access-key-AKIA123";
const SECRET_KEY = "clear-secret-key-ü-wJalr";
const SIGN_IN_SECRET = "clear-sign-in-secret-42";

let open: { db: Database.Database; storage: SqliteStorage }[] = [];
afterEach(() => {
  for (const { storage } of open) storage.close();
  open = [];
});

function setup(): { db: Database.Database; storage: SqliteStorage; store: SavedConnectionStore } {
  const db = new Database(":memory:");
  const storage = new SqliteStorage(db);
  open.push({ db, storage });
  return { db, storage, store: new SavedConnectionStore({ storage, clock: { now: () => 1_000 } }) };
}

/** Every value of every column of every table, text as it is and blobs read as UTF-8. */
function everyStoredValue(db: Database.Database): string[] {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as { name: string }[];
  const values: string[] = [];
  for (const { name } of tables) {
    for (const row of db.prepare(`SELECT * FROM "${name}"`).all() as Record<string, unknown>[]) {
      for (const value of Object.values(row)) {
        if (Buffer.isBuffer(value)) values.push(value.toString("utf8"), value.toString("latin1"));
        else values.push(String(value));
      }
    }
  }
  return values;
}

describe("SavedConnectionStore storage", () => {
  it("stores no credential or Cloud_Sign_In secret in clear in any column", () => {
    const { db, store } = setup();
    const id = store.allocateId();
    const result = store.save(
      id,
      AWS,
      {
        credentials: { accessKeyId: ACCESS_KEY, secretAccessKey: SECRET_KEY },
        cloudSignIn: { clientSecret: SIGN_IN_SECRET },
      },
      KEY,
    );
    expect(result.ok).toBe(true);

    const values = everyStoredValue(db);
    expect(values.length).toBeGreaterThan(0);
    for (const secret of [ACCESS_KEY, SECRET_KEY, SIGN_IN_SECRET]) {
      for (const value of values) expect(value).not.toContain(secret);
    }
    // The ciphertexts are stored, one per secret.
    const count = db.prepare("SELECT COUNT(*) AS n FROM saved_credential").get() as { n: number };
    expect(count.n).toBe(3);
  });

  it("keeps the stored ciphertext of a credential that a change does not give", () => {
    const { storage, store } = setup();
    const id = store.allocateId();
    store.save(
      id,
      AWS,
      { credentials: { accessKeyId: ACCESS_KEY, secretAccessKey: SECRET_KEY } },
      KEY,
    );
    const before = storage.loadCredential(id, "credential", "secretAccessKey");
    const accessBefore = storage.loadCredential(id, "credential", "accessKeyId");
    expect(before).toBeDefined();

    const changed = store.save(
      id,
      { ...AWS, name: "Renamed" },
      { credentials: { accessKeyId: "new-access-key" } },
      KEY,
    );
    expect(changed.ok).toBe(true);

    const after = storage.loadCredential(id, "credential", "secretAccessKey");
    expect(after && Buffer.from(after.ciphertext)).toEqual(
      before && Buffer.from(before.ciphertext),
    );
    expect(after && Buffer.from(after.iv)).toEqual(before && Buffer.from(before.iv));
    expect(after && Buffer.from(after.tag)).toEqual(before && Buffer.from(before.tag));

    const accessAfter = storage.loadCredential(id, "credential", "accessKeyId");
    expect(accessAfter && Buffer.from(accessAfter.ciphertext)).not.toEqual(
      accessBefore && Buffer.from(accessBefore.ciphertext),
    );
    expect(store.get(id)?.connection.name).toBe("Renamed");
  });
});
describe("SavedConnectionStore Connection_Kind (keyless-connections design choice 3)", () => {
  it("reads an AWS row written before the fix as stored-key and a simulated row with none", () => {
    const { storage, store } = setup();
    const awsId = store.allocateId();
    const simId = store.allocateId();
    storage.saveConnection(
      awsId,
      { name: "Old AWS", adapterType: "aws", capabilityRemovals: [], excludedResourceTypes: [] },
      1,
    );
    storage.saveConnection(
      simId,
      {
        name: "Old sim",
        adapterType: "simulated",
        capabilityRemovals: [],
        excludedResourceTypes: [],
        simSettings: {
          regionCount: 1,
          availabilityZonesPerRegion: 1,
          hostsPerAvailabilityZone: 1,
          vmsPerAvailabilityZone: 1,
          extensionCounts: {},
        },
      },
      1,
    );
    const aws = store.get(awsId);
    const sim = store.get(simId);
    expect(aws?.connection.connectionKind).toBe("stored-key");
    expect(aws?.view.connectionKind).toBe("stored-key");
    expect(sim?.connection).not.toHaveProperty("connectionKind");
    expect(sim?.view).not.toHaveProperty("connectionKind");
  });

  it("writes the Connection_Kind and keeps roleName and subscriptionId on save", () => {
    const { store } = setup();
    const awsId = store.allocateId();
    const azureId = store.allocateId();
    store.save(
      awsId,
      {
        ...AWS,
        connectionKind: "quick-connect",
        cloudSignInOptions: { region: "eu-west-1", accountId: "123456789012", roleName: "Reader" },
      },
      {},
    );
    store.save(
      azureId,
      {
        name: "Azure",
        adapterType: "azure",
        capabilityRemovals: [],
        excludedResourceTypes: [],
        connectionKind: "always-on",
        cloudSignInOptions: { tenantId: "t", subscriptionId: "s" },
      },
      {},
    );
    const aws = store.get(awsId);
    const azure = store.get(azureId);
    expect(aws?.connection.connectionKind).toBe("quick-connect");
    expect(aws?.connection.cloudSignIn?.options.roleName).toBe("Reader");
    expect(azure?.view.connectionKind).toBe("always-on");
    expect(azure?.view.cloudSignIn?.options.subscriptionId).toBe("s");
  });
});
