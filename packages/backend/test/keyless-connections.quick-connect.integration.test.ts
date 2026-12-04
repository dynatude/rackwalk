// Quick_Connect integration test (keyless-connections tasks.md, task 19.3; design.md, design
// choices 5 to 9 and 15; Req 2.6, 2.7, 2.8, 2.10, 2.11, 2.12, 2.13, 2.23).
//
// The whole backend runs in-process through `createSignedInBackend`, on a fake clock with fake
// timers, beside the in-process fake authorization server, as in the AWS sign-in integration test
// and the secrets property test. The AWS flow and the Azure flow through the Rackwalk_Entra_App
// point at the fake, and the readers shell's Azure qualifying check reads
// `Microsoft.Authorization/permissions` at the fake's ARM (`quickConnectArmEndpoint`).
//
// The `aws` and `azure` adapter types run the Simulated_Adapter underneath, so nothing contacts a
// cloud. Each read of the Inventory first asks the Cloud_Connection's reader source
// (`context.readerSources`) for the Reading_Cloud_Identity's credentials, as the Production_Adapters
// do, and records what it got: on AWS the access key id of the reader's role credentials; on Azure
// the reader's ARM token and the outcome of the Azure Monitor metrics token request (criterion
// 2.13), which the fake issues or refuses with `invalid_resource`. A read whose metrics token is
// refused goes on, as the Azure client keeps the refusal for the Activity reads only (design
// choice 9). So the records show under whose Cloud_Identity each read ran, and that none ran in the
// No_Reader state.
//
// Each case: an Administrator creates a Quick_Connect Cloud_Connection through a ConnectionDraft
// and the Data_Halls appear (criteria 2.6 to 2.8); the Administrator's Session ends, and the
// status reports `noReader` without an Unavailable mark while nothing is read (criterion 2.12); a
// second User whose Cloud_Identity qualifies connects, and reading resumes under that identity
// (criteria 2.10, 2.11), with `cloud-connection-reader-stopped` and
// `cloud-connection-reader-started` in the Audit_Log (criterion 2.23).
//
// HTTP and the socket run on real time, and the test waits on real events only, never a fixed
// sleep.
import { randomBytes } from "node:crypto";
import {
  ADMIN_ROUTES,
  AUTH_PATHS,
  type CloudConnectionStatus,
  type ConnectionId,
  STATE_SYNC_PATH,
} from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { AwsCloudCredentials, createAwsCloudSignInFlow } from "../src/adapters/aws/sign-in-flow.js";
import {
  AZURE_METRICS_SCOPE,
  AzureMetricsTokenRefusedError,
} from "../src/adapters/azure/client.js";
import {
  AzureCloudCredentials,
  createAzureCloudSignInFlow,
} from "../src/adapters/azure/sign-in-flow.js";
import {
  type AdapterConstructor,
  type AdapterConstructors,
  DEFAULT_CLOUD_SIGN_IN_FLOWS,
  simulatedAdapterConstructor,
} from "../src/adapters/factory.js";
import { sessionKeyOf, userIdOf } from "../src/auth/session-store.js";
import type { BackendProblem } from "../src/backend.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
import { ARM_AUDIENCE, FakeAuthorizationServer } from "./support/fake-authorization-server.js";
import { type FakeTime, fakeAdapterRuntime } from "./support/fake-runtime.js";
import {
  createSignedInBackend,
  type SignedInBackend,
  type SignedInUser,
} from "./support/signed-in-backend.js";

/** The fake clock's time at startup: 2026-12-09T09:00:00Z. */
const START = Date.UTC(2026, 11, 9, 9, 0, 0);
const ACCOUNT = "123456789012";
const SAVED_ROLE = "RackwalkReader";
const ENTRA_APP = "6f1c2d3e-0000-4000-8000-00000000e1a0";
const ENTRA_SECRET = "entra-app-secret-quick-connect-19-3";
const KEY_ENV = "RACKWALK_CREDENTIAL_KEY";
const ENTRA_ENV = "RACKWALK_ENTRA_CREDENTIAL";
const SUBSCRIPTION = "5b1e2c3d-4e5f-4a60-9b71-c2d3e4f5a6b7";
const ARM_SCOPE = `${ARM_AUDIENCE}/.default`;
const DEVICE_INTERVAL_MS = 5_000;
const REFRESH_INTERVAL_MS = 30_000;

// ---------------------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------------------

/** One read of the Inventory of a Quick_Connect Cloud_Connection. */
interface Read {
  readonly connectionId: ConnectionId;
  /** AWS: the reader's access key id. Azure: the reader's ARM token. None without a reader. */
  readonly credential: string | undefined;
  /** Azure only: the outcome of the metrics token request. */
  readonly metrics?: "issued" | "refused" | "none";
}

interface Run {
  readonly signed: SignedInBackend;
  readonly url: string;
  readonly time: FakeTime;
  readonly fake: FakeAuthorizationServer;
  readonly problems: BackendProblem[];
  readonly reads: Read[];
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
  storage: { sqlitePath: ":memory:", credentialKey: { secretRef: { env: KEY_ENV } } },
  connectionKinds: {
    azure: { entraApp: { clientId: ENTRA_APP, clientSecret: { secretRef: { env: ENTRA_ENV } } } },
  },
  cloudConnections: [
    {
      id: "sim-lab",
      name: "Simulated lab",
      adapterType: "simulated",
      simulated: {
        seed: 1903,
        regionCount: 1,
        availabilityZonesPerRegion: 1,
        hostsPerAvailabilityZone: 1,
        vmsPerAvailabilityZone: 1,
      },
    },
  ],
};

/**
 * The Simulated_Adapter under a Production_Adapter type, whose Inventory reads first ask the
 * reader source for the Reading_Cloud_Identity's credentials and record them (file header).
 */
function readingThroughReader(provider: "aws" | "azure", reads: Read[]): AdapterConstructor {
  return (connection, context) => {
    const adapter = simulatedAdapterConstructor(
      {
        ...connection,
        simSettings: {
          seed: 193,
          hideHosts: false,
          regionCount: 1,
          availabilityZonesPerRegion: 1,
          hostsPerAvailabilityZone: 1,
          vmsPerAvailabilityZone: 2,
          extensionCounts: {},
        },
      },
      context,
    );
    const sources = context.readerSources;
    if (connection.connectionKind !== "quick-connect" || sources === undefined) return adapter;
    const retrieve = adapter.retrieveInventory.bind(adapter);
    const readThrough = async () => {
      if (provider === "aws") {
        const values = sources.aws(connection.id).current();
        reads.push({ connectionId: connection.id, credential: values?.["accessKeyId"]?.reveal() });
      } else {
        const credential = sources.azure(connection.id);
        const arm = await credential.getToken(ARM_SCOPE);
        let metrics: Read["metrics"] = "none";
        try {
          metrics = (await credential.getToken(AZURE_METRICS_SCOPE)) === null ? "none" : "issued";
        } catch (error) {
          if (!(error instanceof AzureMetricsTokenRefusedError)) throw error;
          metrics = "refused";
        }
        reads.push({ connectionId: connection.id, credential: arm?.token, metrics });
      }
      return retrieve();
    };
    // The adapter keeps its own methods, whose private state a proxy would not reach.
    Object.defineProperty(adapter, "retrieveInventory", { value: readThrough, configurable: true });
    return adapter;
  };
}

async function started(): Promise<Run> {
  const { time, ticker } = fakeAdapterRuntime(START);
  const fake = await FakeAuthorizationServer.start({ now: () => time.now() });
  fakes.push(fake);
  fake.config.azure.apps[ENTRA_APP] = { clientSecret: ENTRA_SECRET };
  const problems: BackendProblem[] = [];
  const reads: Read[] = [];
  const awsFlow = createAwsCloudSignInFlow({
    endpoints: { oidc: fake.awsOidcEndpoint, portal: fake.awsPortalEndpoint },
    clock: time,
  });
  const constructors: AdapterConstructors = {
    simulated: simulatedAdapterConstructor,
    aws: readingThroughReader("aws", reads),
    azure: readingThroughReader("azure", reads),
  };
  const signed = await createSignedInBackend(CONFIG, EXTENSION_MODULES, time, {
    listen: { host: "127.0.0.1", port: 0 },
    timers: time,
    ticker,
    env: { [KEY_ENV]: randomBytes(32).toString("base64"), [ENTRA_ENV]: ENTRA_SECRET },
    onProblem: (problem) => problems.push(problem),
    adapterConstructors: constructors,
    cloudSignInFlows: {
      ...DEFAULT_CLOUD_SIGN_IN_FLOWS,
      aws: awsFlow,
      azure: createAzureCloudSignInFlow({
        authorityHost: fake.azureAuthorityHost,
        armEndpoint: fake.armEndpoint,
        now: () => time.now(),
      }),
    },
    entraAppAdapters: (app) => ({
      constructors: { azure: readingThroughReader("azure", reads) },
      cloudSignInFlows: {
        azure: createAzureCloudSignInFlow({
          authorityHost: fake.azureAuthorityHost,
          armEndpoint: fake.armEndpoint,
          entraApp: app,
          now: () => time.now(),
        }),
      },
    }),
    quickConnectArmEndpoint: fake.armEndpoint,
  });
  runs.push(signed);
  const { url } = await signed.start();
  return { signed, url, time, fake, problems, reads };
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

/** Moves the fake clock in one-second steps until the condition holds. */
async function advanceUntil(run: Run, condition: () => boolean, what: string): Promise<void> {
  await until(async () => {
    if (condition()) return true;
    run.time.advance(1_000);
    await flush();
    return condition();
  }, what);
}

function textOf(data: WebSocket.RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.isBuffer(data) ? data.toString("utf8") : Buffer.from(data).toString("utf8");
}

type Message = Record<string, unknown>;

interface Party {
  readonly user: SignedInUser;
  readonly messages: Message[];
}

/** Signs a User in and opens the User's State_Sync socket, whose messages it collects. */
async function signedIn(run: Run, role: "Member" | "Administrator"): Promise<Party> {
  const user = await run.signed.signIn(role);
  const before = run.signed.backend.hub.clientCount;
  const socket = new WebSocket(`${run.url.replace(/^http/, "ws")}${STATE_SYNC_PATH}`, {
    headers: user.headers,
  });
  sockets.push(socket);
  const messages: Message[] = [];
  socket.on("message", (data) => messages.push(JSON.parse(textOf(data)) as Message));
  await until(() => run.signed.backend.hub.clientCount === before + 1, "the hub has the socket");
  return { user, messages };
}

async function call(
  run: Run,
  user: SignedInUser,
  method: "GET" | "POST",
  path: string,
  options: { json?: unknown; form?: Record<string, string> } = {},
): Promise<{ status: number; location: string | null; text: string }> {
  const headers: Record<string, string> = { ...user.headers };
  let body: string | undefined;
  if (options.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.json);
  } else if (options.form !== undefined) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    headers.accept = "application/json";
    body = new URLSearchParams(options.form).toString();
  }
  const response = await fetch(`${run.url}${path}`, {
    method,
    headers,
    redirect: "manual",
    ...(body !== undefined ? { body } : {}),
  });
  return {
    status: response.status,
    location: response.headers.get("location"),
    text: await response.text(),
  };
}

type Target = { connectionId: string } | { draftId: string };

function isFor(message: Message, target: Target): boolean {
  return "draftId" in target
    ? message["draftId"] === target.draftId
    : message["connectionId"] === target.connectionId;
}

/**
 * Plays the Cloud_Sign_In from the messages at `from` on: posts the first offered choice from the
 * opener at each `choose` step (`fallbackPendingId` where the message names none), and gives the
 * result message.
 */
async function resultOf(
  run: Run,
  party: Party,
  from: number,
  target: Target,
  fallbackPendingId?: string,
): Promise<Message> {
  let index = from;
  for (;;) {
    let step: Message | undefined;
    await until(() => {
      for (; index < party.messages.length; index += 1) {
        const message = party.messages[index] ?? {};
        if (!isFor(message, target)) continue;
        if (
          message["type"] === "cloud-sign-in-result" ||
          (message["type"] === "cloud-sign-in-progress" && message["stage"] === "choose")
        ) {
          step = message;
          index += 1;
          return true;
        }
      }
      return false;
    }, "the socket received the next step of the Cloud_Sign_In");
    if (step === undefined) throw new Error("no step");
    if (step["type"] === "cloud-sign-in-result") return step;
    const [choice] = step["choices"] as { id: string }[];
    const pendingId = step["pendingId"] ?? fallbackPendingId;
    const chosen = await call(run, party.user, "POST", AUTH_PATHS.cloudSignInChoose, {
      form: { pendingId: String(pendingId), choice: String(choice?.id) },
    });
    expect(chosen.status, chosen.text).toBe(204);
  }
}

/** An AWS device-grant Cloud_Sign_In from its start page, approved at the fake. */
async function awsSignIn(run: Run, party: Party, startPath: string, target: Target) {
  const from = party.messages.length;
  const start = await call(run, party.user, "GET", startPath);
  expect(start.status, start.text).toBe(302);
  let approval: Message | undefined;
  await until(() => {
    approval = party.messages
      .slice(from)
      .find(
        (message) =>
          message["type"] === "cloud-sign-in-progress" &&
          message["stage"] === "approve" &&
          isFor(message, target),
      );
    return approval !== undefined;
  }, "the socket received the user code");
  run.fake.approveDevice(String(approval?.["userCode"]));
  const before = run.fake.requestsTo("aws-create-token").length;
  run.time.advance(DEVICE_INTERVAL_MS);
  await flush();
  await until(
    () => run.fake.requestsTo("aws-create-token").length > before,
    "the DevicePoller asked for the token",
  );
  return resultOf(run, party, from, target);
}

/** An Azure Cloud_Sign_In from its start page: the browser step at the fake and the callback. */
async function azureSignIn(run: Run, party: Party, startPath: string, target: Target) {
  const from = party.messages.length;
  const start = await call(run, party.user, "GET", startPath);
  expect(start.status, start.text).toBe(302);
  const authorize = new URL(start.location ?? "");
  const back = await run.fake.signIn(authorize.href);
  const answered = await call(
    run,
    party.user,
    "GET",
    `${AUTH_PATHS.cloudSignInCallback}${back.search}`,
  );
  expect(answered.status, answered.text).toBe(200);
  if ("draftId" in target) {
    // A draft sign-in offers the choice of subscription in the popup; the opener posts it with
    // the pending identifier, which the flow sent to Entra ID as the OAuth `state`.
    const chosen = await call(run, party.user, "POST", AUTH_PATHS.cloudSignInChoose, {
      form: { pendingId: authorize.searchParams.get("state") ?? "", choice: SUBSCRIPTION },
    });
    expect(chosen.status, chosen.text).toBe(204);
  }
  return resultOf(run, party, from, target, authorize.searchParams.get("state") ?? undefined);
}

/** Creates the Quick_Connect Cloud_Connection through a ConnectionDraft (criteria 2.6 to 2.8). */
async function createQuickConnect(
  run: Run,
  admin: Party,
  provider: "aws" | "azure",
): Promise<ConnectionId> {
  const name = provider === "aws" ? "AWS Quick_Connect" : "Azure Quick_Connect";
  const created = await call(run, admin.user, "POST", ADMIN_ROUTES.connectionDrafts, {
    json: {
      adapterType: provider,
      name,
      connectionKind: "quick-connect",
      ...(provider === "aws"
        ? { region: "eu-west-1", issuerUrl: "https://example.awsapps.com/start" }
        : {}),
    },
  });
  expect(created.status, created.text).toBe(201);
  const draft = JSON.parse(created.text) as { draftId: string; connectionId: ConnectionId };
  const startPath = AUTH_PATHS.cloudSignInDraftStart.replace(
    ":draftId",
    encodeURIComponent(draft.draftId),
  );
  const target = { draftId: draft.draftId };
  const result =
    provider === "aws"
      ? await awsSignIn(run, admin, startPath, target)
      : await azureSignIn(run, admin, startPath, target);
  expect(result["outcome"], JSON.stringify(result)).toBe("connected");
  const saved = await call(run, admin.user, "POST", ADMIN_ROUTES.connections, {
    json: { adapterType: provider, name, connectionKind: "quick-connect", draftId: draft.draftId },
  });
  expect(saved.status, saved.text).toBe(201);
  return draft.connectionId;
}

/** The Cloud_Sign_In of a User for the saved Cloud_Connection. */
function connectFor(run: Run, party: Party, provider: "aws" | "azure", id: ConnectionId) {
  const startPath = AUTH_PATHS.cloudSignInStart.replace(":connectionId", encodeURIComponent(id));
  return provider === "aws"
    ? awsSignIn(run, party, startPath, { connectionId: id })
    : azureSignIn(run, party, startPath, { connectionId: id });
}

function statusOf(run: Run, id: ConnectionId): CloudConnectionStatus | undefined {
  return run.signed.backend.sync.state(id)?.connectionStatus;
}

function hallsOf(run: Run, id: ConnectionId): number {
  return run.signed.backend.sync.state(id)?.layout.dataHalls.length ?? 0;
}

/** The reading Audit_Entries of the Cloud_Connection, in order. */
function readerEntries(run: Run, id: ConnectionId): Record<string, unknown>[] {
  return (run.signed.auditOutput.entries as Record<string, unknown>[]).filter(
    (entry) =>
      (entry["eventType"] === "cloud-connection-reader-started" ||
        entry["eventType"] === "cloud-connection-reader-stopped") &&
      (entry["target"] as { id?: unknown } | undefined)?.id === id,
  );
}

/** What the reads of the Cloud_Connection record as the credential of the User's Cloud_Identity. */
function credentialOf(run: Run, user: SignedInUser, id: ConnectionId): string | undefined {
  const credentials = run.signed.backend.vault.credentialsFor(
    sessionKeyOf(user.cookieValue),
    userIdOf(user.identity),
    id,
  );
  if (credentials instanceof AwsCloudCredentials) {
    return credentials.reveal().roleCredentials.accessKeyId;
  }
  if (credentials instanceof AzureCloudCredentials) return credentials.reveal().accessToken.token;
  return undefined;
}

function readsOf(run: Run, id: ConnectionId): Read[] {
  return run.reads.filter((read) => read.connectionId === id);
}

// ---------------------------------------------------------------------------------------------
// The scenario
// ---------------------------------------------------------------------------------------------

async function scenario(run: Run, provider: "aws" | "azure", metrics?: "issued" | "refused") {
  if (provider === "aws") run.fake.config.aws.rolesByAccount = { [ACCOUNT]: [SAVED_ROLE] };
  else {
    run.fake.config.azure.subscriptions = [
      { subscriptionId: SUBSCRIPTION, displayName: "Production" },
    ];
    run.fake.config.azure.issueMetricsToken = metrics === "issued";
  }

  // The Administrator creates the Cloud_Connection; reading starts at once (criteria 2.6 to 2.8).
  const admin = await signedIn(run, "Administrator");
  const id = await createQuickConnect(run, admin, provider);
  const adminCredential = credentialOf(run, admin.user, id);
  expect(adminCredential).toBeDefined();
  await advanceUntil(
    run,
    () => hallsOf(run, id) > 0 && statusOf(run, id)?.lastSuccessfulRefresh != null,
    "the Data_Halls of the new Cloud_Connection appeared",
  );
  expect(statusOf(run, id)).not.toHaveProperty("noReader");
  expect(statusOf(run, id)?.unavailable).toBe(false);
  expect(readsOf(run, id).length).toBeGreaterThan(0);
  for (const read of readsOf(run, id)) {
    expect(read.credential).toBe(adminCredential);
    if (provider === "azure") expect(read.metrics).toBe(metrics);
  }
  const [adminStarted] = readerEntries(run, id);
  expect(adminStarted).toMatchObject({
    eventType: "cloud-connection-reader-started",
    outcome: "Succeeded",
  });
  const adminIdentity = adminStarted?.["cloudIdentity"];

  // The Administrator's Session ends: No_Reader, not Unavailable, and no read (criterion 2.12).
  const signOut = await call(run, admin.user, "POST", AUTH_PATHS.signOut, { json: {} });
  expect(signOut.status, signOut.text).toBe(200);
  await advanceUntil(
    run,
    () => statusOf(run, id)?.noReader === true,
    "the status reported No_Reader",
  );
  expect(statusOf(run, id)?.unavailable).toBe(false);
  expect(readerEntries(run, id)).toHaveLength(2);
  expect(readerEntries(run, id)[1]).toMatchObject({
    eventType: "cloud-connection-reader-stopped",
    cloudIdentity: adminIdentity,
    reason: "The Session ended.",
    outcome: "Succeeded",
  });
  const readsBefore = readsOf(run, id).length;
  const halls = hallsOf(run, id);
  for (let step = 0; step < (2 * REFRESH_INTERVAL_MS) / 1_000; step += 1) {
    run.time.advance(1_000);
    await flush();
  }
  expect(readsOf(run, id)).toHaveLength(readsBefore);
  expect(hallsOf(run, id)).toBe(halls);
  expect(statusOf(run, id)).toMatchObject({ noReader: true, unavailable: false });

  // A second User whose Cloud_Identity qualifies connects; reading resumes under it (2.10, 2.11).
  if (provider === "azure") {
    run.fake.config.azure.user = {
      oid: "22222222-2222-4222-8222-222222222222",
      name: "Second Azure User",
      preferredUsername: "second.user@example.test",
    };
  }
  const member = await signedIn(run, "Member");
  const connected = await connectFor(run, member, provider, id);
  expect(connected["outcome"], JSON.stringify(connected)).toBe("connected");
  const memberCredential = credentialOf(run, member.user, id);
  expect(memberCredential).toBeDefined();
  expect(memberCredential).not.toBe(adminCredential);
  await advanceUntil(
    run,
    () => readsOf(run, id).length > readsBefore && statusOf(run, id)?.noReader === undefined,
    "reading resumed",
  );
  expect(statusOf(run, id)?.unavailable).toBe(false);
  for (const read of readsOf(run, id).slice(readsBefore)) {
    expect(read.credential).toBe(memberCredential);
    if (provider === "azure") expect(read.metrics).toBe(metrics);
  }
  const entries = readerEntries(run, id);
  expect(entries.map((entry) => entry["eventType"])).toEqual([
    "cloud-connection-reader-started",
    "cloud-connection-reader-stopped",
    "cloud-connection-reader-started",
  ]);
  expect(entries[2]?.["cloudIdentity"]).toEqual(expect.any(String));
  if (provider === "azure") expect(entries[2]?.["cloudIdentity"]).not.toBe(adminIdentity);
  expect(run.problems).toEqual([]);
}

describe("a Quick_Connect Cloud_Connection reads through whoever qualifies (task 19.3)", () => {
  it("AWS: created through a draft, No_Reader after the Session ends, resumes with a second User", async () => {
    const run = await started();
    await scenario(run, "aws");
  }, 60_000);

  it.each(["issued", "refused"] as const)(
    "Azure, with the metrics token %s: created through a draft, No_Reader after the Session ends, resumes with a second User",
    async (metrics) => {
      const run = await started();
      await scenario(run, "azure", metrics);
      // The qualifying checks of both Cloud_Identities read the permissions at the fake's ARM.
      expect(
        run.fake.requestsTo("arm-permissions").filter(({ status }) => status === 200).length,
      ).toBeGreaterThanOrEqual(2);
      if (metrics === "refused") {
        expect(
          run.fake
            .requestsTo("azure-token")
            .some(
              (request) =>
                request.status === 400 && String(request.body?.["scope"]).includes("metrics"),
            ),
        ).toBe(true);
      }
    },
    60_000,
  );
});
