// Unit tests of the CloudIdentityVault shell on the fake clock (access-and-audit tasks.md, task
// 5.9; design choice 11; Req 3.6, 3.7, 3.8): renewal before expiry, a failed renewal retried every
// 30 seconds, expiry marks the record expired and reports it, revocation on disconnect and Session
// end within 5 seconds, and a revocation failure still deletes the credentials.
import type { ConnectionId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { FakeTime } from "../../../test/support/fake-runtime.js";
import { CloudCredentials } from "./credentials.js";
import {
  CloudIdentityVault,
  RENEWAL_LEAD_MS,
  RENEWAL_RETRY_MS,
  REVOKE_TIMEOUT_MS,
  renewAt,
  type SessionKey,
  type UserId,
  type VaultFlow,
  type VaultNotice,
  type VaultProblem,
} from "./vault.js";

const KEY = "session-a" as SessionKey;
const USER = JSON.stringify(["https://login.example.com", "8d1f"]) as UserId;
const AWS = "aws-prod" as ConnectionId;
const AZURE = "azure-dev" as ConnectionId;
const MINUTE = 60_000;
const START = 1_000_000;

/** Lets the promise callbacks that a fired timer started run to completion. */
function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function secret(name: string): CloudCredentials<string> {
  return new CloudCredentials(`secret-${name}`);
}

function setup(flows: Partial<Record<ConnectionId, VaultFlow>> = {}) {
  const time = new FakeTime(START);
  const notices: VaultNotice[] = [];
  const problems: VaultProblem[] = [];
  const vault = new CloudIdentityVault({
    clock: time,
    timers: time,
    connections: () => [
      { connectionId: AWS, connectionName: "AWS production", signIn: null },
      { connectionId: AZURE, connectionName: "Azure development", signIn: null },
    ],
    flowFor: (connectionId) => flows[connectionId],
    onNotice: (notice) => notices.push(notice),
    onProblem: (problem) => problems.push(problem),
  });
  return { time, vault, notices, problems };
}

describe("CloudIdentityVault renewal", () => {
  it("renews renewable credentials before they expire and keeps them connected", async () => {
    const original = secret("original");
    const renewed = secret("renewed");
    const calls: { at: number; credentials: CloudCredentials }[] = [];
    const { time, vault, notices } = setup({
      [AWS]: {
        renew: async (credentials) => {
          calls.push({ at: time.now(), credentials });
          return { outcome: "ok", credentials: renewed, expiresAt: time.now() + 60 * MINUTE };
        },
      },
    });
    const expiresAt = START + 60 * MINUTE;
    vault.connect(
      KEY,
      USER,
      AWS,
      { kind: "connected", identityName: "ana", credentials: original, expiresAt, renewable: true },
      START,
    );

    const due = renewAt(START, expiresAt);
    expect(due).toBe(expiresAt - RENEWAL_LEAD_MS);
    time.advanceTo(due - 1);
    await flush();
    expect(calls).toHaveLength(0);

    time.advanceTo(due);
    await flush();
    expect(calls).toEqual([{ at: due, credentials: original }]);
    expect(vault.credentialsFor(KEY, USER, AWS)).toBe(renewed);

    // The original expiry passes without an expiry; the renewed credentials stay connected.
    time.advanceTo(expiresAt + MINUTE);
    await flush();
    expect(vault.credentialsFor(KEY, USER, AWS)).toBe(renewed);
    expect(vault.status(KEY)[0]?.state).toBe("connected");
    // The renewal is reported once, so the readers shell can check the Cloud_Identity again.
    expect(notices.map(({ kind }) => kind)).toEqual(["connected", "renewed"]);
  });

  it("retries a failed renewal every 30 seconds until the expiry, then expires the record", async () => {
    const calls: number[] = [];
    const { time, vault, notices } = setup({
      [AWS]: {
        renew: async () => {
          calls.push(time.now());
          return { outcome: "failed", reason: "The provider is unavailable." };
        },
      },
    });
    const expiresAt = START + 10 * MINUTE;
    vault.connect(
      KEY,
      USER,
      AWS,
      {
        kind: "connected",
        identityName: "ana",
        credentials: secret("a"),
        expiresAt,
        renewable: true,
      },
      START,
    );

    const first = expiresAt - RENEWAL_LEAD_MS;
    time.advanceTo(first);
    await flush();
    while (time.now() < expiresAt) {
      time.advance(RENEWAL_RETRY_MS);
      await flush();
    }

    const expected: number[] = [];
    for (let at = first; at < expiresAt; at += RENEWAL_RETRY_MS) expected.push(at);
    expect(calls).toEqual(expected);
    expect(notices.filter(({ kind }) => kind === "renewal-failed")).toHaveLength(expected.length);
    expect(notices.find(({ kind }) => kind === "renewal-failed")).toMatchObject({
      reason: "The provider is unavailable.",
      connectionId: AWS,
    });
    expect(notices.at(-1)?.kind).toBe("expired");
    expect(vault.credentialsFor(KEY, USER, AWS)).toBeUndefined();
    expect(time.pendingTimers()).toBe(0);
  });
});

describe("CloudIdentityVault expiry", () => {
  it("marks credentials that the provider does not renew as expired at their expiry and reports it", async () => {
    const { time, vault, notices } = setup();
    const expiresAt = START + 15 * MINUTE;
    vault.connect(
      KEY,
      USER,
      AZURE,
      {
        kind: "connected",
        identityName: "ana@contoso",
        credentials: secret("b"),
        expiresAt,
        renewable: false,
      },
      START,
    );

    time.advanceTo(expiresAt - 1);
    expect(vault.credentialsFor(KEY, USER, AZURE)).toBeDefined();

    time.advanceTo(expiresAt);
    await flush();
    expect(vault.credentialsFor(KEY, USER, AZURE)).toBeUndefined();
    expect(vault.status(KEY)[1]).toEqual({
      connectionId: AZURE,
      connectionName: "Azure development",
      signIn: null,
      state: "expired",
      identityName: "ana@contoso",
    });
    expect(notices.at(-1)).toEqual({
      kind: "expired",
      key: KEY,
      userId: USER,
      connectionId: AZURE,
      identityName: "ana@contoso",
    });
  });

  it("does not expire credentials without an expiry", () => {
    const { time, vault } = setup();
    vault.connect(
      KEY,
      USER,
      AWS,
      { kind: "connected", identityName: "ana", credentials: secret("c"), renewable: false },
      START,
    );
    expect(time.pendingTimers()).toBe(0);
    time.advance(24 * 60 * MINUTE);
    expect(vault.status(KEY)[0]?.state).toBe("connected");
  });
});

describe("CloudIdentityVault revocation", () => {
  function connected(
    vault: CloudIdentityVault,
    connectionId: ConnectionId,
    credentials: CloudCredentials,
  ) {
    vault.connect(
      KEY,
      USER,
      connectionId,
      { kind: "connected", identityName: `ana at ${connectionId}`, credentials, renewable: false },
      START,
    );
  }

  it("revokes the credentials at a disconnect and reports the removal", async () => {
    const revoked: CloudCredentials[] = [];
    const credentials = secret("d");
    const { vault, notices, problems } = setup({
      [AWS]: { revoke: async (value) => void revoked.push(value) },
    });
    connected(vault, AWS, credentials);

    await vault.disconnect(KEY, AWS);
    expect(revoked).toEqual([credentials]);
    expect(vault.credentialsFor(KEY, USER, AWS)).toBeUndefined();
    expect(vault.status(KEY)[0]?.state).toBe("none");
    expect(notices.at(-1)).toMatchObject({
      kind: "removed",
      cause: "disconnect",
      connectionId: AWS,
    });
    expect(problems).toEqual([]);
  });

  it("revokes every Cloud_Identity of an ended Session", async () => {
    const revoked: string[] = [];
    const { vault, notices } = setup({
      [AWS]: { revoke: async () => void revoked.push("aws") },
      [AZURE]: { revoke: async () => void revoked.push("azure") },
    });
    connected(vault, AWS, secret("e"));
    connected(vault, AZURE, secret("f"));

    await vault.endSession(KEY);
    expect(revoked.sort()).toEqual(["aws", "azure"]);
    expect(vault.credentialsFor(KEY, USER, AWS)).toBeUndefined();
    expect(vault.credentialsFor(KEY, USER, AZURE)).toBeUndefined();
    const removals = notices.flatMap((notice) =>
      notice.kind === "removed" ? [[notice.connectionId, notice.cause]] : [],
    );
    expect(removals).toEqual([
      [AWS, "session-end"],
      [AZURE, "session-end"],
    ]);
  });

  it("waits at most 5 seconds for a revocation, deleting the credentials at once", async () => {
    const { time, vault, problems } = setup({
      [AWS]: { revoke: () => new Promise<void>(() => {}) },
    });
    connected(vault, AWS, secret("g"));

    let settled = false;
    const disconnecting = vault.disconnect(KEY, AWS).then(() => {
      settled = true;
    });
    expect(vault.credentialsFor(KEY, USER, AWS)).toBeUndefined();

    time.advance(REVOKE_TIMEOUT_MS - 1);
    await flush();
    expect(settled).toBe(false);

    time.advance(1);
    await disconnecting;
    expect(settled).toBe(true);
    expect(problems).toEqual([{ kind: "revoke-failed", connectionId: AWS, errorCode: "timeout" }]);
  });

  it("waits at most 5 seconds for each revocation at a Session end", async () => {
    const { time, vault, problems } = setup({
      [AWS]: { revoke: () => new Promise<void>(() => {}) },
      [AZURE]: { revoke: () => new Promise<void>(() => {}) },
    });
    connected(vault, AWS, secret("h"));
    connected(vault, AZURE, secret("i"));

    const ending = vault.endSession(KEY);
    time.advance(REVOKE_TIMEOUT_MS);
    await ending;
    expect(problems.map(({ connectionId }) => connectionId).sort()).toEqual([AWS, AZURE]);
    expect(time.pendingTimers()).toBe(0);
  });

  it("deletes the credentials when the revocation fails and records only the error code", async () => {
    const credentials = secret("j");
    const failure = Object.assign(new Error(`denied for ${credentials.reveal()}`), {
      code: "ACCESS_DENIED",
    });
    const { vault, problems } = setup({
      [AWS]: { revoke: () => Promise.reject(failure) },
      [AZURE]: {
        revoke: () => {
          throw new TypeError("secret-k is malformed");
        },
      },
    });
    connected(vault, AWS, credentials);
    connected(vault, AZURE, secret("k"));

    await vault.disconnect(KEY, AWS);
    expect(vault.credentialsFor(KEY, USER, AWS)).toBeUndefined();
    await vault.endSession(KEY);
    expect(vault.credentialsFor(KEY, USER, AZURE)).toBeUndefined();

    expect(problems).toEqual([
      { kind: "revoke-failed", connectionId: AWS, errorCode: "ACCESS_DENIED" },
      { kind: "revoke-failed", connectionId: AZURE, errorCode: "TypeError" },
    ]);
    expect(JSON.stringify(problems)).not.toContain("secret-");
  });
});

// keyless-connections task 12.1 (design choices 7, 8, 9): the readers shell's accessors.
describe("CloudIdentityVault reader accessors", () => {
  const OTHER_KEY = "session-b" as SessionKey;
  const OTHER_USER = JSON.stringify(["https://login.example.com", "77aa"]) as UserId;

  function connectAt(
    vault: CloudIdentityVault,
    key: SessionKey,
    userId: UserId,
    credentials: CloudCredentials,
    now: number,
    expiresAt?: number,
  ): void {
    vault.connect(
      key,
      userId,
      AZURE,
      {
        kind: "connected",
        identityName: `name-${key}`,
        credentials,
        ...(expiresAt === undefined ? {} : { expiresAt }),
        renewable: expiresAt !== undefined,
      },
      now,
    );
  }

  it("readerCredentials gives the Session's connected credentials without a User check", async () => {
    const { vault } = setup();
    const credentials = secret("reader");
    connectAt(vault, KEY, USER, credentials, START);
    expect(vault.readerCredentials(KEY, AZURE)).toBe(credentials);
    expect(vault.readerCredentials(KEY, AWS)).toBeUndefined();
    // credentialsFor keeps its User check.
    expect(vault.credentialsFor(KEY, OTHER_USER, AZURE)).toBeUndefined();
    await vault.disconnect(KEY, AZURE);
    expect(vault.readerCredentials(KEY, AZURE)).toBeUndefined();
  });

  it("connectedOf lists connected Sessions by connect time, then key, with no credential", async () => {
    const { time, vault } = setup({
      [AZURE]: {
        renew: async () => ({
          outcome: "ok",
          credentials: secret("renewed"),
          expiresAt: time.now() + 60 * MINUTE,
        }),
      },
    });
    connectAt(vault, OTHER_KEY, OTHER_USER, secret("b"), START, START + 60 * MINUTE);
    connectAt(vault, KEY, USER, secret("a"), START + MINUTE);
    time.advanceTo(renewAt(START, START + 60 * MINUTE));
    await flush();

    const listed = vault.connectedOf(AZURE);
    expect(listed).toEqual([
      { key: OTHER_KEY, userId: OTHER_USER, identityName: "name-session-b", connectedAt: START },
      { key: KEY, userId: USER, identityName: "name-session-a", connectedAt: START + MINUTE },
    ]);
    expect(JSON.stringify(listed)).not.toContain("secret-");
    expect(vault.connectedOf(AWS)).toEqual([]);

    await vault.endSession(OTHER_KEY);
    expect(vault.connectedOf(AZURE).map(({ key }) => key)).toEqual([KEY]);
  });

  it("tokenFor returns the token and keeps a rotated refresh token as a renewal", async () => {
    const original = secret("original");
    const rotated = secret("rotated");
    const asked: { credentials: CloudCredentials; scope: string }[] = [];
    const { time, vault } = setup({
      [AZURE]: {
        tokenFor: async (credentials, scope) => {
          asked.push({ credentials, scope });
          return {
            outcome: "ok",
            token: "metrics-token",
            expiresAt: time.now() + 60 * MINUTE,
            renewal: { credentials: rotated, expiresAt: time.now() + 90 * MINUTE },
          };
        },
      },
    });
    connectAt(vault, KEY, USER, original, START, START + 60 * MINUTE);
    const scope = "https://metrics.monitor.azure.com/.default";

    const result = await vault.tokenFor(KEY, AZURE, scope);
    expect(result).toEqual({
      outcome: "ok",
      token: "metrics-token",
      expiresAt: START + 60 * MINUTE,
    });
    expect(asked).toEqual([{ credentials: original, scope }]);
    expect(vault.readerCredentials(KEY, AZURE)).toBe(rotated);

    // The renewal rescheduled the expiry: the original expiry passes and the record stays.
    time.advanceTo(START + 61 * MINUTE);
    await flush();
    expect(vault.status(KEY)[1]?.state).toBe("connected");
  });

  it("tokenFor passes a refusal on and fails without a connected record or a flow", async () => {
    const { vault } = setup({
      [AZURE]: {
        tokenFor: async () => ({
          outcome: "failed",
          reason: "Entra ID refused the scope.",
          error: "invalid_scope",
        }),
      },
    });
    expect((await vault.tokenFor(KEY, AZURE, "s")).outcome).toBe("failed");
    connectAt(vault, KEY, USER, secret("a"), START);
    expect(await vault.tokenFor(KEY, AZURE, "s")).toEqual({
      outcome: "failed",
      reason: "Entra ID refused the scope.",
      error: "invalid_scope",
    });
    vault.connect(
      KEY,
      USER,
      AWS,
      { kind: "connected", identityName: "ana", credentials: secret("b"), renewable: false },
      START,
    );
    expect((await vault.tokenFor(KEY, AWS, "s")).outcome).toBe("failed");
  });

  it("status passes noReader through only where the Cloud_Connection sets it", () => {
    const time = new FakeTime(START);
    const vault = new CloudIdentityVault({
      clock: time,
      timers: time,
      connections: () => [
        { connectionId: AWS, connectionName: "AWS production", signIn: null, noReader: true },
        { connectionId: AZURE, connectionName: "Azure development", signIn: null },
      ],
      flowFor: () => undefined,
    });
    const [aws, azure] = vault.status(KEY);
    expect(aws).toEqual({
      connectionId: AWS,
      connectionName: "AWS production",
      signIn: null,
      state: "none",
      noReader: true,
    });
    expect(azure && "noReader" in azure).toBe(false);
  });
});
