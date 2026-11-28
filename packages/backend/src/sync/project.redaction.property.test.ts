// Feature: access-and-audit, Property 10: The Unavailable error reaches only the Administrator view.
// For all Cloud_Connection_Status values, `redactStatus(status, "administrator")` equals the status,
// and `redactStatus(status, "member")` equals it with `unavailableError` removed and every other
// field unchanged; and a State_Sync update projected for a `member` client carries no
// `unavailableError` in any `connection-status` change, while the `administrator` projection
// carries the status unchanged.
//
// **Validates: Requirements 2.6**
//
// The statuses and updates come from `test/support/arb/connection-status.ts`. For each update and
// open set, the test projects for both views and checks:
// - the `member` projection holds no `unavailableError` property anywhere;
// - the `member` projection equals the `administrator` projection with `unavailableError` removed
//   from the status of each `connection-status` change, so the redaction changes nothing else;
// - the `administrator` projection gives the `hall` part of each open Data_Hall exactly as the
//   update holds it, so every `connection-status` change keeps its status, error included;
// - neither projection changes the update.
// The redaction of the Layout-and-state response (`layoutAndState(id, view)`, task 7.6) is not
// covered here; its tests come with that task.
import type {
  CloudConnectionStatus,
  HallChange,
  HallPart,
  StateSyncPart,
  StateSyncUpdate,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbCloudConnectionStatus,
  arbRedactionCase,
} from "../../test/support/arb/connection-status.js";
import { projectUpdate, redactStatus } from "./project.js";

// ---------------------------------------------------------------------------------------------
// The oracle
// ---------------------------------------------------------------------------------------------

/** The status with its `unavailableError` property removed, built without `redactStatus`. */
function withoutError(status: CloudConnectionStatus): CloudConnectionStatus {
  return Object.fromEntries(
    Object.entries(status).filter(([key]) => key !== "unavailableError"),
  ) as unknown as CloudConnectionStatus;
}

/** The parts with `unavailableError` removed from every `connection-status` change. */
function redactedParts(parts: readonly StateSyncPart[]): StateSyncPart[] {
  return parts.map((part) =>
    part.kind !== "hall"
      ? part
      : {
          ...part,
          changes: part.changes.map(
            (change): HallChange =>
              change.change === "connection-status"
                ? { change: "connection-status", status: withoutError(change.status) }
                : change,
          ),
        },
  );
}

/** Every path in the value at which an object holds an `unavailableError` property. */
function errorPaths(value: unknown, path = "$"): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => errorPaths(item, `${path}[${index}]`));
  }
  if (value === null || typeof value !== "object") {
    return [];
  }
  const found: string[] = Object.hasOwn(value, "unavailableError")
    ? [`${path}.unavailableError`]
    : [];
  for (const [key, inner] of Object.entries(value)) {
    found.push(...errorPaths(inner, `${path}.${key}`));
  }
  return found;
}

function hallParts(update: StateSyncUpdate): HallPart[] {
  return update.parts.filter((part): part is HallPart => part.kind === "hall");
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("Feature: access-and-audit, Property 10: The Unavailable error reaches only the Administrator view", () => {
  it("redactStatus keeps the status for the administrator view and removes only unavailableError for the member view", () => {
    fc.assert(
      fc.property(arbCloudConnectionStatus, (status) => {
        const copy = structuredClone(status);

        expect(redactStatus(status, "administrator")).toStrictEqual(copy);

        const member = redactStatus(status, "member");
        expect(Object.hasOwn(member, "unavailableError")).toBe(false);
        expect(member).toStrictEqual(withoutError(copy));

        expect(status).toStrictEqual(copy);
      }),
      { numRuns: 300 },
    );
  });

  it("projectUpdate gives member clients no unavailableError and administrator clients every status unchanged", () => {
    fc.assert(
      fc.property(arbRedactionCase, ({ update, openDataHalls }) => {
        const copy = structuredClone(update);

        const administrator = projectUpdate(update, openDataHalls, "administrator");
        const member = projectUpdate(update, openDataHalls, "member");

        // No `unavailableError` anywhere in what a member client receives.
        expect(errorPaths(member)).toStrictEqual([]);

        // The member projection differs from the administrator projection by the error only.
        expect(member).toStrictEqual({
          connectionId: administrator.connectionId,
          parts: redactedParts(administrator.parts),
        });

        // The administrator projection gives each open Data_Hall's part as the update holds it.
        const openParts = hallParts(copy).filter((part) => openDataHalls.has(part.dataHall));
        expect(
          hallParts(administrator).filter((part) => openDataHalls.has(part.dataHall)),
        ).toStrictEqual(openParts);

        // Projecting changes nothing in the update.
        expect(update).toStrictEqual(copy);
      }),
      { numRuns: 300 },
    );
  });

  it("generates errors in open and closed Data_Halls, open Data_Halls without errors, and errors without the Unavailable mark", () => {
    const cases = fc.sample(arbRedactionCase, { numRuns: 300, seed: 10_010 });
    const seen = new Set<string>();
    for (const { update, openDataHalls } of cases) {
      for (const part of hallParts(update)) {
        const open = openDataHalls.has(part.dataHall);
        const statuses = part.changes.flatMap((change) =>
          change.change === "connection-status" ? [change.status] : [],
        );
        const withError = statuses.filter((status) => status.unavailableError !== undefined);
        if (withError.length > 0) {
          seen.add(open ? "error-in-open-hall" : "error-in-closed-hall");
        } else if (open && statuses.length > 0) {
          seen.add("open-hall-status-without-error");
        }
        if (withError.length > 1) {
          seen.add("several-errors-in-one-part");
        }
        if (withError.some((status) => !status.unavailable)) {
          seen.add("error-without-unavailable");
        }
        if (withError.some((status) => status.unavailableError === "")) {
          seen.add("empty-error");
        }
      }
      if (update.parts.some((part) => part.kind !== "hall")) {
        seen.add("other-parts");
      }
    }
    for (const label of [
      "error-in-open-hall",
      "error-in-closed-hall",
      "open-hall-status-without-error",
      "several-errors-in-one-part",
      "error-without-unavailable",
      "empty-error",
      "other-parts",
    ]) {
      expect(seen, label).toContain(label);
    }
  });
});
