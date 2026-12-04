// AWS sign-in integration test (keyless-connections tasks.md, task 19.2; design.md, design
// choices 1 and 2; Req 1.1, 1.2, 2.1, 2.2, 2.3, 2.4, 3.3).
//
// The whole backend runs in-process through `createSignedInBackend`, on a fake clock with fake
// timers, with `server.publicUrl` set to `https://rackwalk.example.com`, a URL off the loopback
// interface, on which the unfixed authorization-code registration failed (bugfix 1.1). The AWS
// Cloud_Sign_In flow points at the in-process fake authorization server, whose `RegisterClient`
// refuses any redirect URI off the loopback interface, as IAM Identity Center does. The
// Cloud_Connection runs the Simulated_Adapter, so nothing contacts a cloud.
//
// An Operator signs in, opens the State_Sync socket, and opens the popup's start page: the
// backend registers a device-grant client without redirect URIs and answers a 302 to the fake's
// verification URL, and the socket receives the user code (criteria 2.1, 2.2). The DevicePoller
// polls `CreateToken` on the fake timers and keeps waiting while the approval is pending
// (criterion 2.3). The test plays the User who approves at the fake; the User holds several roles,
// so the socket receives the choice of role, which the opener posts with `Accept:
// application/json` (criterion 2.4). The result arrives over the socket, and the vault holds the
// Cloud_Identity with the chosen role.
//
// The permission check. The Simulated_Adapter answers Unknown for credentials that are no
// simulated credentials, so the adapter of this test keeps the Simulated_Adapter and replaces only
// its `checkPermissions` with the provider's answer for a role: Permitted for the role credentials
// that the fake minted for the role `Operator`, Refused for those of another role, Unknown for any
// other credentials. Each check records the credentials it received, so the test sees that the
// permission check runs with the Operator's own Cloud_Identity, and that a second Member without
// a Cloud_Identity gets no answer and causes no check (criterion 3.3).
//
// HTTP and the socket run on real time, and the test waits on real events only, never a fixed
// sleep.
import {
  AUTH_PATHS,
  type CloudAdapter,
  COMPUTE_KINDS,
  type ConnectionId,
  type EntityKey,
  OPERATION_ROUTES,
  type OpaqueCredentials,
  type OperationName,
  type OperationPermission,
  type PermissionsResponse,
  STATE_SYNC_PATH,
} from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  AwsCloudCredentials,
  awsIdentityName,
  createAwsCloudSignInFlow,
} from "../src/adapters/aws/sign-in-flow.js";
import { type AdapterConstructor, simulatedAdapterConstructor } from "../src/adapters/factory.js";
import { sessionKeyOf, userIdOf } from "../src/auth/session-store.js";
import type { BackendProblem } from "../src/backend.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
import { FakeAuthorizationServer } from "./support/fake-authorization-server.js";
import { type FakeTime, fakeAdapterRuntime } from "./support/fake-runtime.js";
import {
  createSignedInBackend,
  type SignedInBackend,
  type SignedInUser,
} from "./support/signed-in-backend.js";

/** The fake clock's time at startup: 2026-12-08T09:00:00Z. */
const START = Date.UTC(2026, 11, 8, 9, 0, 0);
const PUBLIC_URL = "https://rackwalk.example.com";
const CONNECTION = "aws-lab" as ConnectionId;
const ACCOUNT = "123456789012";
const ROLES = ["ReadOnly", "Operator"];
const PERMITTED_ROLE = "Operator";
/** The polling interval that the fake gives each device authorization (its default, 5 s). */
const DEVICE_INTERVAL_MS = 5_000;

// ---------------------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------------------

/** One permission check that reached the adapter. */
interface Check {
  readonly credentials: OpaqueCredentials;
  readonly operations: readonly OperationName[];
}

interface Run {
  readonly signed: SignedInBackend;
  readonly url: string;
  readonly time: FakeTime;
  readonly fake: FakeAuthorizationServer;
  readonly problems: BackendProblem[];
  readonly checks: Check[];
}

const runs: SignedInBackend[] = [];
const fakes: FakeAuthorizationServer[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const run of runs.splice(0)) await run.backend.stop();
  for (const fake of fakes.splice(0)) await fake.close();
});

const CONFIG = {
  server: { publicUrl: PUBLIC_URL },
  storage: { sqlitePath: ":memory:" },
  cloudConnections: [
    {
      id: CONNECTION,
      name: "AWS lab",
      adapterType: "simulated",
      simulated: {
        seed: 1902,
        regionCount: 1,
        availabilityZonesPerRegion: 1,
        hostsPerAvailabilityZone: 1,
        vmsPerAvailabilityZone: 2,
      },
      cloudSignIn: {
        options: {
          region: "eu-west-1",
          issuerUrl: "https://example.awsapps.com/start",
          accountId: ACCOUNT,
        },
      },
    },
  ],
};

/** The access key ids of the role credentials that the fake minted, by role. */
function mintedKeys(fake: FakeAuthorizationServer): Map<string, string> {
  const keys = new Map<string, string>();
  for (const request of fake.requestsTo("aws-get-role-credentials")) {
    const role = String(request.query?.["role_name"]);
    const answered = request.answered as { roleCredentials?: { accessKeyId?: string } } | undefined;
    const key = answered?.roleCredentials?.accessKeyId;
    if (request.status === 200 && key !== undefined) keys.set(key, role);
  }
  return keys;
}

/** The provider's answer to a permission check of the credentials (file header). */
function providerAnswer(
  fake: FakeAuthorizationServer,
  credentials: OpaqueCredentials,
): OperationPermission {
  if (!(credentials instanceof AwsCloudCredentials)) return "Unknown";
  const role = mintedKeys(fake).get(credentials.reveal().roleCredentials.accessKeyId);
  if (role === undefined) return "Unknown";
  return role === PERMITTED_ROLE ? "Permitted" : "Refused";
}

/** The Simulated_Adapter with the provider's permission check, which records each check. */
function adapterWithProviderCheck(
  fake: FakeAuthorizationServer,
  checks: Check[],
): AdapterConstructor {
  return (connection, context) => {
    const adapter = simulatedAdapterConstructor(connection, context);
    const operations = adapter.operations;
    if (operations === undefined) return adapter;
    const checked: NonNullable<CloudAdapter["operations"]> = {
      submit: (request) => operations.submit(request),
      checkPermissions(_target, names, credentials) {
        checks.push({ credentials, operations: [...names] });
        const answer = providerAnswer(fake, credentials);
        return Promise.resolve(new Map(names.map((name) => [name, answer])));
      },
    };
    // The adapter keeps its own methods, whose private state a proxy would not reach.
    Object.defineProperty(adapter, "operations", { value: checked, configurable: true });
    return adapter;
  };
}

async function started(): Promise<Run> {
  const { time, ticker } = fakeAdapterRuntime(START);
  const fake = await FakeAuthorizationServer.start({ now: () => time.now() });
  fakes.push(fake);
  const problems: BackendProblem[] = [];
  const checks: Check[] = [];
  const signed = await createSignedInBackend(CONFIG, EXTENSION_MODULES, time, {
    listen: { host: "127.0.0.1", port: 0 },
    timers: time,
    ticker,
    env: {},
    onProblem: (problem) => problems.push(problem),
    adapterConstructors: { simulated: adapterWithProviderCheck(fake, checks) },
    cloudSignInFlows: {
      simulated: createAwsCloudSignInFlow({
        endpoints: { oidc: fake.awsOidcEndpoint, portal: fake.awsPortalEndpoint },
        clock: time,
      }),
    },
  });
  runs.push(signed);
  const { url } = await signed.start();
  return { signed, url, time, fake, problems, checks };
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

/** Opens the User's State_Sync socket; the returned array collects every message. */
async function openSocket(run: Run, user: SignedInUser): Promise<Record<string, unknown>[]> {
  const before = run.signed.backend.hub.clientCount;
  const socket = new WebSocket(`${run.url.replace(/^http/, "ws")}${STATE_SYNC_PATH}`, {
    headers: user.headers,
  });
  sockets.push(socket);
  const messages: Record<string, unknown>[] = [];
  socket.on("message", (data) => messages.push(JSON.parse(textOf(data))));
  await until(
    () => run.signed.backend.hub.clientCount === before + 1,
    "the hub registered the socket",
  );
  return messages;
}

function ofType(messages: readonly Record<string, unknown>[], type: string, stage?: string) {
  return messages.filter(
    (message) => message["type"] === type && (stage === undefined || message["stage"] === stage),
  );
}

/** Moves the fake clock by one polling interval and waits for the poll's CreateToken answer. */
async function pollOnce(run: Run): Promise<void> {
  const before = run.fake.requestsTo("aws-create-token").length;
  run.time.advance(DEVICE_INTERVAL_MS);
  await flush();
  await until(
    () => run.fake.requestsTo("aws-create-token").length > before,
    "the DevicePoller asked for the token",
  );
}

/** The key of a VM of the Cloud_Connection, once the first refresh is in. */
async function aVm(run: Run): Promise<EntityKey> {
  let vm: EntityKey | undefined;
  await until(async () => {
    vm = run.signed.backend.sync
      .state(CONNECTION)
      ?.inventory.entities.find(({ kind }) => kind === COMPUTE_KINDS.vm)?.key;
    if (vm === undefined) {
      run.time.advance(1_000);
      await flush();
    }
    return vm !== undefined;
  }, "the first refresh reported a VM");
  if (vm === undefined) throw new Error("no VM");
  return vm;
}

async function permissionsOf(
  run: Run,
  user: SignedInUser,
  target: EntityKey,
): Promise<PermissionsResponse["permissions"]> {
  const response = await fetch(`${run.url}${OPERATION_ROUTES.permissions}`, {
    method: "POST",
    headers: { ...user.headers, "content-type": "application/json" },
    body: JSON.stringify({ targets: [target] }),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as PermissionsResponse).permissions;
}

// ---------------------------------------------------------------------------------------------
// Test
// ---------------------------------------------------------------------------------------------

describe("the AWS Cloud_Sign_In on a backend off the loopback interface (task 19.2)", () => {
  it("connects through the device grant, offers the role choice in the opener, and checks permissions under the new Cloud_Identity", async () => {
    const run = await started();
    run.fake.config.aws.rolesByAccount[ACCOUNT] = [...ROLES];
    expect(run.signed.origin).toBe(PUBLIC_URL);
    const operator = await run.signed.signIn("Member");
    const socket = await openSocket(run, operator);
    const vm = await aVm(run);

    // No Cloud_Identity yet: the permission check gives no answer and reaches no adapter.
    expect(await permissionsOf(run, operator, vm)).toEqual([]);
    expect(run.checks).toEqual([]);

    // The popup's start page: a 302 to the fake's verification URL (criterion 2.1, bugfix 1.1).
    const startedAt = run.time.now();
    const start = await fetch(
      `${run.url}${AUTH_PATHS.cloudSignInStart.replace(":connectionId", CONNECTION)}`,
      { headers: { cookie: operator.cookie }, redirect: "manual" },
    );
    expect(start.status, await start.text()).toBe(302);
    const [registration] = run.fake.requestsTo("aws-register-client");
    expect(registration?.status).toBe(200);
    expect(registration?.body).toMatchObject({
      clientType: "public",
      grantTypes: expect.arrayContaining([
        "urn:ietf:params:oauth:grant-type:device_code",
        "refresh_token",
      ]),
    });
    expect(registration?.body).not.toHaveProperty("redirectUris");
    expect(run.fake.requestsTo("aws-authorize")).toHaveLength(0);
    const [device] = run.fake.requestsTo("aws-start-device-authorization");
    const answered = device?.answered as
      | { userCode: string; verificationUriComplete: string; expiresIn: number }
      | undefined;
    if (answered === undefined) throw new Error("The flow started no device authorization.");
    expect(start.headers.get("location")).toBe(answered.verificationUriComplete);
    expect(new URL(answered.verificationUriComplete).origin).toBe(run.fake.origin);

    // The user code over the socket (criterion 2.2).
    await until(
      () => ofType(socket, "cloud-sign-in-progress", "approve").length > 0,
      "the socket received the user code",
    );
    expect(ofType(socket, "cloud-sign-in-progress", "approve")).toEqual([
      expect.objectContaining({
        connectionId: CONNECTION,
        userCode: answered.userCode,
        expiresAt: startedAt + answered.expiresIn * 1000,
      }),
    ]);

    // Polling keeps waiting while the approval is pending (criterion 2.3).
    await pollOnce(run);
    expect(ofType(socket, "cloud-sign-in-result")).toEqual([]);

    // The Operator approves at the fake; the next poll gets the token and the choice of role.
    run.fake.approveDevice(answered.userCode);
    await pollOnce(run);
    await until(
      () => ofType(socket, "cloud-sign-in-progress", "choose").length > 0,
      "the socket received the choice of role",
    );
    const [choice] = ofType(socket, "cloud-sign-in-progress", "choose");
    expect(choice).toMatchObject({
      connectionId: CONNECTION,
      choices: ROLES.map((id) => ({ id, label: awsIdentityName(id, ACCOUNT) })),
    });
    expect(ofType(socket, "cloud-sign-in-result")).toEqual([]);

    // The opener posts the choice (criterion 2.4).
    const chosen = await fetch(`${run.url}${AUTH_PATHS.cloudSignInChoose}`, {
      method: "POST",
      headers: {
        ...operator.headers,
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams({
        pendingId: String(choice?.["pendingId"]),
        choice: PERMITTED_ROLE,
      }).toString(),
      redirect: "manual",
    });
    expect(chosen.status, await chosen.text()).toBe(204);
    await until(
      () => ofType(socket, "cloud-sign-in-result").length > 0,
      "the socket received the result",
    );
    expect(ofType(socket, "cloud-sign-in-result")).toEqual([
      { type: "cloud-sign-in-result", connectionId: CONNECTION, outcome: "connected" },
    ]);
    const credentials = run.signed.backend.vault.credentialsFor(
      sessionKeyOf(operator.cookieValue),
      userIdOf(operator.identity),
      CONNECTION,
    );
    if (!(credentials instanceof AwsCloudCredentials)) throw new Error("no AWS Cloud_Identity");
    expect(mintedKeys(run.fake).get(credentials.reveal().roleCredentials.accessKeyId)).toBe(
      PERMITTED_ROLE,
    );

    // The permission check runs with the Operator's own Cloud_Identity (criterion 3.3).
    const permissions = await permissionsOf(run, operator, vm);
    expect(permissions.length).toBeGreaterThan(0);
    for (const entry of permissions) {
      expect(entry).toMatchObject({ target: vm, permission: "Permitted" });
    }
    expect(run.checks).toHaveLength(1);
    expect(run.checks[0]?.credentials).toBe(credentials);
    expect([...(run.checks[0]?.operations ?? [])].sort()).toEqual(
      permissions.map(({ operation }) => operation).sort(),
    );

    // Another Member without a Cloud_Identity gets no answer and no check with the Operator's.
    const other = await run.signed.signIn("Member");
    expect(await permissionsOf(run, other, vm)).toEqual([]);
    expect(run.checks).toHaveLength(1);
    expect(run.problems).toEqual([]);
  }, 30_000);
});
