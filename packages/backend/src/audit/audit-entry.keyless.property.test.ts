// Feature: keyless-connections, Property 13: Audit_Entries of reading and ownership.
// For any start or stop of reading under a Reading_Cloud_Identity and any pass or fail of an
// ownership check, the Audit_Log records one Audit_Entry with the event type, the Cloud_Connection
// as the target, the name of the Cloud_Identity, and the Audit_Outcome (Succeeded for a start, a
// stop, and a pass; Failed for a fail); and the Audit_Entries of every event that existed before
// the fix stay the same.
//
// **Validates: Requirements 2.23, 3.10**
//
// The new events come from `arbAuditEvent` of `test/support/arb/audit-events.ts`, narrowed to the
// keyless event types, with the smuggled secrets of the arbitrary on about half of them. The
// expected action, outcome, and reason are stated here once, from design choice 15 and task 7.1,
// independently of the builder's tables. The events that existed before the fix are replayed from
// the golden file `test/support/preservation/audit-entries.json`, which the preservation test
// recorded on the unfixed backend (F): each recorded event gives the recorded line again, apart
// from the random identifier and the time, which the recording chose.
import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbAuditEvent,
  carriesSmuggledSecrets,
  forbiddenFragmentsIn,
} from "../../test/support/arb/audit-events.js";
import { PRESERVATION_DIRECTORY } from "../../test/support/preservation.js";
import {
  AUDIT_EVENT_TYPES,
  type AuditEntry,
  type AuditEvent,
  type AuditOutcome,
  auditEntryId,
  auditLine,
  buildAuditEntry,
  KEYLESS_AUDIT_EVENT_TYPES,
  type KeylessAuditEventType,
  type ReaderStopCause,
} from "./audit-entry.js";

// ---------------------------------------------------------------------------------------------
// Expected values
// ---------------------------------------------------------------------------------------------

type KeylessAuditEvent = Extract<AuditEvent, { type: KeylessAuditEventType }>;

/** Succeeded for a start, a stop, and a pass; Failed for a fail (design choice 15). */
const EXPECTED_OUTCOME: Readonly<Record<KeylessAuditEventType, AuditOutcome>> = {
  "cloud-connection-reader-started": "Succeeded",
  "cloud-connection-reader-stopped": "Succeeded",
  "azure-ownership-check": "Succeeded",
  "azure-ownership-check-failed": "Failed",
};

/** Reading records `use-cloud-identity`, an ownership check `manage-cloud-connections` (task 7.1). */
const EXPECTED_ACTION: Readonly<Record<KeylessAuditEventType, string>> = {
  "cloud-connection-reader-started": "use-cloud-identity",
  "cloud-connection-reader-stopped": "use-cloud-identity",
  "azure-ownership-check": "manage-cloud-connections",
  "azure-ownership-check-failed": "manage-cloud-connections",
};

/** The fixed reason of each cause of a stop of reading (task 7.1). */
const EXPECTED_STOP_REASON: Readonly<Record<ReaderStopCause, string>> = {
  "session-ended": "The Session ended.",
  "cloud-identity-disconnected": "The Cloud_Identity was disconnected.",
  "cloud-identity-expired": "The Cloud_Identity expired.",
  "cloud-connection-deleted": "The Cloud_Connection was deleted.",
};

function expectedReason(event: KeylessAuditEvent): string | undefined {
  switch (event.type) {
    case "cloud-connection-reader-stopped":
      return EXPECTED_STOP_REASON[event.cause];
    case "azure-ownership-check-failed":
      return event.errorCode;
    default:
      return undefined;
  }
}

const ISO_UTC_MILLISECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

// ---------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------

const arbKeylessAuditEvent = () => arbAuditEvent({ types: KEYLESS_AUDIT_EVENT_TYPES });

const arbNow = fc.integer({ min: Date.UTC(2000, 0, 1), max: Date.UTC(2100, 0, 1) });

const arbId = fc.uuid({ version: 4 });

// ---------------------------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------------------------

function checkEntry(event: KeylessAuditEvent, id: string, now: number, entry: AuditEntry): void {
  // Only the fields of an Audit_Entry of reading or ownership.
  const expectedKeys = [
    "record",
    "id",
    "eventType",
    "user",
    "role",
    "timestamp",
    "clientIp",
    "action",
    "target",
    "cloudIdentity",
    "outcome",
    ...(expectedReason(event) === undefined ? [] : ["reason"]),
  ];
  expect(Object.keys(entry).sort()).toStrictEqual([...expectedKeys].sort());

  expect(entry.record).toBe("rackwalk-audit");
  expect(entry.id).toBe(id);
  expect(entry.eventType).toBe(event.type);
  expect(entry.action).toBe(EXPECTED_ACTION[event.type]);
  expect(entry.outcome).toBe(EXPECTED_OUTCOME[event.type]);

  // The Cloud_Connection as the target, with its declared fields only, and the Cloud_Identity name.
  expect(entry.target).toStrictEqual({
    type: "cloud-connection",
    id: event.connection.id,
    name: event.connection.name,
  });
  expect(entry.cloudIdentity).toBe(event.cloudIdentity);
  expect(entry.reason).toBe(expectedReason(event));

  // The owner's or Administrator's identity, Role, and client IP, and the time.
  expect(entry.user).toStrictEqual(
    event.user.displayName === undefined
      ? { identity: { issuer: event.user.issuer, subject: event.user.subject } }
      : {
          identity: { issuer: event.user.issuer, subject: event.user.subject },
          displayName: event.user.displayName,
        },
  );
  expect(entry.role).toBe(event.role);
  expect(entry.clientIp).toBe(event.clientIp);
  expect(entry.timestamp).toMatch(ISO_UTC_MILLISECONDS);
  expect(Date.parse(entry.timestamp)).toBe(now);
}

function checkLine(entry: AuditEntry, line: string): void {
  expect(line.endsWith("\n")).toBe(true);
  const body = line.slice(0, -1);
  expect(/[\n\r\u2028\u2029]/.test(body)).toBe(false);
  expect(JSON.parse(body)).toStrictEqual(entry);
  expect(forbiddenFragmentsIn(line)).toStrictEqual([]);
}

/** A line's entry without its random identifier and time. */
function withoutIdAndTime(line: string): Record<string, unknown> {
  const { id: _id, timestamp: _timestamp, ...rest } = JSON.parse(line) as Record<string, unknown>;
  return rest;
}

// ---------------------------------------------------------------------------------------------
// Golden data of F
// ---------------------------------------------------------------------------------------------

interface RecordedAuditCase {
  readonly input: AuditEvent;
  readonly output: string;
}

function recordedAuditCases(): readonly RecordedAuditCase[] {
  const file = JSON.parse(readFileSync(`${PRESERVATION_DIRECTORY}audit-entries.json`, "utf8")) as {
    readonly cases: readonly RecordedAuditCase[];
  };
  return file.cases;
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("Feature: keyless-connections, Property 13: Audit_Entries of reading and ownership", () => {
  it("records one entry with the event type, the Cloud_Connection, the Cloud_Identity, and the outcome", () => {
    fc.assert(
      fc.property(arbKeylessAuditEvent(), arbId, arbNow, (event, id, now) => {
        const entry = buildAuditEntry(event as KeylessAuditEvent, auditEntryId(id), now);
        checkEntry(event as KeylessAuditEvent, id, now, entry);
        checkLine(entry, auditLine(entry));
      }),
      { numRuns: 300 },
    );
  });

  it("keeps F's entry for every recorded event of a type that existed before the fix", () => {
    const cases = recordedAuditCases();
    expect(cases.length).toBeGreaterThanOrEqual(100);
    const keyless = new Set<string>(KEYLESS_AUDIT_EVENT_TYPES);
    const id = auditEntryId("0b7e8f2a-3c4d-4e5f-9a6b-7c8d9e0f1a2b");

    for (const [index, recorded] of cases.entries()) {
      expect(keyless.has(recorded.input.type)).toBe(false);
      const line = auditLine(buildAuditEntry(recorded.input, id, Date.UTC(2027, 0, 1) + index));
      expect(withoutIdAndTime(line), `case ${index}`).toStrictEqual(
        withoutIdAndTime(recorded.output),
      );
    }

    // Every event type other than the keyless ones occurs among the recorded events.
    const recordedTypes = new Set(cases.map((recorded) => recorded.input.type));
    for (const type of AUDIT_EVENT_TYPES.filter((candidate) => !keyless.has(candidate))) {
      expect({ type, recorded: recordedTypes.has(type) }).toStrictEqual({ type, recorded: true });
    }
  });

  it("generates every keyless event type, every stop cause, and events with and without smuggled secrets", () => {
    const events = fc.sample(arbKeylessAuditEvent(), {
      numRuns: 1_000,
      seed: 20_261_213,
    }) as KeylessAuditEvent[];

    for (const type of KEYLESS_AUDIT_EVENT_TYPES) {
      expect({ type, found: events.some((event) => event.type === type) }).toStrictEqual({
        type,
        found: true,
      });
    }
    for (const cause of Object.keys(EXPECTED_STOP_REASON)) {
      expect(
        events.some(
          (event) => event.type === "cloud-connection-reader-stopped" && event.cause === cause,
        ),
      ).toBe(true);
    }
    expect(events.some(carriesSmuggledSecrets)).toBe(true);
    expect(events.some((event) => !carriesSmuggledSecrets(event))).toBe(true);
  });
});
