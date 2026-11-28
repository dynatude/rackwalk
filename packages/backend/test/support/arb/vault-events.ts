// fast-check arbitraries for the Cloud_Identity vault (access-and-audit tasks.md, task 5.5;
// design.md, design choice 11, Properties 7, 8, and 9; Req 3.6, 3.7, 3.13).
//
// - `arbVaultScenario` gives the owners of a small pool of Session keys and a sequence of
//   VaultEvents (`src/auth/cloud-identity/vault.ts`) over that pool, for `vaultReduce` and
//   `readCredentials` (Properties 7 and 8). The pools are small (4 Session keys, 3 Users,
//   3 Cloud_Connections), so events meet the same pair often. Each Session key belongs to one User
//   for the whole scenario, and one User may own several Session keys, so that isolation between
//   two Sessions of the same User is tested too. Now and then a `connect` names another User than
//   the Session's owner (a foreign connect), which the reducer ignores.
// - The sequences hold every event kind, events for pairs that hold no record (absent pairs, which
//   the small pools and an empty start make common), and reconnects: an `expire`, a `disconnect`,
//   or an `end-session` of a pair directly followed by a `connect` of the same pair, so that
//   connects after expiry and after disconnect occur often.
// - Every CloudCredentials in a scenario is distinct and carries a unique tag
//   (`credentialTag`), so a property can tell which Session, User, and Cloud_Connection a
//   returned value came from. The credentials are built in `map`, so each generated scenario,
//   including each shrunk one, gets fresh objects.
// - Times are integer epoch milliseconds that never decrease along a sequence. Every `connect`
//   record with an expiry and every `renewed` event has its issue time before its expiry time,
//   with short spans (1 ms up to 10 minutes, where the 5-minute renewal lead gives way to half the
//   span) and long spans (up to 12 hours). Some `connect` records have no expiry.
// - `arbIssueExpiry` gives issue and expiry pairs alone for `renewAt` (Property 9), with the same
//   short and long spans, the spans 1 ms, 2 ms, and exactly 10 minutes, and epoch times up to 2035.
// - `arbVaultLookup` gives a Session key, a User, and a Cloud_Connection from the pools, so that
//   most lookups name another User, another Session, or another Cloud_Connection than the record.
//
// Nothing here is imported from `src/` code that is compiled into `dist/`.
import type { ConnectionId } from "@rackwalk/contract";
import fc from "fast-check";
import { CloudCredentials } from "../../../src/auth/cloud-identity/credentials.js";
import type {
  ConnectedVaultRecord,
  SessionKey,
  UserId,
  VaultEvent,
} from "../../../src/auth/cloud-identity/vault.js";

// ---------------------------------------------------------------------------------------------
// Pools
// ---------------------------------------------------------------------------------------------

/** The Session keys of every scenario: base64url SHA-256 values, as design choice 2 gives them. */
export const VAULT_SESSION_KEYS: readonly SessionKey[] = Object.freeze(
  [
    "q3Zt0vJ1c9yF2m8hXkP4bR7sW5nA6dE0gL1uT9oC2iM",
    "Hk8pW2xN5rV0bJ7cQ3mY9tF1sL6aG4dE8uZ0oI2nP5w",
    "Z1yX2wV3uT4sR5qP6oN7mL8kJ9iH0gF1eD2cB3aZ4y",
    "a0B1c2D3e4F5g6H7i8J9k0L1m2N3o4P5q6R7s8T9u0V",
  ].map((key) => key as SessionKey),
);

/** The Users of every scenario: the JSON of `[issuer, subject]` (design.md, Data Models). */
export const VAULT_USER_IDS: readonly UserId[] = Object.freeze(
  [
    ["https://login.example.com/realms/ops", "8d1f"],
    ["https://login.example.com/realms/ops", "2b7e"],
    ["https://sts.example.net", "8d1f"],
  ].map((pair) => JSON.stringify(pair) as UserId),
);

/** The Cloud_Connections of every scenario. */
export const VAULT_CONNECTION_IDS: readonly ConnectionId[] = Object.freeze(
  ["aws-prod", "azure-dev", "sim-1"].map((id) => id as ConnectionId),
);

/** Cloud_Identity names as providers report them. */
const IDENTITY_NAMES: readonly string[] = Object.freeze([
  "AWSReservedSSO_Operator/ana.ruiz",
  "ana.ruiz@example.com",
  "Simulated identity of Ana Ruiz",
  "Simulated identity of Bo Chen",
]);

function at<T>(pool: readonly T[], index: number): T {
  const value = pool[index % pool.length];
  if (value === undefined) throw new Error("vault-events: empty pool");
  return value;
}

// ---------------------------------------------------------------------------------------------
// Credentials
// ---------------------------------------------------------------------------------------------

/** The value inside every CloudCredentials of a scenario. */
export interface VaultTestCredential {
  /** Unique within a scenario. */
  readonly tag: string;
}

/** A CloudCredentials with the given tag. */
export function testCredentials(tag: string): CloudCredentials<VaultTestCredential> {
  return new CloudCredentials<VaultTestCredential>({ tag });
}

/** The tag of credentials built by this module, or `undefined` for any other value. */
export function credentialTag(credentials: CloudCredentials | undefined): string | undefined {
  const value = credentials?.reveal();
  if (typeof value !== "object" || value === null || !("tag" in value)) return undefined;
  return typeof value.tag === "string" ? value.tag : undefined;
}

// ---------------------------------------------------------------------------------------------
// Times
// ---------------------------------------------------------------------------------------------

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/** The span below which the renewal lead is half the span instead of 5 minutes. */
export const SHORT_SPAN_LIMIT_MS = 10 * MINUTE_MS;

/** The longest credential span that the arbitraries give. */
export const LONG_SPAN_MAX_MS = 12 * HOUR_MS;

/** Epoch milliseconds from 2020 to 2035. */
const arbEpoch: fc.Arbitrary<number> = fc.integer({
  min: Date.UTC(2020, 0, 1),
  max: Date.UTC(2035, 0, 1),
});

/**
 * The time from issue to expiry, always at least 1 ms: short (under 10 minutes), the edges 1 ms,
 * 2 ms, and exactly 10 minutes, or long (up to 12 hours).
 */
export const arbCredentialSpan: fc.Arbitrary<number> = fc.oneof(
  { arbitrary: fc.integer({ min: 1, max: SHORT_SPAN_LIMIT_MS - 1 }), weight: 3 },
  { arbitrary: fc.constantFrom(1, 2, SHORT_SPAN_LIMIT_MS), weight: 1 },
  { arbitrary: fc.integer({ min: SHORT_SPAN_LIMIT_MS + 1, max: LONG_SPAN_MAX_MS }), weight: 3 },
);

/** An issue time and an expiry time, the issue time strictly before the expiry time. */
export interface IssueExpiry {
  readonly issuedAt: number;
  readonly expiresAt: number;
}

/** Issue and expiry pairs for `renewAt` (Property 9). */
export const arbIssueExpiry: fc.Arbitrary<IssueExpiry> = fc
  .tuple(arbEpoch, arbCredentialSpan)
  .map(([issuedAt, span]) => ({ issuedAt, expiresAt: issuedAt + span }));

/** The time between two steps of a scenario: often 0, else up to a day. */
const arbStepGap: fc.Arbitrary<number> = fc.oneof(
  { arbitrary: fc.constant(0), weight: 1 },
  { arbitrary: fc.integer({ min: 1, max: 15 * MINUTE_MS }), weight: 3 },
  { arbitrary: fc.integer({ min: 15 * MINUTE_MS, max: 24 * HOUR_MS }), weight: 1 },
);

// ---------------------------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------------------------

/** How a reconnect step ends the pair before connecting it again. */
type ReconnectEnding = "expire" | "disconnect" | "end-session";

type StepKind =
  | "connect"
  | "foreign-connect"
  | "renewed"
  | "expire"
  | "disconnect"
  | "end-session"
  | "sign-in-failed"
  | "reconnect";

/** One step of a scenario as data; `map` turns it into one or two VaultEvents. */
interface StepPlan {
  readonly kind: StepKind;
  readonly session: number;
  readonly connection: number;
  /** For a foreign connect: an offset, 1 or more, from the owner to another User. */
  readonly foreignOffset: number;
  readonly ending: ReconnectEnding;
  readonly gap: number;
  /** The span of the credentials, or `null` for credentials without an expiry. */
  readonly span: number | null;
  readonly renewable: boolean;
  readonly name: number;
}

const arbStepKind: fc.Arbitrary<StepKind> = fc.oneof(
  { arbitrary: fc.constant<StepKind>("connect"), weight: 5 },
  { arbitrary: fc.constant<StepKind>("foreign-connect"), weight: 1 },
  { arbitrary: fc.constant<StepKind>("renewed"), weight: 2 },
  { arbitrary: fc.constant<StepKind>("expire"), weight: 2 },
  { arbitrary: fc.constant<StepKind>("disconnect"), weight: 2 },
  { arbitrary: fc.constant<StepKind>("end-session"), weight: 1 },
  { arbitrary: fc.constant<StepKind>("sign-in-failed"), weight: 1 },
  { arbitrary: fc.constant<StepKind>("reconnect"), weight: 2 },
);

const arbStepPlan: fc.Arbitrary<StepPlan> = fc.record({
  kind: arbStepKind,
  session: fc.nat({ max: VAULT_SESSION_KEYS.length - 1 }),
  connection: fc.nat({ max: VAULT_CONNECTION_IDS.length - 1 }),
  foreignOffset: fc.integer({ min: 1, max: VAULT_USER_IDS.length - 1 }),
  ending: fc.constantFrom<ReconnectEnding>("expire", "disconnect", "end-session"),
  gap: arbStepGap,
  span: fc.option(arbCredentialSpan, { nil: null, freq: 4 }),
  renewable: fc.boolean(),
  name: fc.nat({ max: IDENTITY_NAMES.length - 1 }),
});

/** At most this many steps per scenario; a reconnect step gives two events. */
export const MAX_VAULT_STEPS = 30;

/** The Users that own the Session keys and the events of one scenario. */
export interface VaultScenario {
  /** The owner of each Session key of `VAULT_SESSION_KEYS`; one User may own several keys. */
  readonly owners: ReadonlyMap<SessionKey, UserId>;
  /** The events in order; the times along them never decrease. */
  readonly events: readonly VaultEvent[];
}

/** Turns step plans into events, with fresh, uniquely tagged credentials. */
function eventsOf(
  start: number,
  ownerIndexes: readonly number[],
  plans: readonly StepPlan[],
): VaultEvent[] {
  const events: VaultEvent[] = [];
  let now = start;
  let issued = 0;
  const nextCredentials = () => testCredentials(`cred-${issued++}`);

  plans.forEach((plan) => {
    now += plan.gap;
    const key = at(VAULT_SESSION_KEYS, plan.session);
    const connectionId = at(VAULT_CONNECTION_IDS, plan.connection);
    const ownerIndex = at(ownerIndexes, plan.session);

    const connect = (userIndex: number): VaultEvent => {
      const record: ConnectedVaultRecord = {
        state: "connected",
        identityName: at(IDENTITY_NAMES, plan.name),
        credentials: nextCredentials(),
        issuedAt: now,
        ...(plan.span === null ? {} : { expiresAt: now + plan.span }),
        renewable: plan.renewable,
      };
      return { kind: "connect", key, userId: at(VAULT_USER_IDS, userIndex), connectionId, record };
    };

    switch (plan.kind) {
      case "connect":
        events.push(connect(ownerIndex));
        return;
      case "foreign-connect":
        events.push(connect(ownerIndex + plan.foreignOffset));
        return;
      case "renewed":
        events.push({
          kind: "renewed",
          key,
          connectionId,
          credentials: nextCredentials(),
          issuedAt: now,
          expiresAt: now + (plan.span ?? SHORT_SPAN_LIMIT_MS),
        });
        return;
      case "expire":
      case "disconnect":
      case "sign-in-failed":
        events.push({ kind: plan.kind, key, connectionId });
        return;
      case "end-session":
        events.push({ kind: "end-session", key });
        return;
      case "reconnect":
        events.push(
          plan.ending === "end-session"
            ? { kind: "end-session", key }
            : { kind: plan.ending, key, connectionId },
        );
        events.push(connect(ownerIndex));
        return;
    }
  });
  return events;
}

/**
 * Owners for the Session keys and a sequence of up to `MAX_VAULT_STEPS` steps over the pools,
 * empty at times and of the full length at times.
 */
export const arbVaultScenario: fc.Arbitrary<VaultScenario> = fc
  .record({
    start: arbEpoch,
    ownerIndexes: fc.array(fc.nat({ max: VAULT_USER_IDS.length - 1 }), {
      minLength: VAULT_SESSION_KEYS.length,
      maxLength: VAULT_SESSION_KEYS.length,
    }),
    plans: fc.oneof(
      { arbitrary: fc.array(arbStepPlan, { maxLength: MAX_VAULT_STEPS }), weight: 4 },
      {
        arbitrary: fc.array(arbStepPlan, {
          minLength: MAX_VAULT_STEPS,
          maxLength: MAX_VAULT_STEPS,
        }),
        weight: 1,
      },
    ),
  })
  .map(({ start, ownerIndexes, plans }) => ({
    owners: new Map(
      VAULT_SESSION_KEYS.map((key, i) => [key, at(VAULT_USER_IDS, at(ownerIndexes, i))] as const),
    ),
    events: eventsOf(start, ownerIndexes, plans),
  }));

/** The event sequences of `arbVaultScenario` alone. */
export const arbVaultEvents: fc.Arbitrary<readonly VaultEvent[]> = arbVaultScenario.map(
  (scenario) => scenario.events,
);

/** A lookup of the vault: a Session key, a User, and a Cloud_Connection from the pools. */
export interface VaultLookup {
  readonly key: SessionKey;
  readonly userId: UserId;
  readonly connectionId: ConnectionId;
}

/** Lookups over the pools; most name a Session, User, or Cloud_Connection that holds nothing. */
export const arbVaultLookup: fc.Arbitrary<VaultLookup> = fc.record({
  key: fc.constantFrom(...VAULT_SESSION_KEYS),
  userId: fc.constantFrom(...VAULT_USER_IDS),
  connectionId: fc.constantFrom(...VAULT_CONNECTION_IDS),
});

/** Every lookup over the pools, for exhaustive checks after a scenario. */
export const ALL_VAULT_LOOKUPS: readonly VaultLookup[] = Object.freeze(
  VAULT_SESSION_KEYS.flatMap((key) =>
    VAULT_USER_IDS.flatMap((userId) =>
      VAULT_CONNECTION_IDS.map((connectionId) => ({ key, userId, connectionId })),
    ),
  ),
);
