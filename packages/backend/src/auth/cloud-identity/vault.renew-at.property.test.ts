// Feature: access-and-audit, Property 9: Renewal happens before expiry.
// For all issue and expiry times with the issue time before the expiry time, `renewAt` returns a
// time strictly after the issue time and strictly before the expiry time, so a renewable
// Cloud_Identity is renewed while its credentials are still valid.
//
// **Validates: Requirements 3.7**
//
// The checks:
// - `issuedAt < renewAt(issuedAt, expiresAt) < expiresAt` for every generated pair.
// - The result is the formula of design choice 11: 5 minutes before the expiry where the span is
//   10 minutes or more, else the midpoint of the span (which is fractional for an odd span).
// - The lead before the expiry never exceeds `RENEWAL_LEAD_MS`.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbIssueExpiry,
  LONG_SPAN_MAX_MS,
  SHORT_SPAN_LIMIT_MS,
} from "../../../test/support/arb/vault-events.js";
import { RENEWAL_LEAD_MS, renewAt } from "./vault.js";

describe("Feature: access-and-audit, Property 9: Renewal happens before expiry", () => {
  it("renewAt lies strictly between the issue time and the expiry time", () => {
    fc.assert(
      fc.property(arbIssueExpiry, ({ issuedAt, expiresAt }) => {
        const at = renewAt(issuedAt, expiresAt);
        expect(Number.isFinite(at)).toBe(true);
        expect(at).toBeGreaterThan(issuedAt);
        expect(at).toBeLessThan(expiresAt);
      }),
      { numRuns: 500 },
    );
  });

  it("renews 5 minutes before the expiry for a span of 10 minutes or more, else at the midpoint", () => {
    fc.assert(
      fc.property(arbIssueExpiry, ({ issuedAt, expiresAt }) => {
        const span = expiresAt - issuedAt;
        const at = renewAt(issuedAt, expiresAt);
        if (span >= SHORT_SPAN_LIMIT_MS) {
          expect(at).toBe(expiresAt - RENEWAL_LEAD_MS);
        } else {
          expect(at).toBe((issuedAt + expiresAt) / 2);
        }
        expect(expiresAt - at).toBeLessThanOrEqual(RENEWAL_LEAD_MS);
      }),
      { numRuns: 500 },
    );
  });

  it("generates short spans, the edge spans, and long spans", () => {
    const pairs = fc.sample(arbIssueExpiry, { numRuns: 1_000, seed: 9_009 });
    const spans = pairs.map(({ issuedAt, expiresAt }) => expiresAt - issuedAt);
    expect(spans.every((span) => span >= 1 && span <= LONG_SPAN_MAX_MS)).toBe(true);
    expect(spans.some((span) => span < SHORT_SPAN_LIMIT_MS && span % 2 === 1)).toBe(true);
    expect(spans).toContain(1);
    expect(spans).toContain(SHORT_SPAN_LIMIT_MS);
    expect(spans.some((span) => span > SHORT_SPAN_LIMIT_MS)).toBe(true);
  });
});
