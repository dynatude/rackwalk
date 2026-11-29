// Feature: vm-operations, Property 14: Active Operations persist
// For any Operation record, `saveActiveOperation` then `loadActiveOperations` returns an equal
// record, and after any sequence of saves and deletes, `loadActiveOperations` returns exactly the
// records saved and not deleted since.
//
// **Validates: Requirements 5.24**
//
// (tasks.md, task 6.7; design.md, Testing Strategy: Property 14 runs against an in-memory SQLite
// database through `sqlite-storage.ts`.) Every case opens its own `SqliteStorage` over a new
// in-memory database and closes it at the end.
//
// 1. Round trip: a single record of `arbOperationRecord` loads back equal by `toStrictEqual`.
// 2. Sequences: after every step of `arbOperationStorageSteps`, the load equals a model map of the
//    last record saved per identifier minus the deleted ones, in identifier order (the storage
//    orders by id; the identifiers are UUIDs, so SQLite's byte order and JavaScript's code-unit
//    order agree). At the end a second `SqliteStorage` over the same database loads the same
//    records, as the Operation_Service does after a restart (Req 5.25).
//
// Property 14 concerns the storage only; the reload in `OperationService.start` is not part of it.
// Rows that are unreadable are covered by the example tests in `sqlite-storage.operations.test.ts`.
import type { OperationId } from "@rackwalk/contract";
import Database from "better-sqlite3";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbOperationRecord,
  arbOperationStorageSteps,
} from "../../test/support/arb/operation-records.js";
import { SqliteStorage } from "./sqlite-storage.js";
import type { OperationRecord } from "./storage.js";

const NUM_RUNS = 200;

function byId(records: Iterable<OperationRecord>): OperationRecord[] {
  return [...records].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

describe("Feature: vm-operations, Property 14: Active Operations persist", () => {
  it("loads a saved record back equal", () => {
    fc.assert(
      fc.property(
        fc.uuid().chain((id) => arbOperationRecord(id as OperationId)),
        (record) => {
          const storage = new SqliteStorage(new Database(":memory:"));
          try {
            storage.saveActiveOperation(record);
            expect(storage.loadActiveOperations()).toStrictEqual([record]);
          } finally {
            storage.close();
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("loads exactly the records saved and not deleted since, also after a reopen", () => {
    fc.assert(
      fc.property(arbOperationStorageSteps(), (steps) => {
        const db = new Database(":memory:");
        const storage = new SqliteStorage(db);
        const model = new Map<OperationId, OperationRecord>();
        try {
          for (const step of steps) {
            if (step.kind === "save") {
              storage.saveActiveOperation(step.record);
              model.set(step.record.id, step.record);
            } else {
              storage.deleteActiveOperation(step.id);
              model.delete(step.id);
            }
            expect(storage.loadActiveOperations()).toStrictEqual(byId(model.values()));
          }
          const reopened = new SqliteStorage(db);
          expect(reopened.loadActiveOperations()).toStrictEqual(byId(model.values()));
        } finally {
          storage.close();
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
