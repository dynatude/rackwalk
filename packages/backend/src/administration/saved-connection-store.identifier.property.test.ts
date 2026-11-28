// Feature: administration, Property 8: Every Cloud_Connection identifier is fresh and stable.
// For all sequences of creates and deletes, the identifier of each created Cloud_Connection differs
// from every identifier that any Cloud_Connection (saved, deleted, or defined in the
// Backend_Configuration) has ever held, and a change of a saved Cloud_Connection keeps its
// identifier.
//
// **Validates: Requirements 1.17**
//
// Each run opens a SavedConnectionStore over an in-memory SQLite `Storage` and records the case's
// Backend_Configuration identifiers as used, as the backend does at startup. The allocator draws the
// case's UUIDs first (`uuidSourceOf`), which repeat each other and the Backend_Configuration
// identifiers, so a draw often hits an identifier that is used, saved, or deleted. The steps run as
// administration runs them: a create allocates an identifier and saves the draft under it; a change
// saves the target's settings with a new name, and at times a new credential value, under the
// target's identifier; a delete removes the target. A change or delete that names a
// Backend_Configuration Cloud_Connection is rejected by administration (Req 1.8) and so does not
// reach the store; one that names no saved Cloud_Connection is skipped.
import type { ConnectionId } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbCreateDeleteSequence,
  type CreateDeleteCase,
  changeOf,
  targetOf,
  uuidSourceOf,
} from "../../test/support/arb/admin.js";
import { SqliteStorage } from "../storage/sqlite-storage.js";
import { SavedConnectionStore } from "./saved-connection-store.js";

const KEY = new Uint8Array(32).fill(0x5a);

function savedIdsOf(store: SavedConnectionStore): ConnectionId[] {
  return store.load().connections.map((saved) => saved.connection.id);
}

function runCase(c: CreateDeleteCase): void {
  const storage = SqliteStorage.open(":memory:");
  try {
    const store = new SavedConnectionStore({
      storage,
      clock: { now: () => 1_000 },
      randomUuid: uuidSourceOf(c),
    });
    store.recordUsed(c.configuredIds);

    // Every identifier that a Cloud_Connection has held so far, and the saved ones in create order.
    const everHeld = new Set<ConnectionId>(c.configuredIds);
    const created: ConnectionId[] = [];
    let saved: ConnectionId[] = [];

    for (const step of c.steps) {
      if (step.kind === "create") {
        const id = store.allocateId();
        expect(everHeld.has(id)).toBe(false);
        expect(store.isUsed(id)).toBe(true);
        const result = store.save(id, step.draft.settings, step.draft.secrets, KEY);
        if (!result.ok) throw new Error(result.message);
        expect(result.saved.connection.id).toBe(id);
        everHeld.add(id);
        created.push(id);
        saved.push(id);
        continue;
      }
      if (step.target.configured) continue;
      const id = targetOf(step.target, saved, c.configuredIds);
      if (id === undefined) continue;

      if (step.kind === "change") {
        const before = store.get(id);
        if (before === undefined) throw new Error(`Saved Cloud_Connection ${id} is not loaded.`);
        const { settings, secrets } = changeOf(step, before.view);
        const result = store.save(id, settings, secrets, KEY);
        if (!result.ok) throw new Error(result.message);
        expect(result.saved.connection.id).toBe(id);
        expect(result.saved.view.id).toBe(id);
        const after = store.get(id);
        expect(after?.view.name).toBe(step.name);
        expect(after?.view.credentialNames).toEqual(before.view.credentialNames);
      } else {
        store.delete(id);
        saved = saved.filter((savedId) => savedId !== id);
        expect(store.get(id)).toBeUndefined();
      }
      // Changes and deletes keep every other saved Cloud_Connection under its identifier.
      expect([...savedIdsOf(store)].sort()).toEqual([...saved].sort());
    }

    expect(new Set(created).size).toBe(created.length);
    for (const id of everHeld) expect(store.isUsed(id)).toBe(true);
    expect([...savedIdsOf(store)].sort()).toEqual([...saved].sort());
  } finally {
    storage.close();
  }
}

describe("SavedConnectionStore identifiers (Property 8)", () => {
  it("gives every created Cloud_Connection a fresh identifier and keeps it through changes", () => {
    fc.assert(fc.property(arbCreateDeleteSequence(), runCase), { numRuns: 100 });
  });
});
