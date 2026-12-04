// Restart integration test (keyless-connections tasks.md, task 19.5; design.md, design choices
// 3, 8, and 10; Req 2.12, 2.17, 3.5).
//
// The whole backend runs in-process through `createSignedInBackend`, on a fake clock with fake
// timers, beside the in-process fake authorization server, as in the Quick_Connect and Always_On
// integration tests, over one SQLite file in a temporary directory. The `aws` and `azure` adapter
// types run the Simulated_Adapter underneath, so nothing contacts a cloud. Each read of the
// Inventory of an AWS or Azure Cloud_Connection records the credential it read under: for a
// Quick_Connect Cloud_Connection the Reading_Cloud_Identity's credential from the reader source
// (`context.readerSources`), for a Stored_Key Cloud_Connection the stored access key id from the
// Cloud_Connection's own credentials (`context.credentials`), as the Production_Adapters take them.
//
// The first run saves an AWS and an Azure Quick_Connect Cloud_Connection through ConnectionDrafts
// and a Stored_Key AWS Cloud_Connection through the plain create request, and reads the
// deployment's ExternalId from the connection setup. After it stops, the test removes the
// Connection_Kind from the Stored_Key row in the SQLite file, so the row is one written before the
// fix (design choice 3). The second run over the same file:
// - shows the same ExternalId (criterion 2.17);
// - reads the old row as Stored_Key and reads it with its stored credentials, as before
//   (criterion 3.5);
// - starts both Quick_Connect Cloud_Connections in the No_Reader state, without an Unavailable
//   mark and without a read, because no Session outlives the restart (criterion 2.12).
//
// HTTP and the socket run on real time, and the test waits on real events only.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ADMIN_ROUTES,
  AUTH_PATHS,
  type CloudConnectionStatus,
  type ConnectionId,
  type ConnectionSetupView,
  type ConnectionView,
  STATE_SYNC_PATH,
} from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createAwsCloudSignInFlow } from "../src/adapters/aws/sign-in-flow.js";
import { createAzureCloudSignInFlow } from "../src/adapters/azure/sign-in-flow.js";
import {
  type AdapterConstructor,
  type AdapterConstructors,
  DEFAULT_CLOUD_SIGN_IN_FLOWS,
  simulatedAdapterConstructor,
} from "../src/adapters/factory.js";
import { EXTERNAL_ID_NAME } from "../src/administration/external-id.js";
import type { BackendProblem } from "../src/backend.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
import { SqliteStorage } from "../src/storage/sqlite-storage.js";
import { ARM_AUDIENCE, FakeAuthorizationServer } from "./support/fake-authorization-server.js";
import { type FakeTime, fakeAdapterRuntime } from "./support/fake-runtime.js";
import {
  createSignedInBackend,
  type SignedInBackend,
  type SignedInUser,
} from "./support/signed-in-backend.js";

/** The fake clock's time at the first start: 2026-12-09T09:00:00Z. */
const START = Date.UTC(2026, 11, 9, 9, 0, 0);
/** The fake clock's time at the restart, one hour later. */
const RESTART = START + 3_600_000;
const ACCOUNT = "123456789012";
const SAVED_ROLE = "RackwalkReader";
const ENTRA_APP = "6f1c2d3e-0000-4000-8000-00000000e1a0";
const ENTRA_SECRET = "entra-app-secret-restart-19-5";
const KEY_ENV = "RACKWALK_CREDENTIAL_KEY";
const ENTRA_ENV = "RACKWALK_ENTRA_CREDENTIAL";
/** One credential key for both runs, so the second run decrypts what the first stored. */
const CREDENTIAL_KEY = randomBytes(32).toString("base64");
const SUBSCRIPTION = "5b1e2c3d-4e5f-4a60-9b71-c2d3e4f5a6b7";
const ARM_SCOPE = `${ARM_AUDIENCE}/.default`;
const DEVICE_INTERVAL_MS = 5_000;
const REFRESH_INTERVAL_MS = 30_000;
const STORED_ACCESS_KEY_ID = "AKIAOLDROWRESTART195";
const STORED_SECRET_KEY = "stored-secret-access-key-restart-19-5";
const RACKWALK_ROLE = "arn:aws:iam::123456789012:role/rackwalk-backend";
const TEMPLATE_URL =
  "https://rackwalk-templates.s3.eu-west-1.amazonaws.com/aws/rackwalk-reader.template.json";

const CONFIG = {
  storage: { sqlitePath: ":memory:", credentialKey: { secretRef: { env: KEY_ENV } } },
  connectionKinds: {
    aws: { rackwalkRoleArn: RACKWALK_ROLE, readerTemplateUrl: TEMPLATE_URL },
    azure: { entraApp: { clientId: ENTRA_APP, clientSecret: { secretRef: { env: ENTRA_ENV } } } },
  },
  cloudConnections: [
    {
      id: "sim-lab",
      name: "Simulated lab",
      adapterType: "simulated",
      simulated: {
        seed: 1905,
        regionCount: 1,
        availabilityZonesPerRegion: 1,
        hostsPerAvailabilityZone: 1,
        vmsPerAvailabilityZone: 1,
      },
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------------------

/** One read of the Inventory of an AWS or Azure Cloud_Connection. */
interface Read {
  readonly connectionId: ConnectionId;
  readonly kind: "quick-connect" | "stored-key";
  /** The reader's access key id or ARM token, or the stored access key id; none without one. */
  readonly credential: string | undefined;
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
const directories: string[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const run of runs.splice(0)) await run.backend.stop();
  for (const fake of fakes.splice(0)) await fake.close();
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

/** A SQLite file path in a new temporary directory that `afterEach` removes. */
function sqliteFile(): string {
  const directory = mkdtempSync(join(tmpdir(), "rackwalk-keyless-restart-"));
  directories.push(directory);
  return join(directory, "rackwalk.sqlite");
}

/**
 * The Simulated_Adapter under a Production_Adapter type, whose Inventory reads record the
 * credential they read under (file header).
 */
function recordingReads(provider: "aws" | "azure", reads: Read[]): AdapterConstructor {
  return (connection, context) => {
    const adapter = simulatedAdapterConstructor(
      {
        ...connection,
        simSettings: {
          seed: 195,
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
    const quickConnect = connection.connectionKind === "quick-connect";
    const sources = context.readerSources;
    if (quickConnect && sources === undefined) return adapter;
    const retrieve = adapter.retrieveInventory.bind(adapter);
    const readThrough = async () => {
      let credential: string | undefined;
      if (!quickConnect) {
        credential = context.credentials?.current()?.["accessKeyId"]?.reveal();
      } else if (provider === "aws") {
        credential = sources?.aws(connection.id).current()?.["accessKeyId"]?.reveal();
      } else {
        credential = (await sources?.azure(connection.id).getToken(ARM_SCOPE))?.token;
      }
      reads.push({
        connectionId: connection.id,
        kind: quickConnect ? "quick-connect" : "stored-key",
        credential,
      });
      return retrieve();
    };
    // The adapter keeps its own methods, whose private state a proxy would not reach.
    Object.defineProperty(adapter, "retrieveInventory", { value: readThrough, configurable: true });
    return adapter;
  };
}

/** Starts the backend over the SQLite file at the fake time `at`. */
async function started(sqlitePath: string, at: number): Promise<Run> {
  const { time, ticker } = fakeAdapterRuntime(at);
  const fake = await FakeAuthorizationServer.start({ now: () => time.now() });
  fakes.push(fake);
  fake.config.azure.apps[ENTRA_APP] = { clientSecret: ENTRA_SECRET };
  const problems: BackendProblem[] = [];
  const reads: Read[] = [];
  const constructors: AdapterConstructors = {
    simulated: simulatedAdapterConstructor,
    aws: recordingReads("aws", reads),
    azure: recordingReads("azure", reads),
  };
  const signed = await createSignedInBackend(CONFIG, EXTENSION_MODULES, time, {
    listen: { host: "127.0.0.1", port: 0 },
    sqlitePath,
    timers: time,
    ticker,
    env: { [KEY_ENV]: CREDENTIAL_KEY, [ENTRA_ENV]: ENTRA_SECRET },
    onProblem: (problem) => problems.push(problem),
    adapterConstructors: constructors,
    cloudSignInFlows: {
      ...DEFAULT_CLOUD_SIGN_IN_FLOWS,
      aws: createAwsCloudSignInFlow({
        endpoints: { oidc: fake.awsOidcEndpoint, portal: fake.awsPortalEndpoint },
        clock: time,
      }),
      azure: createAzureCloudSignInFlow({
        authorityHost: fake.azureAuthorityHost,
        armEndpoint: fake.armEndpoint,
        now: () => time.now(),
      }),
    },
    entraAppAdapters: (app) => ({
      constructors: { azure: recordingReads("azure", reads) },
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

/** Signs an Administrator in and opens the State_Sync socket, whose messages it collects. */
async function signedInAdmin(run: Run): Promise<Party> {
  const user = await run.signed.signIn("Administrator");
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

/**
 * Plays a draft Cloud_Sign_In from the messages at `from` on: posts the first offered choice from
 * the opener at each `choose` step (`fallbackPendingId` where the message names none), and gives
 * the result message.
 */
async function resultOf(
  run: Run,
  party: Party,
  from: number,
  draftId: string,
  fallbackPendingId?: string,
): Promise<Message> {
  let index = from;
  for (;;) {
    let step: Message | undefined;
    await until(() => {
      for (; index < party.messages.length; index += 1) {
        const message = party.messages[index] ?? {};
        if (message["draftId"] !== draftId) continue;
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

/** The AWS device-grant Cloud_Sign_In of a draft, approved at the fake. */
async function awsSignIn(run: Run, party: Party, startPath: string, draftId: string) {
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
          message["draftId"] === draftId,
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
  return resultOf(run, party, from, draftId);
}

/** The Azure Cloud_Sign_In of a draft: the browser step at the fake, the callback, the choice. */
async function azureSignIn(run: Run, party: Party, startPath: string, draftId: string) {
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
  const pendingId = authorize.searchParams.get("state") ?? "";
  const chosen = await call(run, party.user, "POST", AUTH_PATHS.cloudSignInChoose, {
    form: { pendingId, choice: SUBSCRIPTION },
  });
  expect(chosen.status, chosen.text).toBe(204);
  return resultOf(run, party, from, draftId, pendingId);
}

/** Creates a Quick_Connect Cloud_Connection through a ConnectionDraft. */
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
  const result =
    provider === "aws"
      ? await awsSignIn(run, admin, startPath, draft.draftId)
      : await azureSignIn(run, admin, startPath, draft.draftId);
  expect(result["outcome"], JSON.stringify(result)).toBe("connected");
  const saved = await call(run, admin.user, "POST", ADMIN_ROUTES.connections, {
    json: { adapterType: provider, name, connectionKind: "quick-connect", draftId: draft.draftId },
  });
  expect(saved.status, saved.text).toBe(201);
  return draft.connectionId;
}

/** Creates a Stored_Key AWS Cloud_Connection through the create request of before the fix. */
async function createStoredKey(run: Run, admin: Party): Promise<ConnectionId> {
  const saved = await call(run, admin.user, "POST", ADMIN_ROUTES.connections, {
    json: {
      adapterType: "aws",
      name: "AWS with a stored key",
      credentials: { accessKeyId: STORED_ACCESS_KEY_ID, secretAccessKey: STORED_SECRET_KEY },
      // The Cloud_Sign_In of the Users' Operations, which this test does not run.
      cloudSignIn: {
        options: {
          region: "eu-west-1",
          issuerUrl: "https://example.awsapps.com/start",
          accountId: "444455556666",
        },
      },
    },
  });
  expect(saved.status, saved.text).toBe(201);
  expect(saved.text).not.toContain(STORED_SECRET_KEY);
  const view = (JSON.parse(saved.text) as { connection: ConnectionView }).connection;
  expect(view.connectionKind).toBe("stored-key");
  return view.id;
}

async function externalIdOf(run: Run, admin: Party): Promise<string> {
  const setup = await call(run, admin.user, "GET", ADMIN_ROUTES.connectionSetup);
  expect(setup.status, setup.text).toBe(200);
  return (JSON.parse(setup.text) as ConnectionSetupView).aws.alwaysOn?.externalId ?? "";
}

function statusOf(run: Run, id: ConnectionId): CloudConnectionStatus | undefined {
  return run.signed.backend.sync.state(id)?.connectionStatus;
}

function hallsOf(run: Run, id: ConnectionId): number {
  return run.signed.backend.sync.state(id)?.layout.dataHalls.length ?? 0;
}

function readsOf(run: Run, id: ConnectionId): Read[] {
  return run.reads.filter((read) => read.connectionId === id);
}

/** Removes the Connection_Kind from a saved row, as a row written before the fix (design choice 3). */
function writeAsOldRow(sqlitePath: string, id: ConnectionId): void {
  const storage = SqliteStorage.open(sqlitePath);
  try {
    const row = storage
      .loadSavedConnections((json) => json as Record<string, unknown>)
      .connections.find((stored) => stored.id === id);
    expect(row?.connection).toMatchObject({ connectionKind: "stored-key" });
    const { connectionKind: _written, ...oldDocument } = row?.connection ?? {};
    storage.saveConnection(id, oldDocument, row?.updatedAt ?? START);
    const reread = storage
      .loadSavedConnections((json) => json as Record<string, unknown>)
      .connections.find((stored) => stored.id === id);
    expect(reread?.connection).not.toHaveProperty("connectionKind");
  } finally {
    storage.close();
  }
}

function storedExternalId(sqlitePath: string): string | undefined {
  const storage = SqliteStorage.open(sqlitePath);
  try {
    return storage.loadDeploymentValue(EXTERNAL_ID_NAME);
  } finally {
    storage.close();
  }
}

// ---------------------------------------------------------------------------------------------
// The case
// ---------------------------------------------------------------------------------------------

describe("a restart over the same SQLite file (task 19.5)", () => {
  it("keeps the ExternalId, reads old rows as Stored_Key, and starts Quick_Connect Cloud_Connections in No_Reader", async () => {
    const sqlitePath = sqliteFile();

    // The first run: the ExternalId, two Quick_Connect Cloud_Connections, and a Stored_Key one.
    const first = await started(sqlitePath, START);
    first.fake.config.aws.rolesByAccount = { [ACCOUNT]: [SAVED_ROLE] };
    first.fake.config.azure.subscriptions = [
      { subscriptionId: SUBSCRIPTION, displayName: "Production" },
    ];
    const admin = await signedInAdmin(first);
    const externalId = await externalIdOf(first, admin);
    expect(externalId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const awsQuick = await createQuickConnect(first, admin, "aws");
    const azureQuick = await createQuickConnect(first, admin, "azure");
    const storedKey = await createStoredKey(first, admin);
    const quick = [awsQuick, azureQuick];
    await advanceUntil(
      first,
      () =>
        [...quick, storedKey].every(
          (id) => hallsOf(first, id) > 0 && statusOf(first, id)?.lastSuccessfulRefresh != null,
        ),
      "the Data_Halls of the saved Cloud_Connections appeared",
    );
    for (const id of quick) {
      expect(statusOf(first, id)).not.toHaveProperty("noReader");
      expect(readsOf(first, id).every((read) => read.credential !== undefined)).toBe(true);
    }
    expect(readsOf(first, storedKey).length).toBeGreaterThan(0);
    for (const read of readsOf(first, storedKey)) {
      expect(read).toEqual({
        connectionId: storedKey,
        kind: "stored-key",
        credential: STORED_ACCESS_KEY_ID,
      });
    }
    expect(first.problems).toEqual([]);
    await first.signed.backend.administration.idle();
    for (const socket of sockets.splice(0)) socket.terminate();
    await first.signed.backend.stop();
    runs.splice(runs.indexOf(first.signed), 1);
    expect(storedExternalId(sqlitePath)).toBe(externalId);

    // The Stored_Key row becomes one written before the fix.
    writeAsOldRow(sqlitePath, storedKey);

    // The second run over the same file.
    const second = await started(sqlitePath, RESTART);
    const secondAdmin = await signedInAdmin(second);

    // The ExternalId stays (criterion 2.17).
    expect(await externalIdOf(second, secondAdmin)).toBe(externalId);
    expect(storedExternalId(sqlitePath)).toBe(externalId);

    // The old row reads as Stored_Key and reads with its stored credentials (criterion 3.5).
    const listed = await call(second, secondAdmin.user, "GET", ADMIN_ROUTES.connections);
    expect(listed.status, listed.text).toBe(200);
    expect(listed.text).not.toContain(STORED_SECRET_KEY);
    const views = new Map(
      (JSON.parse(listed.text) as ConnectionView[]).map((view) => [view.id, view]),
    );
    expect(views.get(storedKey)).toMatchObject({
      connectionKind: "stored-key",
      credentialNames: expect.arrayContaining(["accessKeyId", "secretAccessKey"]),
    });
    expect(views.get(storedKey)).not.toHaveProperty("storedKeysRefused");
    expect(views.get(awsQuick)).toMatchObject({ connectionKind: "quick-connect" });
    expect(views.get(azureQuick)).toMatchObject({ connectionKind: "quick-connect" });
    expect(second.signed.backend.inventory.connections.get(storedKey)?.connection).toMatchObject({
      connectionKind: "stored-key",
    });
    await advanceUntil(
      second,
      () => statusOf(second, storedKey)?.lastSuccessfulRefresh === RESTART,
      "the Stored_Key Cloud_Connection refreshed at startup",
    );
    expect(statusOf(second, storedKey)?.unavailable).toBe(false);
    expect(statusOf(second, storedKey)).not.toHaveProperty("noReader");
    expect(hallsOf(second, storedKey)).toBeGreaterThan(0);
    for (const read of readsOf(second, storedKey)) {
      expect(read).toEqual({
        connectionId: storedKey,
        kind: "stored-key",
        credential: STORED_ACCESS_KEY_ID,
      });
    }

    // Both Quick_Connect Cloud_Connections start in No_Reader: no Unavailable mark, no read
    // (criterion 2.12).
    await advanceUntil(
      second,
      () => quick.every((id) => statusOf(second, id)?.noReader === true),
      "both Quick_Connect Cloud_Connections reported No_Reader",
    );
    for (let step = 0; step < (2 * REFRESH_INTERVAL_MS) / 1_000; step += 1) {
      second.time.advance(1_000);
      await flush();
    }
    for (const id of quick) {
      expect(statusOf(second, id)).toMatchObject({ noReader: true, unavailable: false });
      expect(readsOf(second, id)).toEqual([]);
    }
    // The Stored_Key Cloud_Connection went on reading meanwhile.
    expect(readsOf(second, storedKey).length).toBeGreaterThan(1);
    expect(
      (second.signed.auditOutput.entries as Record<string, unknown>[]).filter(
        (entry) => entry["eventType"] === "cloud-connection-reader-started",
      ),
    ).toEqual([]);
    expect(second.problems).toEqual([]);
  }, 90_000);
});
