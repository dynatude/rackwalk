// Property test of reader selection (keyless-connections tasks.md, task 13.4; design choice 7;
// regression test 3 of decisions.md).
//
// Feature: keyless-connections, Property 7: Reader selection, pause, and resume
// **Validates: Requirements 2.11, 2.12, 2.13, 3.3, 3.8**
//
// The scenarios of `arbReaderScenario` (one Quick_Connect Cloud_Connection on AWS or Azure, events
// over a pool of Sessions) are mapped onto ReaderEvents, with `qualifies` from
// `isQualifyingCloudIdentity` on connect and, on Azure, again on renewal. A reference model keeps
// the connected Sessions with their connect times and qualifying outcomes; after every event the
// ReaderState must hold exactly the reader that Property 7 names. A model of `tick` sends one
// inventory read and one Activity read per tick with the reader's credentials, which the readers
// shell asks for at each call; the reads are checked against the model.
//
// The last property replays the preservation golden data of `credentialsFor`
// (`test/support/preservation/vault-credentials-for.json`) through a vault whose notices drive
// `readerReduce`, as the readers shell will subscribe to them: the answers stay F's, and the reader
// is always a Session that the vault lists as connected.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CloudConnection, ConnectionId } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbReaderScenario,
  type QuickConnectTarget,
  type ReaderIdentity,
  type ReaderEvent as ScenarioEvent,
} from "../../test/support/arb/keyless.js";
import {
  ALL_VAULT_LOOKUPS,
  credentialTag,
  testCredentials,
  VAULT_CONNECTION_IDS,
  VAULT_SESSION_KEYS,
  VAULT_USER_IDS,
} from "../../test/support/arb/vault-events.js";
import { FakeTime } from "../../test/support/fake-runtime.js";
import { type GoldenFile, PRESERVATION_DIRECTORY } from "../../test/support/preservation.js";
import {
  CloudIdentityVault,
  type SessionKey,
  type UserId,
  type VaultEvent,
  type VaultNotice,
} from "../auth/cloud-identity/vault.js";
import { isQualifyingCloudIdentity, type QualifyingCandidate } from "./qualifying.js";
import {
  EMPTY_READER_STATE,
  isNoReader,
  type ReaderEvent,
  type ReaderState,
  readerOf,
  readerReduce,
} from "./reading-identities.js";

const CONNECTION = "quick-1" as ConnectionId;

// ---------------------------------------------------------------------------------------------
// Mapping scenario events onto ReaderEvents
// ---------------------------------------------------------------------------------------------

function connectionOf(target: QuickConnectTarget): CloudConnection {
  const options =
    target.adapterType === "aws"
      ? { accountId: target.accountId, roleName: target.roleName }
      : { tenantId: target.tenantId, subscriptionId: target.subscriptionId };
  return {
    adapterType: target.adapterType,
    connectionKind: "quick-connect",
    cloudSignIn: { options },
  } as unknown as CloudConnection;
}

function candidateOf(target: QuickConnectTarget, identity: ReaderIdentity): QualifyingCandidate {
  if (identity.adapterType === "aws") {
    return { provider: "aws", accountId: identity.accountId, roleName: identity.roleName };
  }
  return {
    provider: "azure",
    tenantId: identity.tenantId,
    permissions: {
      subscriptionId: target.adapterType === "azure" ? target.subscriptionId : "",
      permissions: identity.permissions,
    },
  };
}

function userOf(session: SessionKey): UserId {
  return VAULT_USER_IDS[VAULT_SESSION_KEYS.indexOf(session) % VAULT_USER_IDS.length] as UserId;
}

/** One connected Session in the reference model. */
interface ModelEntry {
  readonly connectedAt: number;
  readonly qualifies: boolean;
  readonly identity: ReaderIdentity;
  /** The tag of the credentials that the vault holds for the Session. */
  readonly tag: string;
}

/** The reference model: the connected Sessions of the Quick_Connect Cloud_Connection. */
type Model = Map<SessionKey, ModelEntry>;

/**
 * Applies one scenario event to the model and gives the ReaderEvent that the readers shell sends.
 * Renewals give fresh credentials; the qualifying check runs again on Azure only.
 */
function step(
  target: QuickConnectTarget,
  model: Model,
  event: ScenarioEvent,
  index: number,
): ReaderEvent {
  const connection = connectionOf(target);
  switch (event.kind) {
    case "connect": {
      const qualifies = isQualifyingCloudIdentity(connection, candidateOf(target, event.identity));
      model.set(event.session, {
        connectedAt: event.at,
        qualifies,
        identity: event.identity,
        tag: `cred-${index}`,
      });
      return {
        kind: "connect",
        connectionId: CONNECTION,
        key: event.session,
        userId: userOf(event.session),
        identityName: event.identityName,
        connectedAt: event.at,
        qualifies,
      };
    }
    case "renew": {
      const entry = model.get(event.session);
      let qualifies = entry?.qualifies ?? false;
      if (entry !== undefined) {
        let identity = entry.identity;
        if (identity.adapterType === "azure" && event.permissions !== undefined) {
          identity = { ...identity, permissions: event.permissions };
          qualifies = isQualifyingCloudIdentity(connection, candidateOf(target, identity));
        }
        model.set(event.session, { ...entry, identity, qualifies, tag: `cred-${index}` });
      }
      return { kind: "renew", connectionId: CONNECTION, key: event.session, qualifies };
    }
    case "disconnect":
    case "expire":
      model.delete(event.session);
      return { kind: event.kind, connectionId: CONNECTION, key: event.session };
    case "end-session":
      model.delete(event.session);
      return { kind: "end-session", key: event.session };
  }
}

/** The Qualifying_Cloud_Identity connected first, ties broken by Session key. */
function firstQualifying(model: Model): SessionKey | undefined {
  let first: [SessionKey, ModelEntry] | undefined;
  for (const [key, entry] of model) {
    if (!entry.qualifies) continue;
    if (
      first === undefined ||
      entry.connectedAt < first[1].connectedAt ||
      (entry.connectedAt === first[1].connectedAt && key < first[0])
    ) {
      first = [key, entry];
    }
  }
  return first?.[0];
}

// ---------------------------------------------------------------------------------------------
// The tick model
// ---------------------------------------------------------------------------------------------

interface SentRead {
  readonly purpose: "inventory" | "activity";
  readonly tag: string;
}

/**
 * One scheduler tick of the Quick_Connect Cloud_Connection: `{ outcome: "no-reader" }` without a
 * request in No_Reader, otherwise an inventory read and an Activity read signed with the
 * credentials that `readerCredentials` gives for the reader at each call.
 */
function tick(
  state: ReaderState,
  readerCredentials: (key: SessionKey) => string | undefined,
): readonly SentRead[] {
  const reader = readerOf(state, CONNECTION);
  if (reader === undefined) return [];
  return (["inventory", "activity"] as const).flatMap((purpose) => {
    const tag = readerCredentials(reader.key);
    return tag === undefined ? [] : [{ purpose, tag }];
  });
}

// ---------------------------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------------------------

describe("Property 7: Reader selection, pause, and resume", () => {
  it("keeps one Qualifying_Cloud_Identity of a live Session as reader, hands over to the one connected first, and reads only under it", () => {
    fc.assert(
      fc.property(arbReaderScenario, ({ target, events }) => {
        const model: Model = new Map();
        let state = EMPTY_READER_STATE;
        let previous: SessionKey | undefined;
        for (const [index, event] of events.entries()) {
          state = readerReduce(state, step(target, model, event, index));
          const reader = readerOf(state, CONNECTION);

          // At most one reader, a Qualifying_Cloud_Identity that a live Session holds.
          if (reader !== undefined) {
            expect(model.get(reader.key)?.qualifies).toBe(true);
          }
          // Unchanged while it stays connected and qualifying; otherwise the one connected first.
          const kept = previous !== undefined && model.get(previous)?.qualifies === true;
          expect(reader?.key).toBe(kept ? previous : firstQualifying(model));
          // No_Reader exactly while no Session holds a Qualifying_Cloud_Identity.
          const anyQualifying = [...model.values()].some((entry) => entry.qualifies);
          expect(isNoReader(state, CONNECTION)).toBe(!anyQualifying);
          // The state holds only the connected Sessions.
          expect(new Set(state.get(CONNECTION)?.candidates.keys() ?? [])).toEqual(
            new Set(model.keys()),
          );

          // Reads: none in No_Reader, every one with the reader's own current credentials.
          const reads = tick(state, (key) => model.get(key)?.tag);
          // Reads resume at the first tick after a Qualifying_Cloud_Identity connects.
          if (reader === undefined) {
            expect(reads).toEqual([]);
          } else {
            const tag = model.get(reader.key)?.tag;
            expect(reads).toEqual([
              { purpose: "inventory", tag },
              { purpose: "activity", tag },
            ]);
          }
          previous = reader?.key;
        }
      }),
      { numRuns: 200 },
    );
  });

  it("reads under no Cloud_Identity that does not qualify, whatever the events", () => {
    fc.assert(
      fc.property(arbReaderScenario, ({ target, events }) => {
        const model: Model = new Map();
        let state = EMPTY_READER_STATE;
        for (const [index, event] of events.entries()) {
          state = readerReduce(state, step(target, model, event, index));
          const tags = new Map([...model].map(([key, entry]) => [entry.tag, key]));
          for (const read of tick(state, (key) => model.get(key)?.tag)) {
            const owner = tags.get(read.tag);
            expect(owner).toBeDefined();
            expect(model.get(owner as SessionKey)?.qualifies).toBe(true);
          }
        }
      }),
      { numRuns: 200 },
    );
  });

  it("enters No_Reader when the last Qualifying_Cloud_Identity ends and reads again when one connects", () => {
    const target: QuickConnectTarget = {
      adapterType: "aws",
      accountId: "111122223333",
      roleName: "RackwalkReadOnly",
    };
    const [a, b] = VAULT_SESSION_KEYS as [SessionKey, SessionKey];
    const qualifying: ReaderIdentity = {
      adapterType: "aws",
      accountId: target.accountId,
      roleName: target.roleName,
    };
    const other: ReaderIdentity = { ...qualifying, roleName: "Operator" };
    const events: ScenarioEvent[] = [
      { kind: "connect", at: 1, session: a, identityName: "a", identity: qualifying },
      { kind: "connect", at: 2, session: b, identityName: "b", identity: other },
      { kind: "expire", at: 3, session: a },
      { kind: "connect", at: 4, session: a, identityName: "a", identity: qualifying },
    ];
    const model: Model = new Map();
    let state = EMPTY_READER_STATE;
    const readsAfter = events.map((event, index) => {
      state = readerReduce(state, step(target, model, event, index));
      return tick(state, (key) => model.get(key)?.tag).length;
    });
    expect(readsAfter).toEqual([2, 2, 0, 2]);
    expect(readerOf(state, CONNECTION)?.key).toBe(a);
  });
});

// ---------------------------------------------------------------------------------------------
// credentialsFor stays F's (regression test 3; criterion 3.3)
// ---------------------------------------------------------------------------------------------

type EncodedVaultEvent = Record<string, unknown>;

function decodedVaultEvent(encoded: EncodedVaultEvent): VaultEvent {
  if (encoded["kind"] !== "connect") return encoded as unknown as VaultEvent;
  const { tag, ...record } = encoded["record"] as Record<string, unknown> & { tag: string };
  return {
    ...(encoded as object),
    record: { ...record, credentials: testCredentials(tag) },
  } as unknown as VaultEvent;
}

/** The ReaderEvent that the readers shell sends for a vault notice; every identity qualifies. */
function readerEventOf(vault: CloudIdentityVault, notice: VaultNotice): ReaderEvent | undefined {
  const { key, connectionId } = notice;
  switch (notice.kind) {
    case "connected": {
      const connected = vault.connectedOf(connectionId).find((entry) => entry.key === key);
      if (connected === undefined) return undefined;
      return {
        kind: "connect",
        connectionId,
        key,
        userId: notice.userId,
        identityName: notice.identityName,
        connectedAt: connected.connectedAt,
        qualifies: true,
      };
    }
    case "expired":
      return { kind: "expire", connectionId, key };
    case "removed":
      return { kind: "disconnect", connectionId, key };
    case "renewed":
      return { kind: "renew", connectionId, key, qualifies: true };
    case "renewal-failed":
      return undefined;
  }
}

async function replay(encoded: readonly EncodedVaultEvent[]): Promise<string[][]> {
  const events = encoded.map(decodedVaultEvent);
  const first = events.find((event) => event.kind === "connect");
  const time = new FakeTime(first?.kind === "connect" ? first.record.issuedAt : 0);
  let state = EMPTY_READER_STATE;
  const vault: CloudIdentityVault = new CloudIdentityVault({
    clock: time,
    timers: time,
    connections: () => [],
    flowFor: () => undefined,
    onNotice: (notice) => {
      const event = readerEventOf(vault, notice);
      if (event !== undefined) state = readerReduce(state, event);
    },
  });
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  const checkReaders = () => {
    for (const connectionId of VAULT_CONNECTION_IDS) {
      const reader = readerOf(state, connectionId);
      const connected = vault.connectedOf(connectionId);
      // The reader is a connected Session, the one connected first where it was kept or chosen.
      expect(reader === undefined).toBe(connected.length === 0);
      if (reader !== undefined) {
        expect(connected.map((entry) => entry.key)).toContain(reader.key);
        expect(vault.readerCredentials(reader.key, connectionId)).toBeDefined();
      }
    }
  };
  const readable = () =>
    ALL_VAULT_LOOKUPS.flatMap(({ key, userId, connectionId }) => {
      const tag = credentialTag(vault.credentialsFor(key, userId, connectionId));
      return tag === undefined
        ? []
        : [
            `s${VAULT_SESSION_KEYS.indexOf(key)}/u${VAULT_USER_IDS.indexOf(userId)}/c${VAULT_CONNECTION_IDS.indexOf(connectionId)}=${tag}`,
          ];
    });
  const after: string[][] = [];
  for (const event of events) {
    if (event.kind === "connect") {
      if (event.record.issuedAt > time.now()) time.advance(event.record.issuedAt - time.now());
      await flush();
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
    } else if (event.kind === "disconnect") {
      await vault.disconnect(event.key, event.connectionId);
    } else if (event.kind === "end-session") {
      await vault.endSession(event.key);
    }
    checkReaders();
    after.push(readable());
  }
  return after;
}

describe("Property 7: Operations isolation with reader selection", () => {
  it("gives the credentialsFor answers of the preservation golden data while notices drive reader selection", async () => {
    const file = JSON.parse(
      readFileSync(join(PRESERVATION_DIRECTORY, "vault-credentials-for.json"), "utf8"),
    ) as GoldenFile;
    expect(file.cases.length).toBeGreaterThan(0);
    for (const recorded of file.cases) {
      const output = await replay(recorded.input as EncodedVaultEvent[]);
      expect(output).toEqual(recorded.output);
    }
  });
});
