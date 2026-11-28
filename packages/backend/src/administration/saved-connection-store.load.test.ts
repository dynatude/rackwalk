import { randomBytes } from "node:crypto";
import type { ConnectionId, SecretReference, SimSettings } from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import { SecretValue } from "../config/secrets.js";
import { SqliteStorage } from "../storage/sqlite-storage.js";
import { type SavedConnectionSettings, SavedConnectionStore } from "./saved-connection-store.js";
import { SavedSecretResolver } from "./saved-secret-resolver.js";

const KEY = new Uint8Array(randomBytes(32));
const KEY_REFERENCE: SecretReference = { env: "RACKWALK_CREDENTIAL_KEY" };

const SIM: SimSettings = {
  regionCount: 1,
  availabilityZonesPerRegion: 2,
  hostsPerAvailabilityZone: 3,
  vmsPerAvailabilityZone: 4,
  extensionCounts: {},
};

const AWS: SavedConnectionSettings = {
  name: "Production AWS",
  adapterType: "aws",
  capabilityRemovals: [],
  excludedResourceTypes: ["AWS::EC2::Volume"],
  cloudSignInOptions: { region: "eu-west-1" },
};

let storages: SqliteStorage[] = [];
afterEach(() => {
  for (const storage of storages) storage.close();
  storages = [];
});

function open(randomUuid?: () => string): { storage: SqliteStorage; store: SavedConnectionStore } {
  const storage = SqliteStorage.open(":memory:");
  storages.push(storage);
  const store = new SavedConnectionStore({
    storage,
    clock: { now: () => 1_000 },
    ...(randomUuid !== undefined ? { randomUuid } : {}),
  });
  return { storage, store };
}

function resolverOver(storage: SqliteStorage): SavedSecretResolver {
  return new SavedSecretResolver({
    base: {
      resolve: async () => ({
        ok: true,
        value: new SecretValue(Buffer.from(KEY).toString("base64")),
      }),
    },
    storage,
    credentialKey: KEY_REFERENCE,
  });
}

describe("SavedConnectionStore", () => {
  it("gives back a CloudConnection whose saved references resolve to the saved values", async () => {
    const { storage, store } = open();
    const id = store.allocateId();
    const result = store.save(
      id,
      AWS,
      {
        credentials: {
          accessKeyId: "AKIA-ü-1",
          secretAccessKey: "s3cr3t",
          sessionToken: undefined,
        },
        cloudSignIn: { clientSecret: "client-secret" },
      },
      KEY,
    );
    expect(result.ok).toBe(true);

    const [saved] = store.load().connections;
    expect(saved?.connection).toMatchObject({
      id,
      name: "Production AWS",
      adapterType: "aws",
      excludedResourceTypes: ["AWS::EC2::Volume"],
      cloudSignIn: { options: { region: "eu-west-1" } },
    });
    expect(Object.keys(saved?.connection.credentials ?? {}).sort()).toEqual([
      "accessKeyId",
      "secretAccessKey",
    ]);
    for (const reference of Object.values(saved?.connection.credentials ?? {})) {
      expect(reference.saved).toBeDefined();
    }
    expect(saved?.view).toMatchObject({
      credentialNames: ["accessKeyId", "secretAccessKey"],
      cloudSignIn: { options: { region: "eu-west-1" }, secretNames: ["clientSecret"] },
      definedInConfiguration: false,
    });
    expect(JSON.stringify(saved?.view)).not.toContain("s3cr3t");

    const resolver = resolverOver(storage);
    const credentials = await resolver.resolveAll(saved?.connection.credentials ?? {});
    expect(credentials.ok).toBe(true);
    if (credentials.ok) {
      expect(credentials.values.accessKeyId?.reveal()).toBe("AKIA-ü-1");
      expect(credentials.values.secretAccessKey?.reveal()).toBe("s3cr3t");
    }
    const signIn = await resolver.resolveAll(saved?.connection.cloudSignIn?.credentials ?? {});
    expect(signIn.ok && signIn.values.clientSecret?.reveal()).toBe("client-secret");
  });

  it("keeps the stored ciphertext of a secret that a change does not give", async () => {
    const { storage, store } = open();
    const id = store.allocateId();
    store.save(id, AWS, { credentials: { accessKeyId: "a", secretAccessKey: "b" } }, KEY);
    const changed = store.save(
      id,
      { ...AWS, name: "Renamed" },
      { credentials: { accessKeyId: "c" } },
      KEY,
    );
    expect(changed.ok && changed.saved.connection.name).toBe("Renamed");

    const saved = store.get(id);
    const credentials = await resolverOver(storage).resolveAll(saved?.connection.credentials ?? {});
    expect(credentials.ok).toBe(true);
    if (credentials.ok) {
      expect(credentials.values.accessKeyId?.reveal()).toBe("c");
      expect(credentials.values.secretAccessKey?.reveal()).toBe("b");
    }
  });

  it("writes nothing when a secret is given without a 32-byte key", () => {
    const { store } = open();
    const id = store.allocateId();
    expect(store.save(id, AWS, { credentials: { accessKeyId: "a" } })).toMatchObject({
      ok: false,
      reason: "no-key",
    });
    expect(
      store.save(id, AWS, { credentials: { accessKeyId: "a" } }, new Uint8Array(16)),
    ).toMatchObject({
      ok: false,
      reason: "key-length",
    });
    expect(store.save(id, { ...AWS, adapterType: "simulated" }, {})).toMatchObject({
      ok: false,
      reason: "sim-settings",
    });
    expect(store.load().connections).toEqual([]);
  });

  it("saves a simulated Cloud_Connection without secrets and without a key", () => {
    const { store } = open();
    const id = store.allocateId();
    const settings: SavedConnectionSettings = {
      name: "Demo",
      adapterType: "simulated",
      simSettings: SIM,
      capabilityRemovals: [],
      excludedResourceTypes: [],
    };
    expect(store.save(id, settings, {}).ok).toBe(true);
    const saved = store.get(id);
    expect(saved?.connection.simSettings).toEqual(SIM);
    expect(saved?.connection.cloudSignIn).toBeUndefined();
    expect(saved?.view.cloudSignIn).toBeUndefined();
  });

  it("never allocates an identifier that was used, even after a delete", () => {
    const draws = ["config-id", "first", "first", "second"];
    const { store } = open(() => draws.shift() ?? "exhausted");
    store.recordUsed(["config-id" as ConnectionId]);
    store.recordUsed(["config-id" as ConnectionId]);

    const first = store.allocateId();
    expect(first).toBe("first");
    store.save(first, AWS, {});
    store.delete(first);
    expect(store.get(first)).toBeUndefined();
    expect(store.isUsed(first)).toBe(true);

    expect(store.allocateId()).toBe("second");
  });

  it("allocates version-4 UUIDs by default", () => {
    const { store } = open();
    expect(store.allocateId()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});
