// Feature: vm-operations, Property 12: Permission cache freshness
//
// For any sequence of determinations, lookups, `connected` notices, and Session ends at
// increasing times, a lookup returns a cached Operation_Permission exactly when it was determined
// less than 5 minutes before and no `connected` notice for the same Session and Cloud_Connection
// and no Session end came after it.
//
// **Validates: Requirements 6.6**
import type {
  ConnectionId,
  EntityKey,
  OperationName,
  OperationPermission,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { SessionKey } from "../auth/session-store.js";
import { PERMISSION_CACHE_EXPIRY_MS, PermissionCache } from "./permission-cache.js";

const sessionArb = fc.constantFrom("s1", "s2").map((s) => s as SessionKey);
const connectionArb = fc.constantFrom("c1", "c2").map((c) => c as ConnectionId);
const targetArb = fc.constantFrom("c1:vm-1", "c1:vm-2").map((t) => t as EntityKey);
const operationArb = fc.constantFrom("Power_On", "Reboot").map((o) => o as OperationName);
const permissionArb = fc.constantFrom<OperationPermission>("Permitted", "Refused", "Unknown");

/** Time between steps: often zero or small, sometimes at and around the 5-minute boundary. */
const gapArb = fc.oneof(
  fc.constant(0),
  fc.integer({ min: 1, max: 60_000 }),
  fc.integer({ min: PERMISSION_CACHE_EXPIRY_MS - 2, max: PERMISSION_CACHE_EXPIRY_MS + 2 }),
  fc.integer({ min: 60_000, max: PERMISSION_CACHE_EXPIRY_MS }),
);

const keyArb = fc.record({
  session: sessionArb,
  connection: connectionArb,
  target: targetArb,
  operation: operationArb,
});

const stepArb = fc.record({
  gap: gapArb,
  action: fc.oneof(
    keyArb.chain((key) =>
      permissionArb.map((permission) => ({ kind: "set" as const, ...key, permission })),
    ),
    keyArb.map((key) => ({ kind: "get" as const, ...key })),
    fc.record({ session: sessionArb, connection: connectionArb }).map((pair) => ({
      kind: "connected" as const,
      ...pair,
    })),
    sessionArb.map((session) => ({ kind: "endSession" as const, session })),
  ),
});

interface ModelEntry {
  readonly session: string;
  readonly connection: string;
  readonly permission: OperationPermission;
  readonly determinedAt: number;
}

describe("Property 12: Permission cache freshness", () => {
  it("returns a cached Operation_Permission exactly while fresh and not dropped", () => {
    fc.assert(
      fc.property(fc.array(stepArb, { maxLength: 40 }), (steps) => {
        const clock = { time: 1_000_000, now: () => clock.time };
        const cache = new PermissionCache(clock);
        const model = new Map<string, ModelEntry>();
        const keyOf = (k: {
          session: string;
          connection: string;
          target: string;
          operation: string;
        }) => `${k.session}|${k.connection}|${k.target}|${k.operation}`;

        for (const { gap, action } of steps) {
          clock.time += gap;
          switch (action.kind) {
            case "set":
              cache.set(
                action.session,
                action.connection,
                action.target,
                action.operation,
                action.permission,
              );
              model.set(keyOf(action), {
                session: action.session,
                connection: action.connection,
                permission: action.permission,
                determinedAt: clock.time,
              });
              break;
            case "get": {
              const entry = model.get(keyOf(action));
              const expected =
                entry !== undefined && clock.time - entry.determinedAt < PERMISSION_CACHE_EXPIRY_MS
                  ? entry.permission
                  : undefined;
              expect(
                cache.get(action.session, action.connection, action.target, action.operation),
              ).toBe(expected);
              break;
            }
            case "connected":
              cache.connected(action.session, action.connection);
              for (const [key, entry] of model) {
                if (entry.session === action.session && entry.connection === action.connection) {
                  model.delete(key);
                }
              }
              break;
            case "endSession":
              cache.endSession(action.session);
              for (const [key, entry] of model) {
                if (entry.session === action.session) {
                  model.delete(key);
                }
              }
              break;
          }
        }
      }),
      { numRuns: 200 },
    );
  });
});
