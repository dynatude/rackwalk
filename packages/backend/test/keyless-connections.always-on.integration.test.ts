// Always_On integration test (keyless-connections tasks.md, task 19.4; design.md, design choices
// 10, 12, and 13; Req 2.14, 2.15, 2.18, 2.19).
//
// The whole backend runs in-process through `createSignedInBackend`, on a fake clock with fake
// timers, beside the in-process fake authorization server, as in the Quick_Connect integration
// test. Nothing reaches a cloud:
//
// - AWS: the `aws` adapter type is the real AWS Production_Adapter, whose STS client is replaced
//   by a recording sender that keeps the input of every command and refuses it with
//   `AccessDenied`, so no read gets past `AssumeRole`. The test checks that every `AssumeRole` of
//   the saved Always_On Cloud_Connection names its `roleArn` with the deployment's ExternalId and
//   the role session name `rackwalk-<id>` (criterion 2.15), and that the ExternalId is the one of
//   the connection setup, whose trust policy and quick-create link name it (criterion 2.14).
// - Azure: the Rackwalk_Entra_App's `azure` constructor runs the Simulated_Adapter underneath.
//   Each read of the Inventory first takes the read mode that the Azure Production_Adapter takes
//   (`azureReadAuth`), with the tenant and subscription that the AzureClient reads from it
//   (`entraAppValue`: the saved read credentials, as the Rackwalk_Client's form sends them), and
//   gets an ARM token with the Rackwalk_Entra_App's client credentials for
//   the mode's tenant (`EntraAppCredentials`), whose token requests reach the fake through the
//   test HTTP client. The test checks that a save without a verified ConnectionDraft is refused
//   with `ownership-not-verified` (criterion 2.19), and that after the ownership check of a
//   Cloud_Sign_In in the tenant the save succeeds and the reads use client credentials for that
//   tenant (criterion 2.18).
//
// HTTP and the socket run on real time, and the test waits on real events only.
import { randomBytes } from "node:crypto";
import {
  ADMIN_ROUTES,
  AUTH_PATHS,
  type ConnectionId,
  type ConnectionSetupView,
  STATE_SYNC_PATH,
} from "@rackwalk/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { awsAdapterConstructor } from "../src/adapters/aws/registration.js";
import { entraAppValue } from "../src/adapters/azure/client.js";
import { EntraAppCredentials } from "../src/adapters/azure/entra-app.js";
import { azureAdapterConstructor, azureReadAuth } from "../src/adapters/azure/registration.js";
import { createAzureCloudSignInFlow } from "../src/adapters/azure/sign-in-flow.js";
import {
  type AdapterConstructor,
  type AdapterConstructors,
  DEFAULT_CLOUD_SIGN_IN_FLOWS,
  simulatedAdapterConstructor,
} from "../src/adapters/factory.js";
import type { BackendProblem } from "../src/backend.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
import {
  ENTRA_TEST_AUTHORITY_HOST,
  entraTestCredentialOptions,
} from "./support/entra-http-client.js";
import { ARM_SCOPE, FakeAuthorizationServer } from "./support/fake-authorization-server.js";
import { type FakeTime, fakeAdapterRuntime } from "./support/fake-runtime.js";
import {
  createSignedInBackend,
  type SignedInBackend,
  type SignedInUser,
} from "./support/signed-in-backend.js";

/** The input of every STS command, which the recording sender refuses. */
const stsInputs = vi.hoisted(() => [] as Record<string, unknown>[]);

vi.mock("@aws-sdk/client-sts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-sts")>();
  class RecordingStsClient {
    send(command: { readonly input: Record<string, unknown> }): Promise<never> {
      stsInputs.push({ ...command.input });
      return Promise.reject(
        Object.assign(new Error("The recording STS sender refuses every call."), {
          name: "AccessDenied",
          $metadata: { httpStatusCode: 403 },
        }),
      );
    }
    destroy(): void {}
  }
  return { ...actual, STSClient: RecordingStsClient };
});

/** The fake clock's time at startup: 2026-12-09T09:00:00Z. */
const START = Date.UTC(2026, 11, 9, 9, 0, 0);
const ROLE_ARN = "arn:aws:iam::444455556666:role/RackwalkReader";
const RACKWALK_ROLE = "arn:aws:iam::123456789012:role/rackwalk-backend";
const TEMPLATE_URL =
  "https://rackwalk-templates.s3.eu-west-1.amazonaws.com/aws/rackwalk-reader.template.json";
const ENTRA_APP = "6f1c2d3e-0000-4000-8000-00000000e1a0";
const ENTRA_SECRET = "entra-app-secret-always-on-19-4";
const TENANT = "7a2b3c4d-0000-4000-8000-0000000000c1";
const SUBSCRIPTION = "5b1e2c3d-4e5f-4a60-9b71-c2d3e4f5a6b7";
const KEY_ENV = "RACKWALK_CREDENTIAL_KEY";
const ENTRA_ENV = "RACKWALK_ENTRA_CREDENTIAL";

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
        seed: 1904,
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

/** One Azure Always_On read: the read mode's tenant and subscription and the app's ARM token. */
interface AzureRead {
  readonly connectionId: ConnectionId;
  readonly mode: string;
  readonly tenantId: string | undefined;
  readonly subscriptionId: string | undefined;
  readonly token: string | undefined;
}

interface Run {
  readonly signed: SignedInBackend;
  readonly url: string;
  readonly time: FakeTime;
  readonly fake: FakeAuthorizationServer;
  readonly problems: BackendProblem[];
  readonly azureReads: AzureRead[];
}

const runs: SignedInBackend[] = [];
const fakes: FakeAuthorizationServer[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const run of runs.splice(0)) await run.backend.stop();
  for (const fake of fakes.splice(0)) await fake.close();
});

/**
 * The Simulated_Adapter under the Rackwalk_Entra_App's `azure` type, whose Inventory reads first
 * get an ARM token through the app in the tenant of the Azure read mode (file header).
 */
function readingThroughEntraApp(app: EntraAppCredentials, reads: AzureRead[]): AdapterConstructor {
  return (connection, context) => {
    const adapter = simulatedAdapterConstructor(
      {
        ...connection,
        simSettings: {
          seed: 194,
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
    if (connection.connectionKind !== "always-on") return adapter;
    const retrieve = adapter.retrieveInventory.bind(adapter);
    const readThrough = async () => {
      const auth = azureReadAuth(connection, context, { entraApp: app });
      const tenantId = auth.kind === "entra-app" ? entraAppValue(auth, "tenantId") : undefined;
      const subscriptionId =
        auth.kind === "entra-app" ? entraAppValue(auth, "subscriptionId") : undefined;
      const token =
        auth.kind === "entra-app" && auth.app !== undefined && tenantId !== undefined
          ? await auth.app.forTenant(tenantId, ENTRA_TEST_AUTHORITY_HOST).getToken(ARM_SCOPE)
          : null;
      reads.push({
        connectionId: connection.id,
        mode: auth.kind,
        tenantId,
        subscriptionId,
        token: token?.token,
      });
      return retrieve();
    };
    // The adapter keeps its own methods, whose private state a proxy would not reach.
    Object.defineProperty(adapter, "retrieveInventory", { value: readThrough, configurable: true });
    return adapter;
  };
}

async function started(): Promise<Run> {
  const { time, ticker } = fakeAdapterRuntime(START);
  // The fake names the `https:` test authority host, which MSAL needs for the client credentials;
  // the delegated sign-in of the ownership check talks to the host that the fake serves.
  const fake = await FakeAuthorizationServer.start({
    now: () => time.now(),
    azureAuthorityHost: ENTRA_TEST_AUTHORITY_HOST,
    azure: { tenantId: TENANT },
  });
  fakes.push(fake);
  fake.config.azure.apps[ENTRA_APP] = { clientSecret: ENTRA_SECRET };
  fake.config.azure.subscriptions = [{ subscriptionId: SUBSCRIPTION, displayName: "Production" }];
  const problems: BackendProblem[] = [];
  const azureReads: AzureRead[] = [];
  // The `azure` entries are replaced by those of `entraAppAdapters`, which replaces only types
  // that these hold; no Azure read or sign-in runs without the Rackwalk_Entra_App here.
  const constructors: AdapterConstructors = {
    simulated: simulatedAdapterConstructor,
    aws: awsAdapterConstructor,
    azure: azureAdapterConstructor,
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
      azure: createAzureCloudSignInFlow({
        authorityHost: fake.azureServedHost,
        armEndpoint: fake.armEndpoint,
        now: () => time.now(),
      }),
    },
    entraAppAdapters: (app) => ({
      constructors: {
        azure: readingThroughEntraApp(
          new EntraAppCredentials(app, entraTestCredentialOptions(fake)),
          azureReads,
        ),
      },
      cloudSignInFlows: {
        azure: createAzureCloudSignInFlow({
          authorityHost: fake.azureServedHost,
          armEndpoint: fake.armEndpoint,
          entraApp: app,
          now: () => time.now(),
        }),
      },
    }),
  });
  runs.push(signed);
  const { url } = await signed.start();
  return { signed, url, time, fake, problems, azureReads };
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
  json?: unknown,
): Promise<{ status: number; location: string | null; text: string }> {
  const headers: Record<string, string> = { ...user.headers };
  if (json !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`${run.url}${path}`, {
    method,
    headers,
    redirect: "manual",
    ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
  });
  return {
    status: response.status,
    location: response.headers.get("location"),
    text: await response.text(),
  };
}

function entriesOf(run: Run, eventType: string): Record<string, unknown>[] {
  return (run.signed.auditOutput.entries as Record<string, unknown>[]).filter(
    (entry) => entry["eventType"] === eventType,
  );
}

// ---------------------------------------------------------------------------------------------
// The cases
// ---------------------------------------------------------------------------------------------

describe("an Always_On Cloud_Connection reads without a stored key (task 19.4)", () => {
  it("AWS: saves a roleArn, and every AssumeRole sends the deployment's ExternalId and rackwalk-<id>", async () => {
    const run = await started();
    const admin = await signedInAdmin(run);

    // The connection setup names the ExternalId in the trust policy and the quick-create link.
    const setup = await call(run, admin.user, "GET", ADMIN_ROUTES.connectionSetup);
    expect(setup.status, setup.text).toBe(200);
    const alwaysOn = (JSON.parse(setup.text) as ConnectionSetupView).aws.alwaysOn;
    expect(alwaysOn?.rackwalkRoleArn).toBe(RACKWALK_ROLE);
    const externalId = alwaysOn?.externalId ?? "";
    expect(externalId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(alwaysOn?.quickCreateLink).toContain(
      `param_ExternalId=${encodeURIComponent(externalId)}`,
    );
    expect(alwaysOn?.trustPolicy).toContain(externalId);

    stsInputs.splice(0);
    const saved = await call(run, admin.user, "POST", ADMIN_ROUTES.connections, {
      adapterType: "aws",
      connectionKind: "always-on",
      name: "AWS Always_On",
      credentials: { roleArn: ROLE_ARN },
      // The Cloud_Sign_In of the Users' Operations, which this test does not run.
      cloudSignIn: {
        options: {
          region: "eu-west-1",
          issuerUrl: "https://example.awsapps.com/start",
          accountId: "444455556666",
        },
      },
    });
    expect(saved.status, saved.text).toBe(201);
    const view = (JSON.parse(saved.text) as { connection: Record<string, unknown> }).connection;
    expect(view).toMatchObject({ connectionKind: "always-on", credentialNames: ["roleArn"] });
    const id = view["id"] as ConnectionId;
    expect(saved.text).not.toContain(ROLE_ARN);

    // The Inventory_Service's reads assume the role as well.
    await advanceUntil(
      run,
      () => run.signed.backend.sync.state(id)?.connectionStatus?.unavailable === true,
      "the refused AssumeRole marked the Cloud_Connection Unavailable",
    );
    const assumed = stsInputs.filter((input) => input["RoleArn"] === ROLE_ARN);
    expect(assumed.length).toBeGreaterThanOrEqual(1);
    for (const input of assumed) {
      expect(input).toEqual({
        RoleArn: ROLE_ARN,
        RoleSessionName: `rackwalk-${id}`,
        ExternalId: externalId,
      });
    }
    // No STS call of the Cloud_Connection goes without the ExternalId.
    expect(stsInputs.every((input) => input["ExternalId"] === externalId)).toBe(true);
  }, 60_000);

  it("Azure: refuses a save without a verified draft, and reads with client credentials for the tenant after one", async () => {
    const run = await started();
    const admin = await signedInAdmin(run);
    const body = {
      adapterType: "azure",
      connectionKind: "always-on",
      name: "Azure Always_On",
      // As the Rackwalk_Client's form sends it: the tenant and subscription as read credentials,
      // and the tenant, but not the subscription, as a Cloud_Sign_In option.
      credentials: { tenantId: TENANT, subscriptionId: SUBSCRIPTION },
      cloudSignIn: { options: { tenantId: TENANT } },
    };

    // Without a verified ConnectionDraft, the save is refused and nothing is saved (2.19).
    const refused = await call(run, admin.user, "POST", ADMIN_ROUTES.connections, body);
    expect(refused.status, refused.text).toBe(409);
    expect(JSON.parse(refused.text)).toMatchObject({ kind: "ownership-not-verified" });
    expect(entriesOf(run, "cloud-connection-created")).toEqual([]);

    // The ownership check: a Cloud_Sign_In in the tenant that reads the subscription.
    const created = await call(run, admin.user, "POST", ADMIN_ROUTES.connectionDrafts, {
      adapterType: "azure",
      connectionKind: "always-on",
      name: "Azure Always_On",
      tenantId: TENANT,
      subscriptionId: SUBSCRIPTION,
    });
    expect(created.status, created.text).toBe(201);
    const draft = JSON.parse(created.text) as { draftId: string; connectionId: ConnectionId };
    const from = admin.messages.length;
    const start = await call(
      run,
      admin.user,
      "GET",
      AUTH_PATHS.cloudSignInDraftStart.replace(":draftId", encodeURIComponent(draft.draftId)),
    );
    expect(start.status, start.text).toBe(302);
    const authorize = new URL(start.location ?? "");
    expect(authorize.pathname).toContain(`/${TENANT}/oauth2/v2.0/authorize`);
    expect(authorize.searchParams.get("client_id")).toBe(ENTRA_APP);
    const back = await run.fake.signIn(authorize.href);
    const answered = await call(
      run,
      admin.user,
      "GET",
      `${AUTH_PATHS.cloudSignInCallback}${back.search}`,
    );
    expect(answered.status, answered.text).toBe(200);
    let result: Message | undefined;
    await until(() => {
      result = admin.messages
        .slice(from)
        .find(
          (message) =>
            message["type"] === "cloud-sign-in-result" && message["draftId"] === draft.draftId,
        );
      return result !== undefined;
    }, "the socket received the result of the ownership check");
    expect(result?.["outcome"], JSON.stringify(result)).toBe("connected");
    expect(run.fake.requestsTo("arm-get-subscription").some(({ status }) => status === 200)).toBe(
      true,
    );
    expect(entriesOf(run, "azure-ownership-check")).toMatchObject([{ outcome: "Succeeded" }]);

    // With the verified draft, the save succeeds and reading starts through the app (2.18).
    const saved = await call(run, admin.user, "POST", ADMIN_ROUTES.connections, {
      ...body,
      draftId: draft.draftId,
    });
    expect(saved.status, saved.text).toBe(201);
    const view = (JSON.parse(saved.text) as { connection: Record<string, unknown> }).connection;
    expect(view).toMatchObject({ id: draft.connectionId, connectionKind: "always-on" });
    expect(saved.text).not.toContain(ENTRA_SECRET);
    const id = draft.connectionId;
    await advanceUntil(
      run,
      () =>
        (run.signed.backend.sync.state(id)?.layout.dataHalls.length ?? 0) > 0 &&
        run.signed.backend.sync.state(id)?.connectionStatus?.lastSuccessfulRefresh != null,
      "the Data_Halls of the Always_On Cloud_Connection appeared",
    );
    expect(run.signed.backend.sync.state(id)?.connectionStatus?.unavailable).toBe(false);
    const reads = run.azureReads.filter((read) => read.connectionId === id);
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) {
      expect(read).toMatchObject({
        mode: "entra-app",
        subscriptionId: SUBSCRIPTION,
        token: expect.any(String),
      });
      expect(read.tenantId?.toLowerCase()).toBe(TENANT.toLowerCase());
    }
    // Each token came from the client credentials grant of the app at the tenant.
    const grants = run.fake
      .requestsTo("azure-token")
      .filter((request) => request.body?.["grant_type"] === "client_credentials");
    expect(grants.length).toBeGreaterThan(0);
    for (const grant of grants) {
      expect(grant.status).toBe(200);
      expect(grant.path).toBe(`/azure/${TENANT}/oauth2/v2.0/token`);
      expect(grant.body).toMatchObject({ client_id: ENTRA_APP, client_secret: ENTRA_SECRET });
    }
    expect(run.problems).toEqual([]);
  }, 60_000);
});
