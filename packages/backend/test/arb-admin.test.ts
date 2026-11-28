// Sanity checks of the administration arbitraries (administration task 3.6). They check that the
// generated values have the shapes and the edge cases that Properties 5, 6, 8, and 9 rely on, and
// that the saved Cloud_Connections and stored Layouts are accepted by the stores and the admin
// request schema. The properties themselves (tasks 3.7, 3.8, and later) are not here.
import { adminConnectionRequestSchema } from "@rackwalk/contract";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { decrypt, encrypt } from "../src/administration/credential-cipher.js";
import { SavedConnectionStore } from "../src/administration/saved-connection-store.js";
import { SqliteStorage } from "../src/storage/sqlite-storage.js";
import {
  applyTamper,
  arbAdminStoreState,
  arbCreateDeleteSequence,
  arbCredentialValue,
  arbKey,
  arbKeyPair,
  arbSavedConnection,
  arbTamper,
  arbWrongLengthKey,
  dataHallIdsOf,
  deleteTargetOf,
  isWellFormed,
  LONG_CREDENTIAL_LENGTH,
  leakForms,
  SECRET_MARKER,
  sameBytes,
  targetOf,
  uuidSourceOf,
} from "./support/arb/admin.js";

let storages: SqliteStorage[] = [];
afterEach(() => {
  for (const storage of storages) storage.close();
  storages = [];
});

function openStorage(): SqliteStorage {
  const storage = SqliteStorage.open(":memory:");
  storages.push(storage);
  return storage;
}

describe("arbCredentialValue", () => {
  const values = fc.sample(arbCredentialValue(), { numRuns: 500, seed: 3_601 });

  it("gives empty, long, non-ASCII, and ill-formed values", () => {
    expect(values).toContain("");
    expect(values.some((value) => value.length >= LONG_CREDENTIAL_LENGTH)).toBe(true);
    expect(
      values.some((value) => [...value].some((char) => (char.codePointAt(0) ?? 0) > 0x7f)),
    ).toBe(true);
    expect(values.some((value) => !isWellFormed(value))).toBe(true);
  });

  it("gives only well-formed, non-empty values when asked", () => {
    const strict = fc.sample(arbCredentialValue({ wellFormed: true, nonEmpty: true }), {
      numRuns: 300,
      seed: 3_602,
    });
    expect(strict.every((value) => value !== "" && isWellFormed(value))).toBe(true);
  });
});

describe("arbKey, arbKeyPair, arbWrongLengthKey, and arbTamper", () => {
  it("gives 32-byte keys, different wrong keys, and keys of other lengths", () => {
    fc.assert(
      fc.property(arbKey, arbKeyPair, arbWrongLengthKey, (key, pair, wrongLength) => {
        expect(key.byteLength).toBe(32);
        expect(pair.key.byteLength).toBe(32);
        expect(pair.wrongKey.byteLength).toBe(32);
        expect(sameBytes(pair.key, pair.wrongKey)).toBe(false);
        expect(wrongLength.byteLength).not.toBe(32);
      }),
      { numRuns: 100 },
    );
  });

  it("changes the tampered part and leaves the input unchanged", () => {
    fc.assert(
      fc.property(arbCredentialValue(), arbKey, arbTamper, (value, key, tamper) => {
        const result = encrypt(value, key);
        if (!result.ok) throw new Error(result.reason);
        const original = result.encrypted;
        const copy = { ...original, [tamper.part]: new Uint8Array(original[tamper.part]) };
        const tampered = applyTamper(original, tamper);
        expect(sameBytes(tampered[tamper.part], original[tamper.part])).toBe(false);
        expect(sameBytes(original[tamper.part], copy[tamper.part])).toBe(true);
        expect(decrypt(tampered, key).ok).toBe(false);
      }),
      { numRuns: 100 },
    );
  });
});

describe("arbSavedConnection", () => {
  const cases = fc.sample(arbSavedConnection(), { numRuns: 150, seed: 3_603 });

  it("gives every adapter type, with and without Cloud_Sign_In secrets", () => {
    for (const type of ["simulated", "aws", "azure"] as const) {
      expect(cases.some((c) => c.settings.adapterType === type)).toBe(true);
    }
    expect(cases.some((c) => Object.keys(c.secrets.cloudSignIn ?? {}).length > 0)).toBe(true);
    expect(cases.some((c) => c.secrets.cloudSignIn === undefined)).toBe(true);
  });

  it("lists every secret value, each with the marker", () => {
    for (const c of cases) {
      const values = [
        ...Object.values(c.secrets.credentials ?? {}),
        ...Object.values(c.secrets.cloudSignIn ?? {}),
      ];
      expect([...c.secretValues].sort()).toEqual(values.sort());
      expect(c.secretValues.every((value) => value?.startsWith(SECRET_MARKER))).toBe(true);
    }
  });

  it("gives AWS and Azure secrets under the names that the admin request schema accepts", () => {
    for (const c of cases) {
      if (c.settings.adapterType === "simulated") continue;
      const request = {
        adapterType: c.settings.adapterType,
        name: c.settings.name,
        capabilityRemovals: c.settings.capabilityRemovals,
        excludedResourceTypes: c.settings.excludedResourceTypes,
        ...(c.settings.endpoint !== undefined ? { endpoint: c.settings.endpoint } : {}),
        credentials: c.secrets.credentials,
        ...(c.secrets.cloudSignIn !== undefined
          ? {
              cloudSignIn: {
                options: c.settings.cloudSignInOptions,
                credentials: c.secrets.cloudSignIn,
              },
            }
          : {}),
      };
      const parsed = adminConnectionRequestSchema.safeParse(request);
      expect(parsed.error?.issues).toBeUndefined();
    }
  });

  it("saves through the SavedConnectionStore, and the view holds no secret value", () => {
    const storage = openStorage();
    const store = new SavedConnectionStore({ storage, clock: { now: () => 1_000 } });
    const key = new Uint8Array(32).fill(7);
    for (const c of cases.slice(0, 40)) {
      const result = store.save(c.id, c.settings, c.secrets, key);
      if (!result.ok) throw new Error(result.message);
      const json = JSON.stringify(result.saved.view);
      for (const value of c.secretValues) {
        for (const form of leakForms(value)) expect(json.includes(form)).toBe(false);
      }
    }
  });
});

describe("arbCreateDeleteSequence", () => {
  const cases = fc.sample(arbCreateDeleteSequence(), { numRuns: 200, seed: 3_604 });

  it("gives every step kind, configured targets, and draws that repeat used identifiers", () => {
    const steps = cases.flatMap((c) => c.steps);
    for (const kind of ["create", "change", "delete"] as const) {
      expect(steps.some((step) => step.kind === kind)).toBe(true);
    }
    expect(steps.some((step) => step.kind !== "create" && step.target.configured)).toBe(true);
    expect(
      cases.some((c) => c.uuidDraws.some((draw) => c.configuredIds.includes(draw as never))),
    ).toBe(true);
    expect(cases.some((c) => new Set(c.uuidDraws).size < c.uuidDraws.length)).toBe(true);
  });

  it("draws the case's UUIDs in order, then fresh ones", () => {
    const source = uuidSourceOf({ uuidDraws: ["a", "b"] });
    expect([source(), source()]).toEqual(["a", "b"]);
    expect(source()).toMatch(/^[0-9a-f-]{36}$/);
    expect(targetOf({ configured: false, pick: 3 }, [], [])).toBeUndefined();
  });
});

describe("arbAdminStoreState", () => {
  const states = fc.sample(arbAdminStoreState(), { numRuns: 200, seed: 3_605 });

  it("gives distinct Cloud_Connections, the first saved, with definitions of their own Data_Halls", () => {
    for (const state of states) {
      const ids = state.connections.map((connection) => connection.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.length).toBeGreaterThanOrEqual(2);
      expect(deleteTargetOf(state).origin).toBe("saved");
      for (const connection of state.connections) {
        expect(connection.saved?.id ?? connection.id).toBe(connection.id);
        expect(connection.saved !== undefined).toBe(connection.origin === "saved");
        const halls = new Set(dataHallIdsOf(connection));
        for (const layout of connection.storedLayouts) expect(halls.has(layout.id)).toBe(true);
        const named = [
          ...connection.uploadedLayoutDefinitions.map((upload) => upload.definition),
          ...connection.appliedLayoutDefinitions,
          ...connection.uploadedTopologyDefinitions.map((upload) => upload.definition),
          ...connection.appliedTopologyDefinitions,
        ];
        for (const definition of named) {
          expect(definition.connectionId).toBe(connection.id);
          expect(connection.regionNames).toContain(definition.regionName);
        }
        for (const applied of [
          connection.appliedLayoutDefinitions,
          connection.appliedTopologyDefinitions,
        ]) {
          const regions = applied.map((definition) => definition.regionName);
          expect(new Set(regions).size).toBe(regions.length);
        }
      }
    }
  });

  it("shares Region names across Cloud_Connections and includes configured ones", () => {
    expect(
      states.some((state) => {
        const regions = state.connections.flatMap((connection) => connection.regionNames);
        return new Set(regions).size < regions.length;
      }),
    ).toBe(true);
    expect(
      states.some((state) =>
        state.connections.some((connection) => connection.origin === "configured"),
      ),
    ).toBe(true);
  });

  it("gives stored Layouts that the storage saves and loads unchanged", () => {
    const storage = openStorage();
    const state = states.find((s) => s.connections.some((c) => c.storedLayouts.length > 0));
    if (state === undefined) throw new Error("No sampled state holds a stored Layout.");
    const halls = state.connections.flatMap((connection) => connection.storedLayouts);
    for (const hall of halls) storage.saveLayout(hall);
    const loaded = storage.loadLayouts();
    expect(loaded.problems).toEqual([]);
    expect([...loaded.dataHalls].sort((a, b) => a.id.localeCompare(b.id))).toEqual(
      [...halls].sort((a, b) => a.id.localeCompare(b.id)),
    );
  });
});
