// Sanity checks of the vault event arbitraries (access-and-audit task 5.5). They check that the
// scenarios hold every event kind, keep each Session key with one owner apart from the foreign
// connects, use every Session key, User, and Cloud_Connection, hit absent pairs, and connect again
// after an expiry and after a disconnect; that the credentials of a scenario are distinct and
// uniquely tagged; that times never decrease and every issue time lies before its expiry time with
// short and long spans; and that the lookups cover the pools. Properties 7 to 9 (tasks 5.6 to 5.8)
// are not here.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  EMPTY_VAULT_STATE,
  type VaultEvent,
  type VaultState,
  vaultReduce,
} from "../src/auth/cloud-identity/vault.js";
import {
  ALL_VAULT_LOOKUPS,
  arbIssueExpiry,
  arbVaultLookup,
  arbVaultScenario,
  credentialTag,
  MAX_VAULT_STEPS,
  SHORT_SPAN_LIMIT_MS,
  testCredentials,
  VAULT_CONNECTION_IDS,
  VAULT_SESSION_KEYS,
  VAULT_USER_IDS,
} from "./support/arb/vault-events.js";

const SAMPLES = { numRuns: 400, seed: 5_505 };

const EVENT_KINDS: readonly VaultEvent["kind"][] = [
  "connect",
  "renewed",
  "expire",
  "disconnect",
  "end-session",
  "sign-in-failed",
];

/** The times that an event carries. */
function timesOf(event: VaultEvent): number[] {
  if (event.kind === "connect") return [event.record.issuedAt];
  if (event.kind === "renewed") return [event.issuedAt];
  return [];
}

/** The record of a pair in a state. */
function recordOf(state: VaultState, event: VaultEvent) {
  return "connectionId" in event
    ? state.get(event.key)?.byConnection.get(event.connectionId)
    : undefined;
}

describe("vault scenario arbitraries", () => {
  const scenarios = fc.sample(arbVaultScenario, SAMPLES);

  it("hold every event kind, empty sequences, and full-length sequences", () => {
    const kinds = new Set(scenarios.flatMap(({ events }) => events.map((event) => event.kind)));
    expect([...kinds].sort()).toEqual([...EVENT_KINDS].sort());
    expect(scenarios.some(({ events }) => events.length === 0)).toBe(true);
    expect(scenarios.some(({ events }) => events.length >= MAX_VAULT_STEPS)).toBe(true);
  });

  it("use every Session key, User, and Cloud_Connection", () => {
    const events = scenarios.flatMap((scenario) => scenario.events);
    for (const key of VAULT_SESSION_KEYS) expect(events.some((e) => e.key === key)).toBe(true);
    for (const id of VAULT_CONNECTION_IDS) {
      expect(events.some((e) => "connectionId" in e && e.connectionId === id)).toBe(true);
    }
    for (const userId of VAULT_USER_IDS) {
      expect(events.some((e) => e.kind === "connect" && e.userId === userId)).toBe(true);
    }
  });

  it("keep each Session key with its owner, apart from some foreign connects", () => {
    let foreign = 0;
    let sharedOwner = false;
    for (const { owners, events } of scenarios) {
      expect([...owners.keys()]).toEqual(VAULT_SESSION_KEYS);
      sharedOwner ||= new Set(owners.values()).size < owners.size;
      for (const event of events) {
        if (event.kind === "connect" && event.userId !== owners.get(event.key)) foreign++;
      }
    }
    const connects = scenarios.flatMap(({ events }) => events.filter((e) => e.kind === "connect"));
    expect(foreign).toBeGreaterThan(0);
    expect(foreign).toBeLessThan(connects.length / 4);
    expect(sharedOwner).toBe(true);
  });

  it("hit absent pairs and connect again after an expiry and after a disconnect", () => {
    const seen = { absent: 0, afterExpiry: 0, afterDisconnect: 0, afterSessionEnd: 0 };
    for (const { events } of scenarios) {
      let state = EMPTY_VAULT_STATE;
      let previous: VaultEvent | undefined;
      for (const event of events) {
        if (event.kind !== "connect" && event.kind !== "end-session") {
          if (recordOf(state, event) === undefined) seen.absent++;
        }
        if (
          event.kind === "connect" &&
          previous !== undefined &&
          previous.key === event.key &&
          (previous.kind === "end-session" ||
            ("connectionId" in previous && previous.connectionId === event.connectionId))
        ) {
          if (previous.kind === "expire") seen.afterExpiry++;
          if (previous.kind === "disconnect") seen.afterDisconnect++;
          if (previous.kind === "end-session") seen.afterSessionEnd++;
        }
        state = vaultReduce(state, event);
        previous = event;
      }
    }
    expect(seen.absent).toBeGreaterThan(50);
    expect(seen.afterExpiry).toBeGreaterThan(20);
    expect(seen.afterDisconnect).toBeGreaterThan(20);
    expect(seen.afterSessionEnd).toBeGreaterThan(20);
  });

  it("give distinct, uniquely tagged credentials in each scenario", () => {
    for (const { events } of scenarios) {
      const credentials = events.flatMap((event) =>
        event.kind === "connect"
          ? [event.record.credentials]
          : event.kind === "renewed"
            ? [event.credentials]
            : [],
      );
      const tags = credentials.map(credentialTag);
      expect(tags.every((tag) => tag !== undefined)).toBe(true);
      expect(new Set(tags).size).toBe(tags.length);
      expect(new Set(credentials).size).toBe(credentials.length);
    }
    expect(credentialTag(testCredentials("x"))).toBe("x");
    expect(credentialTag(undefined)).toBeUndefined();
  });

  it("keep times in order, with every issue time before its expiry time", () => {
    const spans: number[] = [];
    let withoutExpiry = false;
    for (const { events } of scenarios) {
      let last = Number.NEGATIVE_INFINITY;
      for (const event of events) {
        for (const time of timesOf(event)) {
          expect(Number.isInteger(time)).toBe(true);
          expect(time).toBeGreaterThanOrEqual(last);
          last = time;
        }
        if (event.kind === "connect") {
          const { issuedAt, expiresAt } = event.record;
          if (expiresAt === undefined) withoutExpiry = true;
          else spans.push(expiresAt - issuedAt);
        }
        if (event.kind === "renewed") spans.push(event.expiresAt - event.issuedAt);
      }
    }
    expect(spans.every((span) => span >= 1)).toBe(true);
    expect(spans.some((span) => span < SHORT_SPAN_LIMIT_MS)).toBe(true);
    expect(spans.some((span) => span > SHORT_SPAN_LIMIT_MS)).toBe(true);
    expect(withoutExpiry).toBe(true);
  });
});

describe("issue and expiry arbitrary", () => {
  it("gives integer pairs with the issue time first, short and long spans, and the edges", () => {
    const pairs = fc.sample(arbIssueExpiry, SAMPLES);
    for (const { issuedAt, expiresAt } of pairs) {
      expect(Number.isInteger(issuedAt) && Number.isInteger(expiresAt)).toBe(true);
      expect(issuedAt).toBeLessThan(expiresAt);
    }
    const spans = pairs.map(({ issuedAt, expiresAt }) => expiresAt - issuedAt);
    for (const edge of [1, 2, SHORT_SPAN_LIMIT_MS]) expect(spans).toContain(edge);
    expect(spans.some((span) => span > 2 && span < SHORT_SPAN_LIMIT_MS)).toBe(true);
    expect(spans.some((span) => span > SHORT_SPAN_LIMIT_MS)).toBe(true);
  });
});

describe("lookup arbitraries", () => {
  it("cover every Session key, User, and Cloud_Connection", () => {
    expect(ALL_VAULT_LOOKUPS).toHaveLength(
      VAULT_SESSION_KEYS.length * VAULT_USER_IDS.length * VAULT_CONNECTION_IDS.length,
    );
    const lookups = fc.sample(arbVaultLookup, SAMPLES);
    for (const lookup of ALL_VAULT_LOOKUPS) expect(lookups).toContainEqual(lookup);
  });
});
