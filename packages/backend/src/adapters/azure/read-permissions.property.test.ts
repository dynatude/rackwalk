// Property test of the Azure read permissions (keyless-connections tasks.md, task 11.5; design
// choice 6).
//
// Feature: keyless-connections, Property 6: Qualifying_Cloud_Identity (Azure permissions part)
// **Validates: Requirements 2.10**
//
// The oracle reads the patterns as ARM does, with `*` matching any characters, and asks whether a
// pattern can match some read action (one ending in `/read`), all without regard to letter case.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbAzurePermissions } from "../../../test/support/arb/keyless.js";
import { permitsAllReads } from "./read-permissions.js";

const READ_SUFFIX = "/read";

// Whether `actions` grant every read: `*` or `*/read`.
function grantsEveryRead(actions: readonly string[]): boolean {
  return actions.some((action) => {
    const lower = action.trim().toLowerCase();
    return lower === "*" || lower === "*/read";
  });
}

/** Whether a wildcard pattern matches at least one action that ends in `/read`. */
function matchesSomeRead(pattern: string): boolean {
  const lower = pattern.trim().toLowerCase();
  const star = lower.lastIndexOf("*");
  if (star < 0) {
    return lower.endsWith(READ_SUFFIX);
  }
  // After the last `*`, the rest must end the action: it ends in `/read`, or the `*` can supply
  // the start of `/read` and the rest is its end.
  const tail = lower.slice(star + 1);
  return tail.endsWith(READ_SUFFIX) || READ_SUFFIX.endsWith(tail);
}

describe("permitsAllReads (Property 6, Azure permissions part)", () => {
  it("holds exactly when one entry grants every read and excludes none", () => {
    fc.assert(
      fc.property(arbAzurePermissions, (permissions) => {
        const expected = permissions.some(
          (entry) =>
            grantsEveryRead(entry.actions ?? []) && !(entry.notActions ?? []).some(matchesSomeRead),
        );
        expect(permitsAllReads(permissions)).toBe(expected);
      }),
      { numRuns: 200 },
    );
  });
});
