// Feature: access-and-audit, Property 12: The Audit_Entry builder sets the outcome, redacts
// secrets, and records the required fields.
// For all audit events, `buildAuditEntry` produces an entry whose outcome is Failed for a failed
// sign-in, Timed_Out for a Session timeout, Rejected for an authorization error, and Succeeded
// otherwise; which carries a unique identifier, the event type, the User identity (or unknown for
// a failed sign-in without one), the Role (or null), a UTC timestamp, the client IP, the action,
// the target where the event has one, and the reason where the event has one; and whose
// serialized line is a single line of valid JSON that contains no credential value, no
// Secret_Reference, and no ID token.
//
// **Validates: Requirements 4.1, 4.4, 4.5, 4.9**
//
// The events come from `arbAuditEvent` of `test/support/arb/audit-events.ts`: every event type of
// this spec, with and without each optional field, with texts that hold control characters, line
// breaks, U+2028 and U+2029, and lone surrogates, and, on about half of the events, extra
// properties that carry known secrets and Secret_References, as a careless caller that spread a
// Session, a vault record, or resolved settings into an event would add them. The expected values
// are stated here once, from the property and Requirement 4, independently of the builder's
// tables. administration's events are left out: its Property 19 states their outcome, action,
// target, and reason.
import type { RackwalkAction } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbAuditEvent,
  carriesSmuggledSecrets,
  forbiddenFragmentsIn,
} from "../../test/support/arb/audit-events.js";
import {
  ACCESS_AUDIT_EVENT_TYPES,
  type AccessAuditEventType,
  type AuditEntry,
  type AuditEvent,
  type AuditOutcome,
  auditEntryId,
  auditLine,
  authorizationReason,
  buildAuditEntry,
  NO_ROLE_REASON,
} from "./audit-entry.js";

// ---------------------------------------------------------------------------------------------
// Expected values
// ---------------------------------------------------------------------------------------------

/** An event of access-and-audit. */
type AccessAuditEvent = Extract<AuditEvent, { type: AccessAuditEventType }>;

/** The events of access-and-audit's event types. */
const arbAccessAuditEvent = () => arbAuditEvent({ types: ACCESS_AUDIT_EVENT_TYPES });

/** The outcome that Requirement 4, criteria 1 and 3 give each event type. */
function expectedOutcome(type: AccessAuditEventType): AuditOutcome {
  switch (type) {
    case "sign-in-failed":
      return "Failed";
    case "session-timeout":
      return "Timed_Out";
    case "authorization-error":
      return "Rejected";
    default:
      return "Succeeded";
  }
}

/** The recorded action of each event type: sign-in, sign-out, a Session end, or a RackwalkAction. */
function expectedAction(event: AccessAuditEvent): string {
  switch (event.type) {
    case "sign-in":
    case "sign-in-failed":
      return "sign-in";
    case "sign-out":
      return "sign-out";
    case "session-timeout":
    case "session-end":
      return "end-session";
    case "cloud-sign-in":
    case "cloud-sign-in-failed":
    case "cloud-identity-disconnected":
    case "cloud-identity-expired":
      return "use-cloud-identity" satisfies RackwalkAction;
    case "authorization-error":
      return event.action;
  }
}

/** The target of the event with its declared fields only, or undefined where it has none. */
function expectedTarget(event: AccessAuditEvent): AuditEntry["target"] {
  switch (event.type) {
    case "cloud-sign-in":
    case "cloud-sign-in-failed":
    case "cloud-identity-disconnected":
    case "cloud-identity-expired":
      return { type: "cloud-connection", id: event.connection.id, name: event.connection.name };
    case "authorization-error":
      if (event.target === undefined) return undefined;
      switch (event.target.type) {
        case "cloud-connection":
          return { type: "cloud-connection", id: event.target.id, name: event.target.name };
        case "data-hall":
          return {
            type: "data-hall",
            id: event.target.id,
            connectionId: event.target.connectionId,
            regionName: event.target.regionName,
          };
        case "route":
          return { type: "route", path: event.target.path, params: { ...event.target.params } };
      }
      return undefined;
    default:
      return undefined;
  }
}

/**
 * The reason of the event: a string where Requirement 4 or the event gives it, `"fixed"` where
 * the builder supplies a fixed, non-empty text of Rackwalk, or undefined where there is none.
 */
function expectedReason(event: AccessAuditEvent): string | "fixed" | undefined {
  switch (event.type) {
    case "sign-in-failed":
      // Req 4.5: the Identity_Provider error, or that the groups map to no Role.
      return event.failure.kind === "no-role" ? NO_ROLE_REASON : event.failure.message;
    case "cloud-sign-in-failed":
      return event.reason;
    case "authorization-error":
      // Req 4.3: the authorization error as the reason.
      return authorizationReason(event.role, event.action);
    case "session-timeout":
    case "session-end":
      return "fixed";
    default:
      return undefined;
  }
}

/** The fields that every entry holds (Req 4.4), and the ones it may hold. */
const REQUIRED_KEYS = [
  "record",
  "id",
  "eventType",
  "user",
  "role",
  "timestamp",
  "clientIp",
  "action",
  "outcome",
] as const;
const OPTIONAL_KEYS = ["target", "cloudIdentity", "reason"] as const;

const ISO_UTC_MILLISECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

// ---------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------

/** Times from 2000 to 2100 in epoch milliseconds, so the ISO form has a four-digit year. */
const arbNow = fc.integer({ min: Date.UTC(2000, 0, 1), max: Date.UTC(2100, 0, 1) });

/** A batch of events, each with its own UUID version 4, as the AuditLog draws them. */
const arbBatch = fc
  .array(fc.tuple(arbAccessAuditEvent(), arbNow), { minLength: 1, maxLength: 8 })
  .chain((items) =>
    fc
      .uniqueArray(fc.uuid({ version: 4 }), {
        minLength: items.length,
        maxLength: items.length,
      })
      .map((ids) => items.map(([event, now], index) => ({ event, now, id: ids[index] ?? "" }))),
  );

// ---------------------------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------------------------

function checkEntry(event: AccessAuditEvent, id: string, now: number, entry: AuditEntry): void {
  // Only the fields of an Audit_Entry, and every required one.
  const keys = Object.keys(entry);
  for (const key of REQUIRED_KEYS) {
    expect(keys).toContain(key);
  }
  for (const key of keys) {
    expect([...REQUIRED_KEYS, ...OPTIONAL_KEYS] as string[]).toContain(key);
  }

  expect(entry.record).toBe("rackwalk-audit");
  expect(entry.id).toBe(id);
  expect(entry.eventType).toBe(event.type);
  expect(entry.outcome).toBe(expectedOutcome(event.type));

  // The User identity, or unknown for a failed sign-in without one (Req 4.5).
  const user = "user" in event ? event.user : undefined;
  if (user === undefined) {
    expect(event.type).toBe("sign-in-failed");
    expect(entry.user).toStrictEqual({ identity: "unknown" });
  } else {
    expect(entry.user).toStrictEqual(
      user.displayName === undefined
        ? { identity: { issuer: user.issuer, subject: user.subject } }
        : {
            identity: { issuer: user.issuer, subject: user.subject },
            displayName: user.displayName,
          },
    );
  }

  // The Role, or null where no Role exists yet (Open point 6).
  expect(entry.role).toBe(event.type === "sign-in-failed" ? null : event.role);

  // The UTC timestamp with milliseconds.
  expect(entry.timestamp).toMatch(ISO_UTC_MILLISECONDS);
  expect(Date.parse(entry.timestamp)).toBe(now);

  expect(entry.clientIp).toBe(event.clientIp);
  expect(entry.action).toBe(expectedAction(event));

  // The target where the event has one, with its declared fields only.
  const target = expectedTarget(event);
  if (target === undefined) {
    expect(keys).not.toContain("target");
  } else {
    expect(entry.target).toStrictEqual(target);
  }

  // The Cloud_Identity name where the provider reported it (Req 4.2).
  const cloudIdentity = "cloudIdentity" in event ? event.cloudIdentity : undefined;
  if (cloudIdentity === undefined) {
    expect(keys).not.toContain("cloudIdentity");
  } else {
    expect(entry.cloudIdentity).toBe(cloudIdentity);
  }

  // The reason where there is one.
  const reason = expectedReason(event);
  if (reason === undefined) {
    expect(keys).not.toContain("reason");
  } else if (reason === "fixed") {
    expect(typeof entry.reason).toBe("string");
    expect(entry.reason?.length ?? 0).toBeGreaterThan(0);
  } else {
    expect(entry.reason).toBe(reason);
  }
}

function checkLine(entry: AuditEntry, line: string): void {
  // One line of JSON Lines: a single line break, at the end, and no character that a reader
  // could take for one.
  expect(line.endsWith("\n")).toBe(true);
  const body = line.slice(0, -1);
  expect(/[\n\r\u2028\u2029]/.test(body)).toBe(false);

  // Valid JSON that reads back as the entry.
  expect(JSON.parse(body)).toStrictEqual(entry);

  // No credential value, smuggled Secret_Reference, ID token, or redacted wrapper (Req 4.9).
  expect(forbiddenFragmentsIn(line)).toStrictEqual([]);
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("Feature: access-and-audit, Property 12: The Audit_Entry builder sets the outcome, redacts secrets, and records the required fields", () => {
  it("builds entries with the outcome, the required fields, unique identifiers, and secret-free lines", () => {
    fc.assert(
      fc.property(arbBatch, (batch) => {
        const entries = batch.map(({ event, now, id }) => {
          const entry = buildAuditEntry(event, auditEntryId(id), now);
          checkEntry(event, id, now, entry);
          checkLine(entry, auditLine(entry));
          return entry;
        });

        // Distinct identifiers give distinct entries' identifiers (Req 4.4).
        expect(new Set(entries.map((entry) => entry.id)).size).toBe(entries.length);
      }),
      { numRuns: 300 },
    );
  });

  it("generates every event type, events with smuggled secrets, and failed sign-ins without an identity", () => {
    const events = fc.sample(arbAccessAuditEvent(), { numRuns: 2_000, seed: 4_012 });

    for (const type of ACCESS_AUDIT_EVENT_TYPES) {
      expect({ type, found: events.some((event) => event.type === type) }).toStrictEqual({
        type,
        found: true,
      });
    }
    expect(events.some(carriesSmuggledSecrets)).toBe(true);
    expect(events.some((event) => !carriesSmuggledSecrets(event))).toBe(true);
    expect(
      events.some((event) => event.type === "sign-in-failed" && event.user === undefined),
    ).toBe(true);
    expect(
      events.some((event) => event.type === "sign-in-failed" && event.failure.kind === "no-role"),
    ).toBe(true);
    expect(
      events.some((event) => event.type === "authorization-error" && event.target !== undefined),
    ).toBe(true);
  });
});
