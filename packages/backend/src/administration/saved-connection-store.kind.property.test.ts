// Property 10: Connection_Kind of stored rows (keyless-connections design.md; tasks.md, task 5.5).
//
// **Validates: Requirements 3.5, 3.12**
//
// - A `saved_connection` document written before the fix has no `connectionKind`. The store reads
//   an AWS or Azure one as `stored-key` and a simulated one with no Connection_Kind, and every
//   other field reads as it would have read before.
// - For any saved Cloud_Connection of any Connection_Kind, save then load (through a new store over
//   the same storage, as after a restart) gives back the same Connection_Kind and settings, and the
//   stored document holds the Connection_Kind of an AWS or Azure one and none for a simulated one.
import { randomBytes } from "node:crypto";
import type { ConnectionKind } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbSavedConnection, type SavedConnectionCase } from "../../test/support/arb/admin.js";
import { arbConnectionKind } from "../../test/support/arb/keyless.js";
import { SqliteStorage } from "../storage/sqlite-storage.js";
import { type SavedConnectionSettings, SavedConnectionStore } from "./saved-connection-store.js";

const KEY = new Uint8Array(randomBytes(32));
const NOW = 1_700_000_000_000;

/** A saved Cloud_Connection with the options that keyless connections add, and a Connection_Kind. */
interface KindCase extends SavedConnectionCase {
  readonly connectionKind: ConnectionKind | undefined;
}

const arbKindCase: fc.Arbitrary<KindCase> = fc
  .record({
    saved: arbSavedConnection(),
    connectionKind: fc.option(arbConnectionKind, { nil: undefined }),
    activityInterval: fc.option(fc.integer({ min: 0, max: 3_600_000 }), { nil: undefined }),
    roleName: fc.option(fc.constantFrom("RackwalkReadOnly", "ReadOnly", "role.with+chars=@,-_"), {
      nil: undefined,
    }),
    subscriptionId: fc.option(fc.uuid({ version: 4 }), { nil: undefined }),
  })
  .map(({ saved, connectionKind, activityInterval, roleName, subscriptionId }) => {
    const { adapterType } = saved.settings;
    // The Cloud_Sign_In options that design choice 3 keeps: `roleName` (AWS), `subscriptionId` (Azure).
    const extra =
      adapterType === "aws" && roleName !== undefined
        ? { roleName }
        : adapterType === "azure" && subscriptionId !== undefined
          ? { subscriptionId }
          : undefined;
    const settings: SavedConnectionSettings = {
      ...saved.settings,
      ...(adapterType !== "simulated" && activityInterval !== undefined
        ? { activityInterval }
        : {}),
      ...(extra !== undefined
        ? { cloudSignInOptions: { ...saved.settings.cloudSignInOptions, ...extra } }
        : {}),
      ...(connectionKind !== undefined ? { connectionKind } : {}),
    };
    return { ...saved, settings, connectionKind };
  });

/** The Connection_Kind that a load gives back for the settings. */
function expectedKind(settings: SavedConnectionSettings): ConnectionKind | undefined {
  return settings.adapterType === "simulated"
    ? undefined
    : (settings.connectionKind ?? "stored-key");
}

/** The stored documents as JSON, without decoding. */
function rawDocuments(storage: SqliteStorage): Record<string, unknown>[] {
  return storage
    .loadSavedConnections((json) => json as Record<string, unknown>)
    .connections.map((record) => record.connection);
}

function withStorage(run: (storage: SqliteStorage) => void): void {
  const storage = SqliteStorage.open(":memory:");
  try {
    run(storage);
  } finally {
    storage.close();
  }
}

describe("Property 10: Connection_Kind of stored rows", () => {
  it("reads a document written before the fix as stored-key (AWS, Azure) or with none (simulated)", () => {
    fc.assert(
      fc.property(arbKindCase, (c) => {
        withStorage((storage) => {
          const store = new SavedConnectionStore({ storage, clock: { now: () => NOW } });
          const { connectionKind: _ignored, ...preFix } = c.settings;
          // What this build makes of the row once it holds the Connection_Kind it reads as.
          const kind = expectedKind(preFix);
          const expected = store.save(
            c.id,
            { ...preFix, ...(kind !== undefined ? { connectionKind: kind } : {}) },
            c.secrets,
            KEY,
          );
          expect(expected.ok).toBe(true);
          if (!expected.ok) return;

          // Rewrite the row as a build before the fix wrote it: the same document, no Connection_Kind.
          const [stored] = rawDocuments(storage);
          expect(stored).toBeDefined();
          const { connectionKind: _written, ...oldDocument } = stored ?? {};
          storage.saveConnection(c.id, oldDocument, NOW);
          expect(rawDocuments(storage)[0]).not.toHaveProperty("connectionKind");

          const loaded = new SavedConnectionStore({ storage, clock: { now: () => NOW } }).load();
          expect(loaded.problems).toEqual([]);
          expect(loaded.connections).toHaveLength(1);
          const [saved] = loaded.connections;
          expect(saved?.connection.connectionKind).toBe(kind);
          expect(saved?.view.connectionKind).toBe(kind);
          // Every other field is unchanged.
          expect(saved).toEqual(expected.saved);
        });
      }),
      { numRuns: 100 },
    );
  });

  it("gives back the same Connection_Kind and settings after save and load", () => {
    fc.assert(
      fc.property(arbKindCase, (c) => {
        withStorage((storage) => {
          const store = new SavedConnectionStore({ storage, clock: { now: () => NOW } });
          const result = store.save(c.id, c.settings, c.secrets, KEY);
          expect(result.ok).toBe(true);
          if (!result.ok) return;

          const kind = expectedKind(c.settings);
          const [document] = rawDocuments(storage);
          if (kind === undefined) expect(document).not.toHaveProperty("connectionKind");
          else expect(document?.connectionKind).toBe(kind);

          const loaded = new SavedConnectionStore({ storage, clock: { now: () => NOW } }).load();
          expect(loaded.problems).toEqual([]);
          const [saved] = loaded.connections;
          expect(saved).toEqual(result.saved);

          const { settings } = c;
          const connection = saved?.connection;
          expect(connection?.connectionKind).toBe(kind);
          expect(saved?.view.connectionKind).toBe(kind);
          expect(connection?.id).toBe(c.id);
          expect(connection?.name).toBe(settings.name);
          expect(connection?.adapterType).toBe(settings.adapterType);
          expect(connection?.endpoint).toBe(settings.endpoint);
          expect(connection?.capabilityRemovals).toEqual(settings.capabilityRemovals);
          expect(connection?.excludedResourceTypes).toEqual(settings.excludedResourceTypes);
          expect(connection?.simSettings).toEqual(settings.simSettings);
          if (settings.adapterType !== "simulated") {
            expect(connection?.activityInterval).toBe(settings.activityInterval);
          }
          if (settings.cloudSignInOptions !== undefined) {
            expect(connection?.cloudSignIn?.options).toEqual(settings.cloudSignInOptions);
          }
          expect(Object.keys(connection?.credentials ?? {}).sort()).toEqual(
            Object.keys(c.secrets.credentials ?? {}).sort(),
          );
        });
      }),
      { numRuns: 100 },
    );
  });
});
