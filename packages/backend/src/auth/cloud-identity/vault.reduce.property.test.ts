// Feature: access-and-audit, Property 8: Vault transitions are a function of the event sequence.
// For all sequences of vault events, the vault state after folding them with `vaultReduce` is
// determined by the sequence alone (no clock or I/O), a `connect` after an `expire` or a
// `disconnect` restores a `connected` record, and an `expire` or a `disconnect` for an absent pair
// changes nothing (idempotent on absence).
//
// **Validates: Requirements 3.2, 3.6, 3.8**
//
// The checks:
// - Determinism: folding the same sequence twice, the second time with the system clock moved,
//   gives the same state, record by record and in the same order; no fold changes an earlier state
//   or an event.
// - A reference model, written apart from `vault.ts`, gives the state after every event: a
//   `connect` holds the event's record (Req 3.2) unless the Session belongs to another User; a
//   `renewed` replaces the credentials, issue time, and expiry of a `connected` record; an `expire`
//   turns a `connected` record into an `expired` one with the name and no credentials (Req 3.8); a
//   `disconnect` deletes the record and an `end-session` every record of the Session (Req 3.6); a
//   `sign-in-failed` deletes a `connected` record of its pair (Property 7) and touches nothing else.
// - A `connect` of the Session's User after an `expire` or a `disconnect` of the same pair holds a
//   `connected` record again, both where the sequence has it and in a forced sequence per pair.
// - An `expire` or a `disconnect` for a pair without a record returns the same state object.
import type { ConnectionId } from "@rackwalk/contract";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  arbVaultScenario,
  credentialTag,
  testCredentials,
  VAULT_CONNECTION_IDS,
  VAULT_SESSION_KEYS,
} from "../../../test/support/arb/vault-events.js";
import {
  type ConnectedVaultRecord,
  EMPTY_VAULT_STATE,
  type SessionKey,
  type UserId,
  type VaultEvent,
  type VaultRecord,
  type VaultState,
  vaultReduce,
} from "./vault.js";

// ---------------------------------------------------------------------------------------------
// Snapshots: plain data that two states can be compared by
// ---------------------------------------------------------------------------------------------

interface RecordSnapshot {
  readonly fields: readonly string[];
  readonly state: VaultRecord["state"];
  readonly identityName: string;
  readonly credentials?: string | undefined;
  readonly issuedAt?: number;
  readonly expiresAt?: number | "absent";
  readonly renewable?: boolean;
}

type StateSnapshot = readonly (readonly [
  SessionKey,
  UserId,
  readonly (readonly [ConnectionId, RecordSnapshot])[],
])[];

function snapshotRecord(record: VaultRecord): RecordSnapshot {
  const fields = Object.keys(record).sort();
  if (record.state === "expired") {
    return { fields, state: record.state, identityName: record.identityName };
  }
  return {
    fields,
    state: record.state,
    identityName: record.identityName,
    credentials: credentialTag(record.credentials),
    issuedAt: record.issuedAt,
    expiresAt: record.expiresAt ?? "absent",
    renewable: record.renewable,
  };
}

/** The state as plain data, in the iteration order of the maps. */
function snapshot(state: VaultState): StateSnapshot {
  return [...state].map(
    ([key, entry]) =>
      [
        key,
        entry.userId,
        [...entry.byConnection].map(([id, record]) => [id, snapshotRecord(record)] as const),
      ] as const,
  );
}

/** The state as plain data, sorted, for a comparison that ignores the order of the maps. */
function sortedSnapshot(state: VaultState): StateSnapshot {
  return snapshot(state)
    .map(
      ([key, userId, records]) =>
        [key, userId, [...records].sort(([a], [b]) => a.localeCompare(b))] as const,
    )
    .sort(([a], [b]) => a.localeCompare(b));
}

/** An event as plain data, to see that folding does not change it. */
function snapshotEvent(event: VaultEvent): unknown {
  switch (event.kind) {
    case "connect":
      return { ...event, record: snapshotRecord(event.record) };
    case "renewed":
      return { ...event, credentials: credentialTag(event.credentials) };
    default:
      return { ...event };
  }
}

function fold(events: readonly VaultEvent[]): VaultState {
  return events.reduce(vaultReduce, EMPTY_VAULT_STATE);
}

// ---------------------------------------------------------------------------------------------
// The reference model
// ---------------------------------------------------------------------------------------------

interface ModelSession {
  userId: UserId;
  records: Map<ConnectionId, VaultRecord>;
}

/** The vault that Property 8 and the `sign-in-failed` rule of Property 7 describe, kept mutable. */
class ModelVault {
  readonly sessions = new Map<SessionKey, ModelSession>();

  apply(event: VaultEvent): void {
    const session = this.sessions.get(event.key);
    switch (event.kind) {
      case "connect": {
        if (session === undefined) {
          this.sessions.set(event.key, {
            userId: event.userId,
            records: new Map([[event.connectionId, event.record]]),
          });
        } else if (session.userId === event.userId) {
          session.records.set(event.connectionId, event.record);
        }
        return;
      }
      case "end-session":
        this.sessions.delete(event.key);
        return;
      default:
        break;
    }
    const record = session?.records.get(event.connectionId);
    if (session === undefined || record === undefined) return;
    switch (event.kind) {
      case "renewed":
        if (record.state === "connected") {
          session.records.set(event.connectionId, {
            ...record,
            credentials: event.credentials,
            issuedAt: event.issuedAt,
            expiresAt: event.expiresAt,
          });
        }
        return;
      case "expire":
        if (record.state === "connected") {
          session.records.set(event.connectionId, {
            state: "expired",
            identityName: record.identityName,
          });
        }
        return;
      case "disconnect":
        this.remove(event.key, session, event.connectionId);
        return;
      case "sign-in-failed":
        if (record.state === "connected") this.remove(event.key, session, event.connectionId);
        return;
    }
  }

  private remove(key: SessionKey, session: ModelSession, connectionId: ConnectionId): void {
    session.records.delete(connectionId);
    if (session.records.size === 0) this.sessions.delete(key);
  }

  sortedSnapshot(): StateSnapshot {
    const state: VaultState = new Map(
      [...this.sessions].map(([key, s]) => [key, { userId: s.userId, byConnection: s.records }]),
    );
    return sortedSnapshot(state);
  }
}

// ---------------------------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------------------------

function pairOf(event: VaultEvent): readonly [SessionKey, ConnectionId] | undefined {
  return event.kind === "end-session" ? undefined : [event.key, event.connectionId];
}

describe("Property 8: Vault transitions are a function of the event sequence", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives the same state for the same sequence, whatever the clock, and changes no input", () => {
    fc.assert(
      fc.property(arbVaultScenario, fc.integer({ min: 0, max: 2 ** 40 }), (scenario, shift) => {
        const eventsBefore = scenario.events.map(snapshotEvent);

        // Every intermediate state stays as it was after a later event is folded in.
        let state = EMPTY_VAULT_STATE;
        const states: { state: VaultState; snap: StateSnapshot }[] = [];
        for (const event of scenario.events) {
          state = vaultReduce(state, event);
          states.push({ state, snap: snapshot(state) });
        }
        for (const { state: earlier, snap } of states) expect(snapshot(earlier)).toEqual(snap);
        expect(snapshot(EMPTY_VAULT_STATE)).toEqual([]);

        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.now() + shift + 1);
        const again = fold(scenario.events);
        vi.useRealTimers();

        expect(snapshot(again)).toEqual(snapshot(state));
        expect(scenario.events.map(snapshotEvent)).toEqual(eventsBefore);
      }),
    );
  });

  it("matches the reference model after every event", () => {
    fc.assert(
      fc.property(arbVaultScenario, (scenario) => {
        const model = new ModelVault();
        let state = EMPTY_VAULT_STATE;
        for (const event of scenario.events) {
          state = vaultReduce(state, event);
          model.apply(event);
          expect(sortedSnapshot(state)).toEqual(model.sortedSnapshot());
        }
      }),
    );
  });

  it("holds a connected record again when the Session's User connects after an expire or a disconnect", () => {
    fc.assert(
      fc.property(
        arbVaultScenario,
        fc.constantFrom(...VAULT_SESSION_KEYS),
        fc.constantFrom(...VAULT_CONNECTION_IDS),
        fc.constantFrom<"expire" | "disconnect">("expire", "disconnect"),
        fc.boolean(),
        (scenario, key, connectionId, ending, expiresFirst) => {
          // Where the sequence itself reconnects a pair.
          let state = EMPTY_VAULT_STATE;
          scenario.events.forEach((event, i) => {
            const before = state;
            state = vaultReduce(state, event);
            const previous = scenario.events[i - 1];
            if (
              event.kind === "connect" &&
              (previous?.kind === "expire" || previous?.kind === "disconnect") &&
              previous.key === event.key &&
              previous.connectionId === event.connectionId &&
              (before.get(event.key)?.userId ?? event.userId) === event.userId
            ) {
              expect(state.get(event.key)?.byConnection.get(event.connectionId)).toBe(event.record);
            }
          });

          // A forced reconnect of one pair after the sequence.
          const userId = state.get(key)?.userId ?? scenario.owners.get(key);
          if (userId === undefined) throw new Error("every Session key has an owner");
          const record = (tag: string): ConnectedVaultRecord => ({
            state: "connected",
            identityName: `identity ${tag}`,
            credentials: testCredentials(tag),
            issuedAt: 1_000,
            ...(expiresFirst ? { expiresAt: 2_000 } : {}),
            renewable: false,
          });
          const first = record("forced-first");
          const second = record("forced-second");
          const connected = vaultReduce(state, {
            kind: "connect",
            key,
            userId,
            connectionId,
            record: first,
          });
          const ended = vaultReduce(connected, { kind: ending, key, connectionId });
          const reconnected = vaultReduce(ended, {
            kind: "connect",
            key,
            userId,
            connectionId,
            record: second,
          });
          expect(connected?.get(key)?.byConnection.get(connectionId)).toBe(first);
          const afterEnding = ended?.get(key)?.byConnection.get(connectionId);
          if (ending === "expire") {
            expect(afterEnding).toEqual({ state: "expired", identityName: first.identityName });
          } else {
            expect(afterEnding).toBeUndefined();
          }
          expect(reconnected?.get(key)?.byConnection.get(connectionId)).toBe(second);
          expect(reconnected?.get(key)?.userId).toBe(userId);
        },
      ),
    );
  });

  it("returns the same state for an expire or a disconnect of a pair without a record", () => {
    fc.assert(
      fc.property(arbVaultScenario, (scenario) => {
        let state = EMPTY_VAULT_STATE;
        const checkAbsentPairs = (current: VaultState) => {
          for (const key of VAULT_SESSION_KEYS) {
            for (const connectionId of VAULT_CONNECTION_IDS) {
              if (current.get(key)?.byConnection.has(connectionId) === true) continue;
              expect(vaultReduce(current, { kind: "expire", key, connectionId })).toBe(current);
              expect(vaultReduce(current, { kind: "disconnect", key, connectionId })).toBe(current);
            }
          }
        };
        checkAbsentPairs(state);
        for (const event of scenario.events) {
          const before = state;
          state = vaultReduce(state, event);
          const pair = pairOf(event);
          if (
            (event.kind === "expire" || event.kind === "disconnect") &&
            pair !== undefined &&
            before.get(pair[0])?.byConnection.has(pair[1]) !== true
          ) {
            expect(state).toBe(before);
          }
        }
        checkAbsentPairs(state);
      }),
    );
  });
});
