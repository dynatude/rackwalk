// Feature: access-and-audit, Property 7: The Cloud_Identity vault keeps each User's credentials to
// that User and Cloud_Connection.
// For all sequences of vault events and any Session key, User identity, and Cloud_Connection
// identifier, `credentialsFor(key, userId, connectionId)` returns credentials exactly when the
// vault holds a `connected` record for that key and Cloud_Connection whose Session belongs to that
// User, and never the credentials of another Session, another User, or another Cloud_Connection;
// and a `disconnect`, an `end-session`, an `expire`, or a `sign-in-failed` event leaves no
// readable credentials for the pair it names.
//
// **Validates: Requirements 3.5, 3.6, 3.11, 3.13**
//
// The reference model below shares no code with `vault.ts`. It keeps, per Session key, the User
// whom the Session belongs to and, per Cloud_Connection, the tag of the connected credentials or
// `null` for an expired Cloud_Identity. A Session belongs to the User of the first `connect` into
// it while it holds no record, and holds no owner once its last record is gone (design.md, Data
// Models: a Session without records has no entry). A `connect` that names another User than the
// owner is ignored (Req 3.13). Separately from the model, every credential handed out is traced to
// the event that issued it, so a returned value is checked to come from the same Session, the same
// User, and the same Cloud_Connection as the lookup.
//
// The pure core (`vaultReduce` with `readCredentials`) is checked after every event against every
// lookup over the pools. The shell (`CloudIdentityVault.credentialsFor`) is checked the same way
// for the events that it applies directly: connect, disconnect, and the end of a Session.
import type { ConnectionId } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ALL_VAULT_LOOKUPS,
  arbVaultLookup,
  arbVaultScenario,
  credentialTag,
  VAULT_CONNECTION_IDS,
  VAULT_USER_IDS,
  type VaultLookup,
} from "../../../test/support/arb/vault-events.js";
import { FakeTime } from "../../../test/support/fake-runtime.js";
import {
  CloudIdentityVault,
  EMPTY_VAULT_STATE,
  readCredentials,
  type SessionKey,
  type UserId,
  type VaultEvent,
  type VaultState,
  vaultReduce,
} from "./vault.js";

// ---------------------------------------------------------------------------------------------
// Reference model
// ---------------------------------------------------------------------------------------------

interface ModelSession {
  readonly owner: UserId;
  /** Per Cloud_Connection: the tag of the connected credentials, or `null` when expired. */
  readonly records: Map<ConnectionId, string | null>;
}

/** Where one credential tag came from. */
interface Origin {
  readonly key: SessionKey;
  readonly userId: UserId;
  readonly connectionId: ConnectionId;
}

class Model {
  readonly sessions = new Map<SessionKey, ModelSession>();
  readonly origins = new Map<string, Origin>();

  /** The tag that a lookup must return under Property 7, or `undefined` for none. */
  expected({ key, userId, connectionId }: VaultLookup): string | undefined {
    const session = this.sessions.get(key);
    if (session === undefined || session.owner !== userId) return undefined;
    return session.records.get(connectionId) ?? undefined;
  }

  #dropIfEmpty(key: SessionKey): void {
    if (this.sessions.get(key)?.records.size === 0) this.sessions.delete(key);
  }

  apply(event: VaultEvent): void {
    switch (event.kind) {
      case "connect": {
        const tag = tagOf(event.record.credentials);
        const session = this.sessions.get(event.key);
        if (session !== undefined && session.owner !== event.userId) return;
        const target = session ?? { owner: event.userId, records: new Map() };
        target.records.set(event.connectionId, tag);
        this.sessions.set(event.key, target);
        this.origins.set(tag, {
          key: event.key,
          userId: event.userId,
          connectionId: event.connectionId,
        });
        return;
      }
      case "renewed": {
        const session = this.sessions.get(event.key);
        const current = session?.records.get(event.connectionId);
        if (session === undefined || current === undefined || current === null) return;
        const tag = tagOf(event.credentials);
        session.records.set(event.connectionId, tag);
        this.origins.set(tag, {
          key: event.key,
          userId: session.owner,
          connectionId: event.connectionId,
        });
        return;
      }
      case "expire": {
        const session = this.sessions.get(event.key);
        if (session?.records.has(event.connectionId)) session.records.set(event.connectionId, null);
        return;
      }
      case "disconnect":
        this.sessions.get(event.key)?.records.delete(event.connectionId);
        this.#dropIfEmpty(event.key);
        return;
      case "sign-in-failed": {
        // A failed Cloud_Sign_In leaves no readable credentials for the pair; an expired record
        // stays expired.
        const session = this.sessions.get(event.key);
        if (typeof session?.records.get(event.connectionId) === "string") {
          session?.records.delete(event.connectionId);
          this.#dropIfEmpty(event.key);
        }
        return;
      }
      case "end-session":
        this.sessions.delete(event.key);
        return;
    }
  }
}

function tagOf(credentials: Parameters<typeof credentialTag>[0]): string {
  const tag = credentialTag(credentials);
  if (tag === undefined) throw new Error("vault isolation: credentials without a test tag");
  return tag;
}

// ---------------------------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------------------------

type Read = (lookup: VaultLookup) => ReturnType<typeof readCredentials>;

/** Every clause of Property 7 for every lookup over the pools, after one event. */
function checkAllLookups(read: Read, model: Model): void {
  for (const lookup of ALL_VAULT_LOOKUPS) {
    const returned = read(lookup);
    const tag = credentialTag(returned);
    // Exactly when the model holds a connected record of the pair owned by the User.
    expect(tag).toBe(model.expected(lookup));
    if (returned === undefined) continue;
    // Never the credentials of another Session, another User, or another Cloud_Connection.
    expect(tag).toBeDefined();
    expect(model.origins.get(tag as string)).toStrictEqual({
      key: lookup.key,
      userId: lookup.userId,
      connectionId: lookup.connectionId,
    });
  }
}

/** The pairs whose credentials a removal event must leave unreadable, for every User. */
function removedPairs(event: VaultEvent): { key: SessionKey; connections: ConnectionId[] } | null {
  switch (event.kind) {
    case "disconnect":
    case "expire":
    case "sign-in-failed":
      return { key: event.key, connections: [event.connectionId] };
    case "end-session":
      return { key: event.key, connections: [...VAULT_CONNECTION_IDS] };
    default:
      return null;
  }
}

function checkRemoval(read: Read, event: VaultEvent): void {
  const removed = removedPairs(event);
  if (removed === null) return;
  for (const userId of VAULT_USER_IDS) {
    for (const connectionId of removed.connections) {
      expect(read({ key: removed.key, userId, connectionId })).toBeUndefined();
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------------------------

describe("Feature: access-and-audit, Property 7: The Cloud_Identity vault keeps each User's credentials to that User and Cloud_Connection", () => {
  it("vaultReduce and readCredentials give each pair's credentials only to its owner, after every event", () => {
    fc.assert(
      fc.property(arbVaultScenario, ({ events }) => {
        const model = new Model();
        let state: VaultState = EMPTY_VAULT_STATE;
        const read: Read = ({ key, userId, connectionId }) =>
          readCredentials(state, key, userId, connectionId);
        checkAllLookups(read, model);
        for (const event of events) {
          state = vaultReduce(state, event);
          model.apply(event);
          checkAllLookups(read, model);
          checkRemoval(read, event);
        }
      }),
      { numRuns: 300 },
    );
  });

  it("a random lookup after a scenario matches the model and the origin of its credentials", () => {
    fc.assert(
      fc.property(arbVaultScenario, arbVaultLookup, ({ events }, lookup) => {
        const model = new Model();
        let state: VaultState = EMPTY_VAULT_STATE;
        for (const event of events) {
          state = vaultReduce(state, event);
          model.apply(event);
        }
        const returned = readCredentials(state, lookup.key, lookup.userId, lookup.connectionId);
        expect(credentialTag(returned)).toBe(model.expected(lookup));
        if (returned !== undefined) {
          // `fc.record` builds `lookup` with a null prototype; compare a plain copy.
          expect(model.origins.get(tagOf(returned))).toStrictEqual({
            key: lookup.key,
            userId: lookup.userId,
            connectionId: lookup.connectionId,
          });
        }
      }),
      { numRuns: 200 },
    );
  });

  it("CloudIdentityVault.credentialsFor keeps the same isolation for connect, disconnect, and Session end", async () => {
    await fc.assert(
      fc.asyncProperty(arbVaultScenario, async ({ events }) => {
        const shellEvents = events.filter(
          (event) =>
            event.kind === "connect" || event.kind === "disconnect" || event.kind === "end-session",
        );
        const first = shellEvents.find((event) => event.kind === "connect");
        const time = new FakeTime(first?.kind === "connect" ? first.record.issuedAt : 0);
        const vault = new CloudIdentityVault({
          clock: time,
          timers: time,
          connections: () => [],
          flowFor: () => undefined,
        });
        const model = new Model();
        const read: Read = ({ key, userId, connectionId }) =>
          vault.credentialsFor(key, userId, connectionId);
        for (const event of shellEvents) {
          switch (event.kind) {
            case "connect": {
              const { record } = event;
              vault.connect(
                event.key,
                event.userId,
                event.connectionId,
                {
                  kind: "connected",
                  identityName: record.identityName,
                  credentials: record.credentials,
                  ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt }),
                  renewable: record.renewable,
                },
                record.issuedAt,
              );
              break;
            }
            case "disconnect":
              await vault.disconnect(event.key, event.connectionId);
              break;
            case "end-session":
              await vault.endSession(event.key);
              break;
            default:
              break;
          }
          model.apply(event);
          checkAllLookups(read, model);
          checkRemoval(read, event);
        }
      }),
      { numRuns: 150 },
    );
  });

  it("generates readable credentials, lookups by other Users, Sessions, and Cloud_Connections, and every removal kind", () => {
    const scenarios = fc.sample(arbVaultScenario, { numRuns: 300, seed: 7_007 });
    let readable = 0;
    let otherUserOfOwnedPair = 0;
    let sameUserOtherSession = 0;
    let ignoredForeignConnect = 0;
    const removalKinds = new Set<string>();
    for (const { events } of scenarios) {
      const model = new Model();
      for (const event of events) {
        if (event.kind === "connect") {
          const owner = model.sessions.get(event.key)?.owner;
          if (owner !== undefined && owner !== event.userId) ignoredForeignConnect++;
        }
        model.apply(event);
        if (removedPairs(event) !== null) removalKinds.add(event.kind);
      }
      for (const lookup of ALL_VAULT_LOOKUPS) {
        const session = model.sessions.get(lookup.key);
        const tag = session?.records.get(lookup.connectionId);
        if (typeof tag !== "string" || session === undefined) continue;
        if (session.owner === lookup.userId) {
          readable++;
          // The same User looking in another of the pools' Sessions for this Cloud_Connection.
          for (const [otherKey, other] of model.sessions) {
            if (otherKey !== lookup.key && other.owner === lookup.userId) sameUserOtherSession++;
          }
        } else {
          otherUserOfOwnedPair++;
        }
      }
    }
    expect(readable).toBeGreaterThan(0);
    expect(otherUserOfOwnedPair).toBeGreaterThan(0);
    expect(sameUserOtherSession).toBeGreaterThan(0);
    expect(ignoredForeignConnect).toBeGreaterThan(0);
    expect([...removalKinds].sort()).toStrictEqual([
      "disconnect",
      "end-session",
      "expire",
      "sign-in-failed",
    ]);
  });
});
