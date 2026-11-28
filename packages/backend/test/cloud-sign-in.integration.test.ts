// Cloud_Sign_In integration test (access-and-audit tasks.md, task 9.6; Req 3.1, 3.2, 3.6, 3.7,
// 3.8, 3.9, 3.13, 4.2). The whole backend runs in-process through `createSignedInBackend`, on a
// fake clock with fake timers, with two simulated Cloud_Connections, the fake Identity_Provider,
// and a MemoryAuditOutput. Users sign in through the real sign-in routes, open the State_Sync
// socket with their Session cookie and the expected Origin, and use the Cloud_Identity routes over
// real HTTP:
// - With the simulated flow, a Member and an Administrator each start the Cloud_Sign_In of one
//   Cloud_Connection, which connects at once (both Roles are allowed, Req 2.4). Each socket gets
//   the `cloud-identities` status and a `cloud-sign-in-result` message, `GET /api/session` names
//   the Cloud_Identity, the vault gives each User's credentials to that User's Session only
//   (Req 3.13), and a disconnect deletes the credentials, pushes the status, and writes its
//   Audit_Entry (Req 3.6, 4.2).
// - With a test flow whose credentials expire after 2 minutes and that renews without the User,
//   the vault renews them before they expire, so the Cloud_Identity stays connected past the
//   first expiry (Req 3.7).
// - With a test flow whose credentials expire after 2 minutes and that does not renew, the
//   Cloud_Identity becomes expired at the expiry: its credentials are deleted, the status is
//   pushed, `GET /api/session` reports it, and the `cloud-identity-expired` Audit_Entry is written
//   (Req 3.8, 3.9, 4.2).
// The test flows are registered for the `simulated` adapter type through the `cloudSignInFlows`
// option of `createBackend`. HTTP and the socket run on real time, and the test waits on real
// events only, never a fixed sleep; the fake clock moves in one-second steps.
import {
  ACCESS_ROUTES,
  AUTH_PATHS,
  type CloudIdentitiesMessage,
  type CloudIdentityStatus,
  type CloudSignInResultMessage,
  type ConnectionId,
  isCloudIdentitiesMessage,
  isCloudSignInResultMessage,
  type SessionInfo,
  STATE_SYNC_PATH,
  type StateSyncServerMessage,
} from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { SIMULATED_CLOUD_SIGN_IN } from "../src/adapters/simulated/simulated-adapter.js";
import { CloudCredentials } from "../src/auth/cloud-identity/credentials.js";
import type { CloudSignInFlow } from "../src/auth/cloud-identity/flow.js";
import {
  simulatedCloudIdentityOf,
  simulatedIdentityName,
} from "../src/auth/cloud-identity/simulated-flow.js";
import { sessionKeyOf, userIdOf } from "../src/auth/session-store.js";
import type { BackendProblem } from "../src/backend.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
import { type FakeTime, fakeAdapterRuntime } from "./support/fake-runtime.js";
import {
  createSignedInBackend,
  type SignedInBackend,
  type SignedInBackendOptions,
  type SignedInUser,
} from "./support/signed-in-backend.js";

/** The fake clock's time at startup: 2026-11-28T09:00:00Z. */
const START = Date.UTC(2026, 10, 28, 9, 0, 0);
const ALPHA = "alpha" as ConnectionId;
const BETA = "beta" as ConnectionId;
/** The lifetime of the test flows' credentials: 2 minutes. */
const LIFETIME_MS = 120_000;

const CONFIG = {
  storage: { sqlitePath: ":memory:" },
  cloudConnections: [
    {
      id: ALPHA,
      name: "Alpha",
      adapterType: "simulated",
      simulated: {
        seed: 9601,
        regionCount: 1,
        availabilityZonesPerRegion: 1,
        hostsPerAvailabilityZone: 1,
        vmsPerAvailabilityZone: 2,
      },
    },
    {
      id: BETA,
      name: "Beta",
      adapterType: "simulated",
      simulated: {
        seed: 9602,
        regionCount: 1,
        availabilityZonesPerRegion: 1,
        hostsPerAvailabilityZone: 1,
        vmsPerAvailabilityZone: 2,
      },
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

interface Run {
  readonly signed: SignedInBackend;
  readonly url: string;
  readonly time: FakeTime;
  readonly problems: BackendProblem[];
}

const runs: SignedInBackend[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const run of runs.splice(0)) await run.backend.stop();
});

async function started(
  extra: (time: FakeTime) => SignedInBackendOptions = () => ({}),
): Promise<Run> {
  const { time, ticker } = fakeAdapterRuntime(START);
  const problems: BackendProblem[] = [];
  const signed = await createSignedInBackend(CONFIG, EXTENSION_MODULES, time, {
    listen: { host: "127.0.0.1", port: 0 },
    timers: time,
    ticker,
    env: {},
    onProblem: (problem) => problems.push(problem),
    ...extra(time),
  });
  runs.push(signed);
  const { url } = await signed.start();
  return { signed, url, time, problems };
}

/** Waits, on real time, until the condition holds; fails after `timeoutMs`. */
async function until(
  condition: () => boolean | Promise<boolean>,
  what: string,
  timeoutMs = 10_000,
): Promise<void> {
  const begin = Date.now();
  while (!(await condition())) {
    if (Date.now() - begin > timeoutMs) throw new Error(`Timed out waiting until ${what}.`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

/** Lets settled promises, such as a renewal or an audit write, be handled. */
async function flush(): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await new Promise<void>((done) => setImmediate(done));
  }
}

/** Moves the fake clock in one-second steps, letting the async work of each step run. */
async function advance(time: FakeTime, ms: number): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += 1_000) {
    time.advance(Math.min(1_000, ms - elapsed));
    await flush();
  }
}

/** The session messages that one User's State_Sync socket received. */
interface SessionSocket {
  readonly identities: CloudIdentitiesMessage[];
  readonly results: CloudSignInResultMessage[];
}

function textOf(data: WebSocket.RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.isBuffer(data) ? data.toString("utf8") : Buffer.from(data).toString("utf8");
}

/** Opens the State_Sync socket of the User and waits until the hub registered it. */
async function openSocket(run: Run, user: SignedInUser): Promise<SessionSocket> {
  const before = run.signed.backend.hub.clientCount;
  const socket = new WebSocket(`${run.url.replace(/^http/, "ws")}${STATE_SYNC_PATH}`, {
    headers: user.headers,
  });
  sockets.push(socket);
  const received: SessionSocket = { identities: [], results: [] };
  socket.on("message", (data) => {
    const message = JSON.parse(textOf(data)) as StateSyncServerMessage;
    if (isCloudIdentitiesMessage(message)) received.identities.push(message);
    else if (isCloudSignInResultMessage(message)) received.results.push(message);
  });
  await until(
    () => run.signed.backend.hub.clientCount === before + 1,
    "the hub registered the socket",
  );
  return received;
}

/** The status of one Cloud_Connection in a list of statuses. */
function statusOf(
  statuses: readonly CloudIdentityStatus[],
  connectionId: ConnectionId,
): CloudIdentityStatus | undefined {
  return statuses.find((status) => status.connectionId === connectionId);
}

/** The latest pushed status of one Cloud_Connection. */
function latestPushed(
  socket: SessionSocket,
  connectionId: ConnectionId,
): CloudIdentityStatus | undefined {
  const last = socket.identities.at(-1);
  return last === undefined ? undefined : statusOf(last.identities, connectionId);
}

/** Opens the Cloud_Sign_In popup's start page as the User. */
async function startCloudSignIn(
  run: Run,
  user: SignedInUser,
  connectionId: ConnectionId,
): Promise<{ status: number; body: string }> {
  const path = AUTH_PATHS.cloudSignInStart.replace(":connectionId", connectionId);
  const response = await fetch(`${run.url}${path}`, {
    headers: { cookie: user.cookie },
    redirect: "manual",
  });
  return { status: response.status, body: await response.text() };
}

async function sessionInfo(
  run: Run,
  user: SignedInUser,
): Promise<{ text: string; info: SessionInfo }> {
  const response = await fetch(`${run.url}${ACCESS_ROUTES.session}`, {
    headers: { cookie: user.cookie },
  });
  expect(response.status).toBe(200);
  const text = await response.text();
  return { text, info: JSON.parse(text) as SessionInfo };
}

function credentialsOf(run: Run, user: SignedInUser, connectionId: ConnectionId) {
  return run.signed.backend.vault.credentialsFor(
    sessionKeyOf(user.cookieValue),
    userIdOf(user.identity),
    connectionId,
  );
}

/** The recorded Audit_Entries of the Cloud_Identity events. */
function cloudIdentityEntries(run: Run): Record<string, unknown>[] {
  return (run.signed.auditOutput.entries as Record<string, unknown>[]).filter((entry) =>
    String(entry.eventType).startsWith("cloud-"),
  );
}

/** The value that the test flows' credentials carry. */
interface TestToken {
  readonly token: string;
}

/**
 * A flow whose credentials expire `LIFETIME_MS` after they were issued; with `renewable`, it
 * renews them without the User and records the time of each renewal.
 */
function expiringFlow(
  time: FakeTime,
  renewable: boolean,
): { flow: CloudSignInFlow; renewals: number[] } {
  const renewals: number[] = [];
  let issued = 0;
  const credentials = (): CloudCredentials<TestToken> => {
    issued += 1;
    return new CloudCredentials<TestToken>({ token: `expiring-test-token-${issued}` });
  };
  const flow: CloudSignInFlow = {
    descriptor: SIMULATED_CLOUD_SIGN_IN,
    begin: async (ctx) => ({
      kind: "connected",
      identityName: `Expiring identity of ${ctx.user.displayName}`,
      credentials: credentials(),
      expiresAt: time.now() + LIFETIME_MS,
      renewable,
    }),
    callback: async () => ({ kind: "failed", reason: "The test flow expects no callback." }),
    ...(renewable
      ? {
          renew: async () => {
            renewals.push(time.now());
            return {
              outcome: "ok" as const,
              credentials: credentials(),
              expiresAt: time.now() + LIFETIME_MS,
            };
          },
        }
      : {}),
  };
  return { flow, renewals };
}

const tokenOf = (value: CloudCredentials | undefined): string | undefined =>
  (value?.reveal() as TestToken | undefined)?.token;

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("Cloud_Sign_In over the popup routes (task 9.6)", () => {
  it("connects a Cloud_Identity for a Member and an Administrator, keeps each to its User, and disconnects it", async () => {
    const run = await started();
    const member = await run.signed.signIn("Member");
    const admin = await run.signed.signIn("Administrator");
    const memberSocket = await openSocket(run, member);
    const adminSocket = await openSocket(run, admin);

    // Before any Cloud_Sign_In: every Cloud_Connection offers the simulated one, and none is
    // connected (Req 3.1, 3.9).
    const before = (await sessionInfo(run, member)).info.cloudIdentities;
    expect(before.map(({ connectionId, state }) => [connectionId, state])).toEqual([
      [ALPHA, "none"],
      [BETA, "none"],
    ]);
    expect(before.every(({ signIn }) => signIn?.method === "simulated")).toBe(true);

    // Start: the simulated flow connects at once, for either Role (Req 2.4, 3.2).
    const memberStart = await startCloudSignIn(run, member, ALPHA);
    expect(memberStart.status).toBe(200);
    const memberName = simulatedIdentityName(member.identity.displayName);
    expect(memberStart.body).toContain(`Connected as ${memberName}.`);
    const adminStart = await startCloudSignIn(run, admin, ALPHA);
    expect(adminStart.status).toBe(200);
    const adminName = simulatedIdentityName(admin.identity.displayName);

    // The socket messages reach each User's own sockets only (Req 3.9, 3.11).
    await until(
      () => memberSocket.results.length === 1 && adminSocket.results.length === 1,
      "both sockets received their cloud-sign-in-result",
    );
    expect(memberSocket.results).toEqual([
      { type: "cloud-sign-in-result", connectionId: ALPHA, outcome: "connected" },
    ]);
    expect(adminSocket.results).toEqual([
      { type: "cloud-sign-in-result", connectionId: ALPHA, outcome: "connected" },
    ]);
    expect(memberSocket.identities).toHaveLength(1);
    expect(latestPushed(memberSocket, ALPHA)).toMatchObject({
      state: "connected",
      identityName: memberName,
    });
    expect(latestPushed(memberSocket, BETA)?.state).toBe("none");
    expect(latestPushed(adminSocket, ALPHA)).toMatchObject({
      state: "connected",
      identityName: adminName,
    });

    // GET /api/session names the Cloud_Identity (Req 3.9).
    const after = (await sessionInfo(run, member)).info.cloudIdentities;
    expect(statusOf(after, ALPHA)).toMatchObject({ state: "connected", identityName: memberName });
    expect(statusOf(after, BETA)?.state).toBe("none");

    // The vault gives each User's credentials to that User's Session and Cloud_Connection only
    // (Req 3.5, 3.13).
    const memberCredentials = credentialsOf(run, member, ALPHA);
    const adminCredentials = credentialsOf(run, admin, ALPHA);
    expect(memberCredentials).toBeDefined();
    expect(adminCredentials).toBeDefined();
    expect(memberCredentials).not.toBe(adminCredentials);
    expect(memberCredentials && simulatedCloudIdentityOf(memberCredentials)?.user.subject).toBe(
      member.identity.subject,
    );
    expect(adminCredentials && simulatedCloudIdentityOf(adminCredentials)?.user.subject).toBe(
      admin.identity.subject,
    );
    const vault = run.signed.backend.vault;
    const memberKey = sessionKeyOf(member.cookieValue);
    const adminKey = sessionKeyOf(admin.cookieValue);
    expect(vault.credentialsFor(memberKey, userIdOf(admin.identity), ALPHA)).toBeUndefined();
    expect(vault.credentialsFor(adminKey, userIdOf(member.identity), ALPHA)).toBeUndefined();
    expect(credentialsOf(run, member, BETA)).toBeUndefined();

    // Disconnect: the credentials are deleted, the status is pushed (Req 3.1, 3.6).
    const disconnect = await fetch(
      `${run.url}${ACCESS_ROUTES.cloudIdentity.replace(":connectionId", ALPHA)}`,
      { method: "DELETE", headers: member.headers },
    );
    expect(disconnect.status).toBe(204);
    await until(
      () => latestPushed(memberSocket, ALPHA)?.state === "none",
      "the Member's socket received the status after the disconnect",
    );
    expect(credentialsOf(run, member, ALPHA)).toBeUndefined();
    expect(statusOf((await sessionInfo(run, member)).info.cloudIdentities, ALPHA)?.state).toBe(
      "none",
    );
    // The Administrator's Cloud_Identity stays connected.
    expect(credentialsOf(run, admin, ALPHA)).toBe(adminCredentials);
    expect(adminSocket.identities).toHaveLength(1);

    // The Audit_Entries of the Cloud_Identity events, with the Cloud_Connection as the target and
    // the Cloud_Identity name (Req 4.2); no request was denied.
    const alphaTarget = { type: "cloud-connection", id: ALPHA, name: "Alpha" };
    await until(() => cloudIdentityEntries(run).length === 3, "three Cloud_Identity entries");
    expect(
      cloudIdentityEntries(run).map(({ eventType, role, target, cloudIdentity, outcome }) => ({
        eventType,
        role,
        target,
        cloudIdentity,
        outcome,
      })),
    ).toEqual([
      {
        eventType: "cloud-sign-in",
        role: "Member",
        target: alphaTarget,
        cloudIdentity: memberName,
        outcome: "Succeeded",
      },
      {
        eventType: "cloud-sign-in",
        role: "Administrator",
        target: alphaTarget,
        cloudIdentity: adminName,
        outcome: "Succeeded",
      },
      {
        eventType: "cloud-identity-disconnected",
        role: "Member",
        target: alphaTarget,
        cloudIdentity: memberName,
        outcome: "Succeeded",
      },
    ]);
    const entries = run.signed.auditOutput.entries as Record<string, unknown>[];
    expect(entries.some(({ eventType }) => eventType === "authorization-error")).toBe(false);
    expect(run.problems).toEqual([]);
  }, 30_000);

  it("renews renewable credentials before they expire, so the Cloud_Identity stays connected", async () => {
    let renewals: number[] = [];
    const run = await started((time) => {
      const test = expiringFlow(time, true);
      renewals = test.renewals;
      return { cloudSignInFlows: { simulated: test.flow } };
    });
    const member = await run.signed.signIn("Member");
    const socket = await openSocket(run, member);
    const connectedAt = run.time.now();

    expect((await startCloudSignIn(run, member, ALPHA)).status).toBe(200);
    await until(() => socket.results.length === 1, "the cloud-sign-in-result arrived");
    const first = tokenOf(credentialsOf(run, member, ALPHA));
    expect(first).toBeDefined();
    const pushedBefore = socket.identities.length;

    // Past the expiry of the first credentials: each renewal ran while the credentials it
    // replaced were valid (Req 3.7).
    await advance(run.time, LIFETIME_MS + 30_000);
    expect(renewals.length).toBeGreaterThan(0);
    expect(renewals[0]).toBeGreaterThan(connectedAt);
    expect(renewals[0]).toBeLessThan(connectedAt + LIFETIME_MS);
    for (let index = 1; index < renewals.length; index += 1) {
      expect(renewals[index]).toBeLessThan((renewals[index - 1] ?? 0) + LIFETIME_MS);
    }
    const current = tokenOf(credentialsOf(run, member, ALPHA));
    expect(current).toBeDefined();
    expect(current).not.toBe(first);

    // Still connected: no expiry was pushed, reported, or recorded.
    const { text, info } = await sessionInfo(run, member);
    expect(statusOf(info.cloudIdentities, ALPHA)?.state).toBe("connected");
    expect(text).not.toContain("expiring-test-token");
    expect(socket.identities).toHaveLength(pushedBefore);
    expect(cloudIdentityEntries(run).map(({ eventType }) => eventType)).toEqual(["cloud-sign-in"]);
    expect(run.problems).toEqual([]);
  }, 30_000);

  it("marks credentials that the provider does not renew as expired at their expiry", async () => {
    const run = await started((time) => ({
      cloudSignInFlows: { simulated: expiringFlow(time, false).flow },
    }));
    const member = await run.signed.signIn("Member");
    const socket = await openSocket(run, member);

    expect((await startCloudSignIn(run, member, ALPHA)).status).toBe(200);
    await until(() => socket.results.length === 1, "the cloud-sign-in-result arrived");
    const name = `Expiring identity of ${member.identity.displayName}`;
    expect(latestPushed(socket, ALPHA)).toMatchObject({ state: "connected", identityName: name });

    // Just before the expiry the Cloud_Identity is connected; at the expiry it becomes expired.
    await advance(run.time, LIFETIME_MS - 1_000);
    expect(credentialsOf(run, member, ALPHA)).toBeDefined();
    await advance(run.time, 1_000);

    // The credentials are deleted and the status is pushed (Req 3.8, 3.9).
    expect(credentialsOf(run, member, ALPHA)).toBeUndefined();
    await until(
      () => latestPushed(socket, ALPHA)?.state === "expired",
      "the socket received the expired status",
    );
    expect(latestPushed(socket, ALPHA)?.identityName).toBe(name);
    const { info } = await sessionInfo(run, member);
    expect(statusOf(info.cloudIdentities, ALPHA)).toMatchObject({
      state: "expired",
      identityName: name,
    });

    // The `cloud-identity-expired` Audit_Entry (Req 4.2).
    await until(() => cloudIdentityEntries(run).length === 2, "the expiry entry was written");
    expect(cloudIdentityEntries(run).at(-1)).toMatchObject({
      eventType: "cloud-identity-expired",
      role: "Member",
      target: { type: "cloud-connection", id: ALPHA, name: "Alpha" },
      cloudIdentity: name,
      outcome: "Succeeded",
    });
    expect(run.problems).toEqual([]);
  }, 30_000);
});
