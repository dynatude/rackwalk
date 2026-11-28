// Property 18 of the administration design: Administrator records surface every recorded problem.
import type { ConnectionId } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbRecordedProblems,
  type ConnectionProblems,
  CREDENTIAL_MARKER,
  recordSourcesOf,
} from "../../test/support/arb/recorded-problems.js";
import { type AdministratorRecord, collectRecords } from "./records.js";

/** The records of one Cloud_Connection that the components hold, from every source. */
function expectedRecords(connection: ConnectionProblems, listed: boolean): AdministratorRecord[] {
  const stored = connection.storedLayout.map(
    (problem): AdministratorRecord => ({ source: "stored-layout", problem }),
  );
  if (!listed) {
    return stored;
  }
  return [
    ...connection.inventory.map(
      (problem): AdministratorRecord => ({ source: "inventory", problem }),
    ),
    ...(connection.state?.health.unmatched ?? []).map(
      (problem): AdministratorRecord => ({ source: "health", problem }),
    ),
    ...(connection.state?.problems.layout ?? []).map(
      (problem): AdministratorRecord => ({ source: "layout", problem }),
    ),
    ...stored,
    ...connection.stateSync.map(
      (problem): AdministratorRecord => ({ source: "state-sync", problem }),
    ),
  ];
}

/** Records as a multiset: each record's JSON, sorted. */
function multiset(records: readonly AdministratorRecord[]): string[] {
  return records.map((record) => JSON.stringify(record)).sort();
}

describe("collectRecords", () => {
  // Feature: administration, Property 18: Administrator records surface every recorded problem
  it("serves exactly the recorded problems, grouped by Cloud_Connection, with no credential", () => {
    /** **Validates: Requirements 1.11, 1.13, 1.14, 1.15, 1.18, 3.15, 3.16, 3.25, 5.13** */
    fc.assert(
      fc.property(arbRecordedProblems, (testCase) => {
        const result = collectRecords(recordSourcesOf(testCase));
        const listed = new Set<ConnectionId>(testCase.listedOrder);

        // One group per listed Cloud_Connection, in the given order without repeats, then one per
        // unlisted Cloud_Connection that still has stored-Layout problems.
        const expectedIds = [
          ...new Set(testCase.listedOrder),
          ...testCase.connections
            .filter((c) => !listed.has(c.id) && c.storedLayout.length > 0)
            .map((c) => c.id),
        ];
        expect(result.byConnection.map((group) => group.connectionId).sort()).toEqual(
          [...expectedIds].sort(),
        );
        expect(
          result.byConnection.map((group) => group.connectionId).slice(0, listed.size),
        ).toEqual([...new Set(testCase.listedOrder)]);

        const byId = new Map(testCase.connections.map((c) => [c.id, c]));
        for (const group of result.byConnection) {
          const connection = byId.get(group.connectionId) as ConnectionProblems;
          const isListed = listed.has(group.connectionId);
          expect(group.connectionName).toBe(isListed ? connection.name : connection.id);
          // Exactly the problems of this Cloud_Connection, each once, with its keys and text.
          expect(multiset(group.records)).toEqual(multiset(expectedRecords(connection, isListed)));
          for (const record of group.records) {
            expect(record.problem.connectionId).toBe(group.connectionId);
          }
        }

        // No field of any record holds a credential value.
        const served = JSON.stringify(result);
        expect(served).not.toContain(CREDENTIAL_MARKER);
        for (const connection of testCase.connections) {
          expect(served).not.toContain(connection.credential);
        }
      }),
      { numRuns: 200 },
    );
  });
});
