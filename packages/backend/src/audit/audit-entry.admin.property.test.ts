// Feature: administration, Property 19: The Audit_Entry of an administration change records the
// action, target, and outcome.
// For all administration change events, the builder produces an Audit_Entry whose action is the
// change type and whose target is the affected Cloud_Connection or the named Data_Hall; a success
// event (created, changed, deleted, applied) yields the outcome Accepted, and the matching
// `-failed` event yields the outcome Failed with the reason and the same action and target as its
// success event. Every entry carries the User identity, Role, client IP, and timestamp, and its
// serialized line is one line of JSON holding no credential value.
//
// **Validates: Requirements 4.1, 4.3**
//
// The events come from `arbAuditEvent` of `test/support/arb/audit-events.ts`, narrowed to
// administration's event types, with the smuggled secrets of the arbitrary on about half of them.
// The expected change type and success/failure pairing are stated here once, from the property
// and Requirement 4, independently of the builder's tables.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbAuditEvent,
  carriesSmuggledSecrets,
  forbiddenFragmentsIn,
} from "../../test/support/arb/audit-events.js";
import {
  ADMIN_AUDIT_EVENT_TYPES,
  type AdminAuditEventType,
  type AuditEntry,
  type AuditEvent,
  type AuditTarget,
  auditEntryId,
  auditLine,
  buildAuditEntry,
} from "./audit-entry.js";

// ---------------------------------------------------------------------------------------------
// Expected values
// ---------------------------------------------------------------------------------------------

type AdminAuditEvent = Extract<AuditEvent, { type: AdminAuditEventType }>;

type SuccessType =
  | "cloud-connection-created"
  | "cloud-connection-changed"
  | "cloud-connection-deleted"
  | "layout-definition-applied"
  | "topology-definition-applied";

type FailedType = Exclude<AdminAuditEventType, SuccessType>;

/** The change type of each success event (Req 4.1). */
const CHANGE_TYPE: Readonly<Record<SuccessType, string>> = {
  "cloud-connection-created": "create-cloud-connection",
  "cloud-connection-changed": "change-cloud-connection",
  "cloud-connection-deleted": "delete-cloud-connection",
  "layout-definition-applied": "apply-layout-definition",
  "topology-definition-applied": "apply-topology-definition",
};

/** The success event that each `-failed` event follows (Req 4.3). */
const SUCCESS_OF: Readonly<Record<FailedType, SuccessType>> = {
  "cloud-connection-create-failed": "cloud-connection-created",
  "cloud-connection-change-failed": "cloud-connection-changed",
  "cloud-connection-delete-failed": "cloud-connection-deleted",
  "layout-definition-apply-failed": "layout-definition-applied",
  "topology-definition-apply-failed": "topology-definition-applied",
};

function isFailed(type: AdminAuditEventType): type is FailedType {
  return type in SUCCESS_OF;
}

function expectedAction(type: AdminAuditEventType): string {
  return CHANGE_TYPE[isFailed(type) ? SUCCESS_OF[type] : type];
}

/** The target with its declared fields only: a Cloud_Connection for its changes, else a Data_Hall. */
function expectedTarget(event: AdminAuditEvent): AuditTarget {
  const target = event.target;
  if (target.type === "cloud-connection") {
    expect(event.type.startsWith("cloud-connection-")).toBe(true);
    return { type: "cloud-connection", id: target.id, name: target.name };
  }
  expect(target.type).toBe("data-hall");
  expect(event.type.startsWith("cloud-connection-")).toBe(false);
  return {
    type: "data-hall",
    id: target.id,
    connectionId: target.connectionId,
    regionName: target.regionName,
  };
}

const ISO_UTC_MILLISECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

// ---------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------

const arbAdminAuditEvent = () => arbAuditEvent({ types: ADMIN_AUDIT_EVENT_TYPES });

const arbNow = fc.integer({ min: Date.UTC(2000, 0, 1), max: Date.UTC(2100, 0, 1) });

const arbId = fc.uuid({ version: 4 });

// ---------------------------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------------------------

function checkEntry(event: AdminAuditEvent, id: string, now: number, entry: AuditEntry): void {
  expect(entry.record).toBe("rackwalk-audit");
  expect(entry.id).toBe(id);
  expect(entry.eventType).toBe(event.type);

  // The action is the change type, the target the Cloud_Connection or Data_Hall (Req 4.1).
  expect(entry.action).toBe(expectedAction(event.type));
  expect(entry.target).toStrictEqual(expectedTarget(event));

  // Accepted for a success event, Failed with the reason for its `-failed` event (Req 4.1, 4.3).
  if (isFailed(event.type) && "reason" in event) {
    expect(entry.outcome).toBe("Failed");
    expect(entry.reason).toBe(event.reason);
  } else {
    expect(isFailed(event.type)).toBe(false);
    expect(entry.outcome).toBe("Accepted");
    expect(Object.keys(entry)).not.toContain("reason");
  }
  expect(Object.keys(entry)).not.toContain("cloudIdentity");

  // The User identity, Role, client IP, and timestamp (access-and-audit Req 4.4).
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

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("Feature: administration, Property 19: The Audit_Entry of an administration change records the action, target, and outcome", () => {
  it("records the change type, the target, the outcome, the required fields, and a secret-free line", () => {
    fc.assert(
      fc.property(arbAdminAuditEvent(), arbId, arbNow, (event, id, now) => {
        const entry = buildAuditEntry(event, auditEntryId(id), now);
        checkEntry(event, id, now, entry);
        checkLine(entry, auditLine(entry));
      }),
      { numRuns: 300 },
    );
  });

  it("gives a `-failed` event the same action and target as its success event", () => {
    const arbFailed = arbAuditEvent({
      types: ADMIN_AUDIT_EVENT_TYPES.filter(isFailed),
    });
    fc.assert(
      fc.property(arbFailed, arbId, arbId, arbNow, arbNow, (failed, id1, id2, now1, now2) => {
        // The success event of the same change: the failed event's fields without the reason.
        const { reason: _reason, ...fields } = failed;
        const success = { ...fields, type: SUCCESS_OF[failed.type] } as AdminAuditEvent;

        const accepted = buildAuditEntry(success, auditEntryId(id1), now1);
        const failure = buildAuditEntry(failed, auditEntryId(id2), Math.max(now1, now2));

        expect(accepted.outcome).toBe("Accepted");
        expect(failure.outcome).toBe("Failed");
        expect(failure.reason).toBe(failed.reason);
        expect(failure.action).toBe(accepted.action);
        expect(failure.target).toStrictEqual(accepted.target);
        expect(failure.user).toStrictEqual(accepted.user);
        expect(failure.role).toBe(accepted.role);
        expect(failure.clientIp).toBe(accepted.clientIp);
      }),
      { numRuns: 200 },
    );
  });

  it("generates every administration event type, with and without smuggled secrets", () => {
    const events = fc.sample(arbAdminAuditEvent(), { numRuns: 1_000, seed: 4_019 });

    for (const type of ADMIN_AUDIT_EVENT_TYPES) {
      expect({ type, found: events.some((event) => event.type === type) }).toStrictEqual({
        type,
        found: true,
      });
    }
    expect(events.some(carriesSmuggledSecrets)).toBe(true);
    expect(events.some((event) => !carriesSmuggledSecrets(event))).toBe(true);
  });
});
