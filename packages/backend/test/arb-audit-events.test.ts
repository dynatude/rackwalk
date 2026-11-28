// Sanity checks of the audit event arbitraries (access-and-audit task 3.4). They check that the
// generated events cover every event type and each optional field both present and absent, that
// texts hold control characters and secret-looking values, that about half of the events carry
// smuggled secrets in extra properties only, and that no typed field holds a forbidden fragment.
// Property 12 and Property 13 (tasks 3.5 and 3.6) are not here.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { AUDIT_EVENT_TYPES, type AuditEvent } from "../src/audit/audit-entry.js";
import {
  AUDIT_LINE_FORBIDDEN_FRAGMENTS,
  arbAuditEvent,
  CONTROL_CHARACTERS,
  carriesSmuggledSecrets,
  forbiddenFragmentsIn,
} from "./support/arb/audit-events.js";

const SAMPLES = { numRuns: 600, seed: 3_404 };

/** The texts of the typed fields of an event, read field by field. */
function typedTexts(event: AuditEvent): string[] {
  const texts: string[] = [];
  if ("user" in event && event.user !== undefined) {
    texts.push(event.user.issuer, event.user.subject, event.user.displayName ?? "");
  }
  if ("connection" in event) {
    texts.push(event.connection.id, event.connection.name);
  }
  if ("cloudIdentity" in event && event.cloudIdentity !== undefined) {
    texts.push(event.cloudIdentity);
  }
  if ("reason" in event) {
    texts.push(event.reason);
  }
  if (event.type === "sign-in-failed" && event.failure.kind === "error") {
    texts.push(event.failure.message);
  }
  if ("target" in event && event.target !== undefined) {
    const target = event.target;
    texts.push(
      ...(target.type === "route"
        ? [target.path, ...Object.values(target.params)]
        : target.type === "data-hall"
          ? [target.id, target.connectionId, target.regionName]
          : [target.id, target.name]),
    );
  }
  return texts;
}

describe("arbAuditEvent", () => {
  const events = fc.sample(arbAuditEvent(), SAMPLES);

  it("covers every event type and each optional field present and absent", () => {
    expect(new Set(events.map(({ type }) => type))).toEqual(new Set(AUDIT_EVENT_TYPES));
    const failed = events.filter((event) => event.type === "sign-in-failed");
    expect(failed.some(({ user }) => user === undefined)).toBe(true);
    expect(failed.some(({ user }) => user !== undefined)).toBe(true);
    expect(failed.some(({ failure }) => failure.kind === "no-role")).toBe(true);
    const denied = events.filter((event) => event.type === "authorization-error");
    expect(denied.some(({ target }) => target === undefined)).toBe(true);
    expect(denied.some(({ target }) => target?.type === "route")).toBe(true);
    expect(denied.some(({ target }) => target?.type === "cloud-connection")).toBe(true);
    const cloud = events.filter((event) => event.type === "cloud-identity-expired");
    expect(cloud.some(({ cloudIdentity }) => cloudIdentity === undefined)).toBe(true);
    expect(cloud.some(({ cloudIdentity }) => cloudIdentity !== undefined)).toBe(true);
    expect(events.some((event) => "clientIp" in event && event.clientIp === null)).toBe(true);
    expect(events.some((event) => "user" in event && event.user?.displayName === undefined)).toBe(
      true,
    );
  });

  it("gives reason texts with control characters and secret-looking values", () => {
    const reasons = events.flatMap((event) =>
      event.type === "cloud-sign-in-failed"
        ? [event.reason]
        : event.type === "sign-in-failed" && event.failure.kind === "error"
          ? [event.failure.message]
          : [],
    );
    expect(reasons.some((text) => CONTROL_CHARACTERS.some((c) => text.includes(c)))).toBe(true);
    expect(reasons.some((text) => /token=|Bearer eyJ|AKIA[0-9A-Z]{16}/.test(text))).toBe(true);
  });

  it("smuggles secrets in extra properties only, and never in a typed field", () => {
    const smuggled = events.filter(carriesSmuggledSecrets);
    expect(smuggled.length).toBeGreaterThan(events.length / 4);
    expect(smuggled.length).toBeLessThan(events.length);
    for (const event of events) {
      expect(typedTexts(event).flatMap(forbiddenFragmentsIn)).toEqual([]);
    }
    for (const event of fc.sample(arbAuditEvent({ smuggleSecrets: false }), SAMPLES)) {
      expect(carriesSmuggledSecrets(event)).toBe(false);
      expect(forbiddenFragmentsIn(JSON.stringify(event))).toEqual([]);
    }
  });

  it("uses forbidden fragments that JSON writes as they are", () => {
    for (const fragment of AUDIT_LINE_FORBIDDEN_FRAGMENTS) {
      expect(JSON.stringify(fragment)).toBe(`"${fragment}"`);
    }
  });

  it("keeps to the given event types", () => {
    const only = fc.sample(arbAuditEvent({ types: ["sign-out"] }), { numRuns: 30, seed: 3_405 });
    expect(only.every(({ type }) => type === "sign-out")).toBe(true);
  });
});
