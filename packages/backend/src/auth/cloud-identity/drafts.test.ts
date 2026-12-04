// Unit tests of the ConnectionDraftStore (keyless-connections design choice 5; Req 2.6, 2.7, 2.8,
// 2.19, 3.8): the 10-minute life, the limit of 100, the Session rule, and the revocation of a
// dropped draft's Cloud_Identity.
import type { ConnectionId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { FakeTime } from "../../../test/support/fake-runtime.js";
import type { SessionKey } from "../session-store.js";
import { CloudCredentials } from "./credentials.js";
import {
  CONNECTION_DRAFT_TTL_MS,
  type ConnectionDraftProblem,
  type ConnectionDraftRequest,
  type ConnectionDraftResult,
  ConnectionDraftStore,
  MAX_CONNECTION_DRAFTS,
} from "./drafts.js";

const SESSION_A = "session-a" as SessionKey;
const SESSION_B = "session-b" as SessionKey;

const REQUEST: ConnectionDraftRequest = {
  adapterType: "aws",
  connectionId: "aws-1" as ConnectionId,
  connectionKind: "quick-connect",
  name: "Production",
  region: "eu-west-1",
  issuerUrl: "https://example.awsapps.com/start",
};

/** Lets the promises of a revocation settle. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function setupResult(token: string): ConnectionDraftResult {
  return {
    kind: "setup",
    identity: {
      identityName: "admin@example.com",
      credentials: new CloudCredentials(token),
      renewable: false,
    },
    selection: { accountId: "123456789012", roleName: "ReadOnly" },
  };
}

function setup(options: { revoke?: (token: unknown) => Promise<void> } = {}) {
  const time = new FakeTime(1_000_000);
  const revoked: unknown[] = [];
  const problems: ConnectionDraftProblem[] = [];
  const store = new ConnectionDraftStore({
    clock: time,
    timers: time,
    flowFor: () => ({
      revoke: async (credentials) => {
        revoked.push(credentials.reveal());
        await options.revoke?.(credentials.reveal());
      },
    }),
    onProblem: (problem) => problems.push(problem),
  });
  return { time, store, revoked, problems };
}

describe("ConnectionDraftStore", () => {
  it("opens a draft with an unguessable identifier and the request's values", () => {
    const { store } = setup();
    const draft = store.open(SESSION_A, REQUEST);
    expect(draft.draftId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(draft).toMatchObject({ ...REQUEST, sessionKey: SESSION_A, createdAt: 1_000_000 });
    expect(draft.result).toBeUndefined();
    expect(store.find(SESSION_A, draft.draftId)).toEqual(draft);
  });

  it("finds a draft only from the Session that created it", () => {
    const { store } = setup();
    const draft = store.open(SESSION_A, REQUEST);
    expect(store.find(SESSION_B, draft.draftId)).toBeUndefined();
    expect(store.complete(SESSION_B, draft.draftId, setupResult("t"))).toBeUndefined();
    expect(store.take(SESSION_B, draft.draftId)).toBeUndefined();
    expect(store.find(SESSION_A, draft.draftId)).toBeDefined();
  });

  it("lives 10 minutes from creation, also after a completed sign-in", async () => {
    const { time, store, revoked } = setup();
    const draft = store.open(SESSION_A, REQUEST);
    time.advance(CONNECTION_DRAFT_TTL_MS - 1_000);
    store.complete(SESSION_A, draft.draftId, setupResult("token-1"));
    time.advance(999);
    expect(store.find(SESSION_A, draft.draftId)?.result?.kind).toBe("setup");
    time.advance(1);
    await settle();
    expect(store.find(SESSION_A, draft.draftId)).toBeUndefined();
    expect(store.size).toBe(0);
    expect(revoked).toEqual(["token-1"]);
  });

  it("keeps at most 100 drafts and drops the oldest first, revoking its Cloud_Identity", async () => {
    const { store, revoked } = setup();
    const first = store.open(SESSION_A, REQUEST);
    store.complete(SESSION_A, first.draftId, setupResult("oldest"));
    const second = store.open(SESSION_A, REQUEST);
    for (let i = 2; i < MAX_CONNECTION_DRAFTS; i += 1) store.open(SESSION_B, REQUEST);
    expect(store.size).toBe(MAX_CONNECTION_DRAFTS);
    store.open(SESSION_B, REQUEST);
    await settle();
    expect(store.size).toBe(MAX_CONNECTION_DRAFTS);
    expect(store.find(SESSION_A, first.draftId)).toBeUndefined();
    expect(store.find(SESSION_A, second.draftId)).toBeDefined();
    expect(revoked).toEqual(["oldest"]);
  });

  it("drops every draft of an ended Session with its Cloud_Identity revoked", async () => {
    const { store, revoked } = setup();
    const a1 = store.open(SESSION_A, REQUEST);
    const a2 = store.open(SESSION_A, REQUEST);
    const b = store.open(SESSION_B, REQUEST);
    store.complete(SESSION_A, a1.draftId, setupResult("a1"));
    store.complete(SESSION_B, b.draftId, setupResult("b"));
    await store.endSession(SESSION_A);
    expect(store.find(SESSION_A, a1.draftId)).toBeUndefined();
    expect(store.find(SESSION_A, a2.draftId)).toBeUndefined();
    expect(store.find(SESSION_B, b.draftId)).toBeDefined();
    expect(revoked).toEqual(["a1"]);
  });

  it("hands the draft over on take without revoking its Cloud_Identity", async () => {
    const { time, store, revoked } = setup();
    const draft = store.open(SESSION_A, REQUEST);
    store.complete(SESSION_A, draft.draftId, setupResult("kept"));
    const taken = store.take(SESSION_A, draft.draftId);
    expect(taken?.result).toEqual(setupResult("kept"));
    expect(store.find(SESSION_A, draft.draftId)).toBeUndefined();
    time.advance(CONNECTION_DRAFT_TTL_MS);
    await store.endSession(SESSION_A);
    expect(revoked).toEqual([]);
    expect(time.pendingTimers()).toBe(0);
  });

  it("revokes the Cloud_Identity that a later result replaces", async () => {
    const { store, revoked } = setup();
    const draft = store.open(SESSION_A, REQUEST);
    store.complete(SESSION_A, draft.draftId, setupResult("first"));
    store.complete(SESSION_A, draft.draftId, setupResult("second"));
    await settle();
    expect(revoked).toEqual(["first"]);
    const ownership: ConnectionDraftResult = {
      kind: "ownership",
      tenantId: "tenant",
      subscriptionId: "sub",
      identityName: "admin@example.com",
    };
    expect(store.complete(SESSION_A, draft.draftId, ownership)?.result).toEqual(ownership);
    await settle();
    expect(revoked).toEqual(["first", "second"]);
  });

  it("drops the draft when revocation fails or hangs, and records the error code only", async () => {
    const { time, store, problems } = setup({
      revoke: async (token) => {
        if (token === "fails")
          throw Object.assign(new Error("secret detail"), { code: "BAD_TOKEN" });
        await new Promise<void>(() => undefined);
      },
    });
    const failing = store.open(SESSION_A, REQUEST);
    store.complete(SESSION_A, failing.draftId, setupResult("fails"));
    const hanging = store.open(SESSION_A, REQUEST);
    store.complete(SESSION_A, hanging.draftId, setupResult("hangs"));
    const ended = store.endSession(SESSION_A);
    await settle();
    time.advance(5_000);
    await ended;
    expect(store.size).toBe(0);
    expect(problems).toEqual([
      { kind: "revoke-failed", connectionId: REQUEST.connectionId, errorCode: "BAD_TOKEN" },
      { kind: "revoke-failed", connectionId: REQUEST.connectionId, errorCode: "timeout" },
    ]);
  });
});
