// Provider Cloud_Sign_In integration test (administration tasks.md, task 8.4; design choices 10
// and 11, and "Cloud_Sign_In flow with a fake provider"; Req 2.9, 2.21, 2.22).
//
// The whole backend runs in-process through `createSignedInBackend`, on a fake clock with fake
// timers, with one simulated Cloud_Connection whose Cloud_Sign_In settings are those of the
// provider under test. The AWS or the Azure Cloud_Sign_In flow is registered for the `simulated`
// adapter type through the `cloudSignInFlows` option of `createBackend`, pointed at the in-process
// fake authorization server of task 8.1, so the flow's provider requests go to the fake while the
// Cloud_Identity routes, the vault, the session messages, and the Audit_Log are the real ones.
// A User signs in through the real sign-in routes, opens the State_Sync socket, and runs the
// Cloud_Sign_In as the popup would: the start route, the browser step at the fake
// (`fake.signIn`), the callback route, and, for several AWS roles, the choose form.
//
// Covered: each flow's redirect carries PKCE S256 and the pending `state`; a single AWS role
// connects with the role in the name; several roles ask the User to choose (Req 2.21); no role
// fails with the message (Req 2.22); a refused code fails and leaves the vault unchanged; renewal
// uses the refresh token; and no `SessionInfo`, Cloud_Identity status, or popup page carries a
// token or a key. The fake's clock is the backend's fake clock, so credential expiry and the
// vault's renewal time agree. HTTP and the socket run on real time, and the test waits on real
// events only, never a fixed sleep.
import {
  ACCESS_ROUTES,
  AUTH_PATHS,
  type CloudIdentityStatus,
  type ConnectionId,
  type SessionInfo,
  STATE_SYNC_PATH,
} from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  AwsCloudCredentials,
  awsIdentityName,
  createAwsCloudSignInFlow,
  noRoleReason,
} from "../src/adapters/aws/sign-in-flow.js";
import {
  AzureCloudCredentials,
  createAzureCloudSignInFlow,
} from "../src/adapters/azure/sign-in-flow.js";
import { PRODUCTION_CLOUD_SIGN_IN_FLOWS } from "../src/adapters/production-adapters.js";
import type { CloudCredentials } from "../src/auth/cloud-identity/credentials.js";
import type { CloudSignInFlow } from "../src/auth/cloud-identity/flow.js";
import { sessionKeyOf, userIdOf } from "../src/auth/session-store.js";
import type { BackendProblem } from "../src/backend.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
import {
  ARM_SCOPE,
  FakeAuthorizationServer,
  type FakeOperation,
  type RecordedRequest,
} from "./support/fake-authorization-server.js";
import { type FakeTime, fakeAdapterRuntime } from "./support/fake-runtime.js";
import {
  createSignedInBackend,
  type SignedInBackend,
  type SignedInUser,
} from "./support/signed-in-backend.js";

/** The fake clock's time at startup: 2026-11-29T09:00:00Z. */
const START = Date.UTC(2026, 10, 29, 9, 0, 0);
const CONNECTION = "provider" as ConnectionId;
const ACCOUNT = "123456789012";
const TENANT = "00000000-0000-4000-8000-00000000a2e1";
/** The lifetime of the provider's credentials and tokens: 2 minutes, so renewal runs at 1 minute. */
const LIFETIME_SECONDS = 120;

// ---------------------------------------------------------------------------------------------
// The providers
// ---------------------------------------------------------------------------------------------

/** What the shared cases need to know of one provider's flow and the fake's side of it. */
interface Provider {
  readonly name: "AWS" | "Azure";
  /** The Cloud_Sign_In options of the Cloud_Connection. */
  readonly signInOptions: Readonly<Record<string, string>>;
  /** The flow, pointed at the fake. */
  flow(fake: FakeAuthorizationServer, time: FakeTime): CloudSignInFlow;
  /** Lets the fake connect the User at once (one AWS role; nothing to do for Azure). */
  prepare(fake: FakeAuthorizationServer): void;
  /** The Cloud_Identity name that a connect gives. */
  expectedName(fake: FakeAuthorizationServer): string;
  /** The fake operation of the token endpoint. */
  readonly tokenOperation: FakeOperation;
  /** The refresh token that a token request redeemed, or none for another grant. */
  refreshTokenSent(request: RecordedRequest): string | undefined;
  /** Every token, key, and secret that the credentials carry. */
  secretsOf(credentials: CloudCredentials): string[];
  /** The refresh token that the credentials carry. */
  refreshTokenOf(credentials: CloudCredentials): string | undefined;
}

const AWS: Provider = {
  name: "AWS",
  signInOptions: {
    region: "eu-west-1",
    issuerUrl: "https://example.awsapps.com/start",
    accountId: ACCOUNT,
  },
  flow: (fake) =>
    createAwsCloudSignInFlow({
      endpoints: { oidc: fake.awsOidcEndpoint, portal: fake.awsPortalEndpoint },
    }),
  prepare: (fake) => {
    fake.config.aws.rolesByAccount[ACCOUNT] = ["PowerUser"];
  },
  expectedName: () => awsIdentityName("PowerUser", ACCOUNT),
  tokenOperation: "aws-create-token",
  refreshTokenSent: ({ body }) =>
    body?.["grantType"] === "refresh_token" ? String(body["refreshToken"]) : undefined,
  secretsOf: (credentials) => {
    if (!(credentials instanceof AwsCloudCredentials)) throw new Error("expected AWS credentials");
    const { roleCredentials, renewal } = credentials.reveal();
    return [
      roleCredentials.accessKeyId,
      roleCredentials.secretAccessKey,
      roleCredentials.sessionToken,
      ...(renewal === undefined ? [] : [renewal.clientSecret, renewal.refreshToken]),
    ];
  },
  refreshTokenOf: (credentials) =>
    credentials instanceof AwsCloudCredentials
      ? credentials.reveal().renewal?.refreshToken
      : undefined,
};

const AZURE: Provider = {
  name: "Azure",
  signInOptions: { tenantId: TENANT, clientId: "rackwalk-sign-in" },
  flow: (fake, time) =>
    createAzureCloudSignInFlow({ authorityHost: fake.azureAuthorityHost, now: () => time.now() }),
  prepare: () => undefined,
  expectedName: (fake) =>
    `${fake.config.azure.user.name} (${fake.config.azure.user.preferredUsername})`,
  tokenOperation: "azure-token",
  refreshTokenSent: ({ body }) =>
    body?.["grant_type"] === "refresh_token" ? String(body["refresh_token"]) : undefined,
  secretsOf: (credentials) => {
    if (!(credentials instanceof AzureCloudCredentials)) {
      throw new Error("expected Azure credentials");
    }
    const { accessToken, renewal } = credentials.reveal();
    return [accessToken.token, ...(renewal === undefined ? [] : [renewal.refreshToken])];
  },
  refreshTokenOf: (credentials) =>
    credentials instanceof AzureCloudCredentials
      ? credentials.reveal().renewal?.refreshToken
      : undefined,
};

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

interface Run {
  readonly signed: SignedInBackend;
  readonly url: string;
  readonly time: FakeTime;
  readonly fake: FakeAuthorizationServer;
  readonly problems: BackendProblem[];
}

const runs: SignedInBackend[] = [];
const fakes: FakeAuthorizationServer[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const run of runs.splice(0)) await run.backend.stop();
  for (const fake of fakes.splice(0)) await fake.close();
});

function configFor(provider: Provider) {
  return {
    storage: { sqlitePath: ":memory:" },
    cloudConnections: [
      {
        id: CONNECTION,
        name: `${provider.name} account`,
        adapterType: "simulated",
        simulated: {
          seed: 8401,
          regionCount: 1,
          availabilityZonesPerRegion: 1,
          hostsPerAvailabilityZone: 1,
          vmsPerAvailabilityZone: 1,
        },
        cloudSignIn: { options: provider.signInOptions },
      },
    ],
  };
}

/** Starts the fake and the backend whose `simulated` Cloud_Sign_In is the provider's flow. */
async function started(provider: Provider): Promise<Run> {
  const { time, ticker } = fakeAdapterRuntime(START);
  const fake = await FakeAuthorizationServer.start({
    now: () => time.now(),
    aws: { roleCredentialsLifetimeSeconds: LIFETIME_SECONDS },
    azure: { tenantId: TENANT, accessTokenLifetimeSeconds: LIFETIME_SECONDS },
  });
  fakes.push(fake);
  const problems: BackendProblem[] = [];
  const signed = await createSignedInBackend(configFor(provider), EXTENSION_MODULES, time, {
    listen: { host: "127.0.0.1", port: 0 },
    timers: time,
    ticker,
    env: {},
    onProblem: (problem) => problems.push(problem),
    cloudSignInFlows: { simulated: provider.flow(fake, time) },
  });
  runs.push(signed);
  const { url } = await signed.start();
  return { signed, url, time, fake, problems };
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

/** Lets settled promises be handled. */
async function flush(): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await new Promise<void>((done) => setImmediate(done));
  }
}

function textOf(data: WebSocket.RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.isBuffer(data) ? data.toString("utf8") : Buffer.from(data).toString("utf8");
}

/** Opens the User's State_Sync socket; the returned array collects every raw message text. */
async function openSocket(run: Run, user: SignedInUser): Promise<string[]> {
  const before = run.signed.backend.hub.clientCount;
  const socket = new WebSocket(`${run.url.replace(/^http/, "ws")}${STATE_SYNC_PATH}`, {
    headers: user.headers,
  });
  sockets.push(socket);
  const texts: string[] = [];
  socket.on("message", (data) => texts.push(textOf(data)));
  await until(
    () => run.signed.backend.hub.clientCount === before + 1,
    "the hub registered the socket",
  );
  return texts;
}

/** The session messages among the socket's texts. */
function sessionMessages(texts: readonly string[]): Record<string, unknown>[] {
  return texts
    .map((text) => JSON.parse(text) as Record<string, unknown>)
    .filter(({ type }) => type === "cloud-identities" || type === "cloud-sign-in-result");
}

/** Opens the popup's start page; the flow answers a 302 to the provider. */
async function startSignIn(run: Run, user: SignedInUser): Promise<URL> {
  const path = AUTH_PATHS.cloudSignInStart.replace(":connectionId", CONNECTION);
  const response = await fetch(`${run.url}${path}`, {
    headers: { cookie: user.cookie },
    redirect: "manual",
  });
  const location = response.headers.get("location");
  if (response.status !== 302 || location === null) {
    throw new Error(`The start route answered ${response.status}: ${await response.text()}`);
  }
  expect(response.headers.get("cache-control")).toBe("no-store");
  return new URL(location);
}

/** The provider's redirect back, sent to the backend's callback route. */
async function callback(
  run: Run,
  user: SignedInUser,
  back: URL,
): Promise<{ status: number; body: string }> {
  const response = await fetch(`${run.url}${AUTH_PATHS.cloudSignInCallback}${back.search}`, {
    headers: { cookie: user.cookie },
    redirect: "manual",
  });
  return { status: response.status, body: await response.text() };
}

/** Posts the choose form as the popup would. */
async function choose(
  run: Run,
  user: SignedInUser,
  pendingId: string,
  choice: string,
): Promise<{ status: number; body: string }> {
  const response = await fetch(`${run.url}${AUTH_PATHS.cloudSignInChoose}`, {
    method: "POST",
    headers: { ...user.headers, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ pendingId, choice }).toString(),
    redirect: "manual",
  });
  return { status: response.status, body: await response.text() };
}

async function sessionInfo(
  run: Run,
  user: SignedInUser,
): Promise<{ text: string; status: CloudIdentityStatus | undefined }> {
  const response = await fetch(`${run.url}${ACCESS_ROUTES.session}`, {
    headers: { cookie: user.cookie },
  });
  expect(response.status).toBe(200);
  const text = await response.text();
  const info = JSON.parse(text) as SessionInfo;
  return {
    text,
    status: info.cloudIdentities.find(({ connectionId }) => connectionId === CONNECTION),
  };
}

function credentialsOf(run: Run, user: SignedInUser): CloudCredentials | undefined {
  return run.signed.backend.vault.credentialsFor(
    sessionKeyOf(user.cookieValue),
    userIdOf(user.identity),
    CONNECTION,
  );
}

function vaultStatusOf(run: Run, user: SignedInUser): CloudIdentityStatus | undefined {
  return run.signed.backend.vault
    .status(sessionKeyOf(user.cookieValue))
    .find(({ connectionId }) => connectionId === CONNECTION);
}

function auditEntries(run: Run, eventType: string): Record<string, unknown>[] {
  return (run.signed.auditOutput.entries as Record<string, unknown>[]).filter(
    (entry) => entry.eventType === eventType,
  );
}

/** Starts the Cloud_Sign_In, plays the browser at the fake, and calls back. */
async function signInAtProvider(run: Run, user: SignedInUser) {
  const authorize = await startSignIn(run, user);
  const back = await run.fake.signIn(authorize.href);
  return { authorize, back, answer: await callback(run, user, back) };
}

/** Moves the fake clock in one-second steps until the fake received a refresh grant. */
async function advanceUntilRefresh(run: Run, provider: Provider): Promise<RecordedRequest> {
  const refreshOf = () =>
    run.fake
      .requestsTo(provider.tokenOperation)
      .find((request) => provider.refreshTokenSent(request) !== undefined);
  for (let second = 0; second < LIFETIME_SECONDS && refreshOf() === undefined; second += 1) {
    run.time.advance(1_000);
    await flush();
  }
  const request = refreshOf();
  if (request === undefined) throw new Error("The vault sent no refresh grant to the provider.");
  return request;
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("the production Cloud_Sign_In flows (task 8.4)", () => {
  it("PRODUCTION_CLOUD_SIGN_IN_FLOWS holds the AWS and Azure flows that the tests point at the fake", async () => {
    const fake = await FakeAuthorizationServer.start();
    fakes.push(fake);
    const { time } = fakeAdapterRuntime(START);
    expect(PRODUCTION_CLOUD_SIGN_IN_FLOWS.aws?.descriptor).toEqual(AWS.flow(fake, time).descriptor);
    expect(PRODUCTION_CLOUD_SIGN_IN_FLOWS.azure?.descriptor).toEqual(
      AZURE.flow(fake, time).descriptor,
    );
    expect(PRODUCTION_CLOUD_SIGN_IN_FLOWS.aws?.descriptor.method).toBe("provider");
    expect(PRODUCTION_CLOUD_SIGN_IN_FLOWS.azure?.descriptor.method).toBe("provider");
  });
});

describe.each([AWS, AZURE])(
  "the $name Cloud_Sign_In over the popup routes (task 8.4)",
  (provider) => {
    it("redirects with PKCE S256 and the pending state, connects, and sends no token or key to the client", async () => {
      const run = await started(provider);
      provider.prepare(run.fake);
      const user = await run.signed.signIn("Member");
      const socket = await openSocket(run, user);

      const { authorize, back, answer } = await signInAtProvider(run, user);

      // The redirect: PKCE S256 with a challenge, and the pending identifier as `state`, which the
      // provider sends back and the callback route finds in the Session (Req 2.9).
      expect(authorize.origin).toBe(run.fake.origin);
      expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
      expect(authorize.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const state = authorize.searchParams.get("state");
      expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(back.searchParams.get("state")).toBe(state);
      expect(back.pathname).toBe(AUTH_PATHS.cloudSignInCallback);
      if (provider === AZURE) {
        expect(authorize.searchParams.get("scope")?.split(" ")).toEqual(
          expect.arrayContaining([ARM_SCOPE, "offline_access"]),
        );
      }
      // The fake checked the PKCE verifier against the challenge when it issued the tokens.
      const [exchange] = run.fake.requestsTo(provider.tokenOperation);
      expect(exchange?.status).toBe(200);

      // Connected, with the provider's name for the Cloud_Identity.
      const name = provider.expectedName(run.fake);
      if (provider === AWS) expect(name).toContain("PowerUser");
      expect(answer.status).toBe(200);
      expect(answer.body).toContain(`Connected as ${name}.`);
      const credentials = credentialsOf(run, user);
      expect(credentials).toBeDefined();
      if (credentials === undefined) return;
      expect(vaultStatusOf(run, user)).toMatchObject({ state: "connected", identityName: name });
      const session = await sessionInfo(run, user);
      expect(session.status).toMatchObject({ state: "connected", identityName: name });
      await until(
        () => sessionMessages(socket).some(({ type }) => type === "cloud-sign-in-result"),
        "the socket received the cloud-sign-in-result",
      );
      expect(sessionMessages(socket)).toEqual([
        expect.objectContaining({ type: "cloud-identities" }),
        { type: "cloud-sign-in-result", connectionId: CONNECTION, outcome: "connected" },
      ]);

      // No token, key, or secret of the credentials reaches the client: not the SessionInfo, not
      // the pushed Cloud_Identity status, not the popup page, and not the Audit_Log.
      const secrets = provider.secretsOf(credentials);
      expect(secrets.length).toBeGreaterThan(1);
      const auditText = JSON.stringify(run.signed.auditOutput.entries);
      for (const secret of secrets) {
        expect(secret.length).toBeGreaterThan(8);
        expect(session.text).not.toContain(secret);
        for (const text of socket) expect(text).not.toContain(secret);
        expect(answer.body).not.toContain(secret);
        expect(auditText).not.toContain(secret);
      }
      expect(auditEntries(run, "cloud-sign-in")).toEqual([
        expect.objectContaining({ cloudIdentity: name, outcome: "Succeeded" }),
      ]);
      expect(run.problems).toEqual([]);
    }, 30_000);

    it("fails a refused code and leaves the vault unchanged", async () => {
      const run = await started(provider);
      provider.prepare(run.fake);
      const user = await run.signed.signIn("Member");
      const socket = await openSocket(run, user);

      const authorize = await startSignIn(run, user);
      const back = await run.fake.signIn(authorize.href);
      run.fake.refuseCode(back.searchParams.get("code") ?? "");
      const answer = await callback(run, user, back);

      expect(answer.status).toBe(200);
      expect(answer.body).toContain("invalid");
      expect(credentialsOf(run, user)).toBeUndefined();
      expect(vaultStatusOf(run, user)?.state).toBe("none");
      expect((await sessionInfo(run, user)).status?.state).toBe("none");
      const [exchange] = run.fake.requestsTo(provider.tokenOperation);
      expect(exchange?.status).toBe(400);
      await until(
        () => sessionMessages(socket).some(({ type }) => type === "cloud-sign-in-result"),
        "the socket received the cloud-sign-in-result",
      );
      expect(sessionMessages(socket)).toEqual([
        expect.objectContaining({
          type: "cloud-sign-in-result",
          connectionId: CONNECTION,
          outcome: "failed",
        }),
      ]);
      expect(auditEntries(run, "cloud-sign-in")).toEqual([]);
      expect(auditEntries(run, "cloud-sign-in-failed")).toHaveLength(1);

      // The pending Cloud_Sign_In ended: the same callback again finds nothing.
      const again = await callback(run, user, back);
      expect(again.status).toBe(400);
      expect(credentialsOf(run, user)).toBeUndefined();
    }, 30_000);

    it("renews the credentials with the refresh token before they expire", async () => {
      const run = await started(provider);
      provider.prepare(run.fake);
      const user = await run.signed.signIn("Member");
      const { answer } = await signInAtProvider(run, user);
      expect(answer.status).toBe(200);
      const first = credentialsOf(run, user);
      const refreshToken = first === undefined ? undefined : provider.refreshTokenOf(first);
      expect(refreshToken).toBeDefined();
      const firstSecrets = first === undefined ? [] : provider.secretsOf(first);

      // The vault renews at half the 2-minute lifetime, with the refresh token that the sign-in got.
      const refresh = await advanceUntilRefresh(run, provider);
      expect(provider.refreshTokenSent(refresh)).toBe(refreshToken);
      expect(run.time.now() - START).toBeLessThan(LIFETIME_SECONDS * 1000);
      await until(() => credentialsOf(run, user) !== first, "the vault holds renewed credentials");
      expect(refresh.status).toBe(200);

      const renewed = credentialsOf(run, user);
      expect(renewed).toBeDefined();
      if (renewed === undefined) return;
      if (provider === AWS) {
        // New role credentials were minted with the new access token.
        expect(run.fake.requestsTo("aws-get-role-credentials")).toHaveLength(2);
      }
      expect(provider.secretsOf(renewed)[0]).not.toBe(firstSecrets[0]);

      // Past the first credentials' expiry the Cloud_Identity is still connected, without a new
      // sign-in: the renewed credentials are renewed in turn with the rotated refresh token.
      const rotated = provider.refreshTokenOf(renewed);
      run.time.advanceTo(START + LIFETIME_SECONDS * 1000 + 1_000);
      await flush();
      await until(() => {
        const current = credentialsOf(run, user);
        return current !== undefined && current !== renewed;
      }, "the vault renewed the credentials a second time");
      const refreshes = run.fake
        .requestsTo(provider.tokenOperation)
        .map((request) => provider.refreshTokenSent(request))
        .filter((sent) => sent !== undefined);
      expect(refreshes).toEqual([refreshToken, rotated]);
      expect(vaultStatusOf(run, user)?.state).toBe("connected");
      const session = await sessionInfo(run, user);
      expect(session.status?.state).toBe("connected");
      for (const secret of provider.secretsOf(renewed)) expect(session.text).not.toContain(secret);
      expect(auditEntries(run, "cloud-identity-expired")).toEqual([]);
      expect(run.problems).toEqual([]);
    }, 30_000);
  },
);

describe("the AWS role choice (task 8.4)", () => {
  it("asks the User to choose among several roles and connects the chosen one (Req 2.21)", async () => {
    const run = await started(AWS);
    run.fake.config.aws.rolesByAccount[ACCOUNT] = ["ReadOnly", "Admin", "Operator"];
    const user = await run.signed.signIn("Member");
    const socket = await openSocket(run, user);

    const { authorize, answer } = await signInAtProvider(run, user);

    // The choose page: one choice per role, and nothing connected yet.
    expect(answer.status).toBe(200);
    for (const role of ["ReadOnly", "Admin", "Operator"]) {
      expect(answer.body).toContain(`value="${role}"`);
      expect(answer.body).toContain(awsIdentityName(role, ACCOUNT));
    }
    expect(credentialsOf(run, user)).toBeUndefined();
    expect(run.fake.requestsTo("aws-get-role-credentials")).toHaveLength(0);

    const pendingId = authorize.searchParams.get("state") ?? "";
    expect(answer.body).toContain(`name="pendingId" value="${pendingId}"`);
    const chosen = await choose(run, user, pendingId, "Admin");
    const name = awsIdentityName("Admin", ACCOUNT);
    expect(chosen.status).toBe(200);
    expect(chosen.body).toContain(`Connected as ${name}.`);
    expect(vaultStatusOf(run, user)).toMatchObject({ state: "connected", identityName: name });
    expect((await sessionInfo(run, user)).status).toMatchObject({
      state: "connected",
      identityName: name,
    });
    const [mint] = run.fake.requestsTo("aws-get-role-credentials");
    expect(mint?.query).toMatchObject({ account_id: ACCOUNT, role_name: "Admin" });

    const credentials = credentialsOf(run, user);
    expect(credentials).toBeDefined();
    if (credentials === undefined) return;
    await until(
      () => sessionMessages(socket).some(({ type }) => type === "cloud-sign-in-result"),
      "the socket received the cloud-sign-in-result",
    );
    const session = await sessionInfo(run, user);
    for (const secret of AWS.secretsOf(credentials)) {
      expect(session.text).not.toContain(secret);
      expect(chosen.body).not.toContain(secret);
      for (const text of socket) expect(text).not.toContain(secret);
    }
    expect(run.problems).toEqual([]);
  }, 30_000);

  it("fails with the message when the User holds no role for the account (Req 2.22)", async () => {
    const run = await started(AWS);
    run.fake.config.aws.rolesByAccount[ACCOUNT] = [];
    const user = await run.signed.signIn("Member");
    const socket = await openSocket(run, user);

    const { answer } = await signInAtProvider(run, user);

    const reason = noRoleReason(ACCOUNT);
    expect(answer.status).toBe(200);
    expect(answer.body).toContain(reason);
    expect(credentialsOf(run, user)).toBeUndefined();
    expect(vaultStatusOf(run, user)?.state).toBe("none");
    expect(run.fake.requestsTo("aws-get-role-credentials")).toHaveLength(0);
    await until(
      () => sessionMessages(socket).some(({ type }) => type === "cloud-sign-in-result"),
      "the socket received the cloud-sign-in-result",
    );
    expect(sessionMessages(socket)).toEqual([
      { type: "cloud-sign-in-result", connectionId: CONNECTION, outcome: "failed", reason },
    ]);
    expect(auditEntries(run, "cloud-sign-in-failed")).toEqual([
      expect.objectContaining({ reason, outcome: expect.any(String) }),
    ]);
    expect(run.problems).toEqual([]);
  }, 30_000);
});
