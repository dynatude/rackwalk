// Bug condition exploration test of keyless-connections (tasks.md, task 1; design.md, Property 1
// and "Exploratory Bug Condition Checking"; bugfix.md 1.1 to 1.7).
//
// Feature: keyless-connections, Property 1: Bug Condition - Keyless connections and a working AWS sign-in
//
// **Validates: Requirements 2.1, 2.5, 2.14, 2.15, 2.20, 2.22**
//
// Each property encodes the expected behavior of the fixed backend (`expectedBehavior` of
// design.md) for the inputs of `isBugCondition`, so this test FAILS on the unfixed backend (F) and
// passes once the fix is in. It compiles against F: it imports only modules that exist before the
// fix and reaches the new behavior through existing entry points: the AWS flow's `begin`, the admin
// routes over HTTP, and Backend_Configuration documents as JSON. New fields are read through
// widened types.
//
// - aws-cloud-sign-in: for any non-loopback `publicUrl`, `begin` registers a public client for the
//   device grant and the refresh-token grant with no `redirectUris`, and answers a `device` step
//   with the `verificationUriComplete` and `userCode` that the fake answered.
// - create-connection, AWS Always_On: saved with `connectionKind` `always-on` and the stored read
//   credential names `{roleArn}`.
// - create-connection, AWS Quick_Connect: no key is demanded and the request's fields are accepted.
// - create-connection, Azure without clientId: accepted where the deployment names the
//   Rackwalk_Entra_App.
// - create-connection, stored keys refused: the section parses, and a request with an AWS access
//   key or an Azure client secret is rejected with `stored-keys-refused`, with nothing saved.
// - assume-role: the `AssumeRole` of a saved AWS Cloud_Connection carries the deployment's
//   ExternalId (43 base64url characters, the same for every call) and `rackwalk-<id>`.
// The Quick_Connect and Azure requests are left without a name, so that nothing is saved and
// nothing reaches Azure on either build; they check the validation only (the full save through a
// ConnectionDraft is task 14's). No test reaches AWS or Azure: the STS client is a recording
// sender that refuses every call, and the EC2, Resource Explorer, and CloudWatch clients refuse
// every call.
//
// Observed on F (`npm run build`, then `npm run test --workspace=@rackwalk/backend --
// test/keyless-connections.exploration.test.ts` on the unfixed code): 6 of the 7 tests fail, with
// these counterexamples, which prove the defects:
// - aws-cloud-sign-in (bugfix 1.1, 1.2): `begin` answers `{ "kind": "failed", "reason":
//   "Registering Rackwalk failed at AWS IAM Identity Center: Requested client type must use
//   loopback interface for redirect" }` at the first generated value, for example the publicUrl
//   `http://0.253.19.70:22491`. The registration carried `grantTypes: ["authorization_code",
//   "refresh_token"]` and the callback as `redirectUris`, and no device authorization followed.
// - create-connection, AWS Always_On (1.3, 1.6): the backend does not start: "The
//   Backend_Configuration has the unknown setting \"connectionKinds\"".
// - create-connection, AWS Quick_Connect (1.3): for example region `eu-west-1`, issuerUrl
//   `https://map.awsapps.com/start`, accountId `437245442472`, roleName `wFr@ays`, the create
//   request is rejected with the issues 'Unrecognized key: "connectionKind"' (path `[]`) and
//   'Unrecognized key: "roleName"' (path `["cloudSignIn", "options"]`): F has no Connection_Kind,
//   so its only way to read is the stored key that `missingFields` demands ("The AWS credentials
//   need an access key (accessKeyId and secretAccessKey) or a roleArn").
// - create-connection, Azure without clientId (1.4, 1.5): the backend does not start: "The
//   Backend_Configuration has the unknown setting \"connectionKinds\"", so no deployment can name
//   the Rackwalk_Entra_App and `REQUIRED_SIGN_IN_OPTIONS.azure` keeps demanding `clientId`.
// - create-connection, stored keys refused (1.7): `backendConfigSchema.safeParse` fails with
//   `{ "code": "unrecognized_keys", "keys": ["connectionKinds"], "path": [] }`.
// - assume-role (1.6): for a saved AWS Cloud_Connection with the identifier
//   `c11dfe5b-6ef4-4d46-bc2f-8b0324f20efa`, the `AssumeRoleCommand` carries `RoleSessionName:
//   "rackwalk-read"` instead of `rackwalk-<id>`, and no `ExternalId`.
// - Loopback edge case (observation, not an assertion): with `http://127.0.0.1:8081`, F registers
//   the loopback callback and answers a `redirect` step, which confirms that the defect lies in the
//   loopback rule of IAM Identity Center, as the Hypothesized Root Cause 1 of design.md states.
// Every counterexample matches the Hypothesized Root Cause of design.md (items 1, 3, 4, and 6).
import { randomBytes } from "node:crypto";
import {
  backendConfigSchema,
  type CloudConnection,
  type ConnectionId,
  type ConnectionView,
} from "@rackwalk/contract";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createAwsCloudSignInFlow } from "../src/adapters/aws/sign-in-flow.js";
import { DEFAULT_ADAPTER_CONSTRUCTORS } from "../src/adapters/factory.js";
import { PRODUCTION_ADAPTER_CONSTRUCTORS } from "../src/adapters/production-adapters.js";
import { ADMIN_ROUTES } from "../src/administration/routes.js";
import type { CloudSignInContext, CloudSignInFlow } from "../src/auth/cloud-identity/flow.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
import { withAccessAndAudit } from "./support/access-config.js";
import { FakeAuthorizationServer } from "./support/fake-authorization-server.js";
import { fakeAdapterRuntime } from "./support/fake-runtime.js";
import {
  createSignedInBackend,
  type SignedInBackend,
  type SignedInUser,
} from "./support/signed-in-backend.js";

// ---------------------------------------------------------------------------------------------
// No request reaches AWS: a recording STS sender and refusing read clients
// ---------------------------------------------------------------------------------------------

const { recorded, refusingClient } = vi.hoisted(() => ({
  recorded: {
    /** The input of every STS command that the backend sent, in order. */
    sts: [] as Record<string, unknown>[],
  },
  /** A client class whose every request fails without leaving the process. */
  refusingClient: (service: string) =>
    class RefusingClient {
      send(): Promise<never> {
        return Promise.reject(new Error(`No test reaches AWS ${service}.`));
      }
      destroy(): void {}
    },
}));

vi.mock("@aws-sdk/client-sts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-sts")>();
  class RecordingStsClient {
    send(command: { readonly input: Record<string, unknown> }): Promise<never> {
      recorded.sts.push({ ...command.input });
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

vi.mock("@aws-sdk/client-ec2", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@aws-sdk/client-ec2")>()),
  EC2Client: refusingClient("EC2"),
}));
vi.mock("@aws-sdk/client-resource-explorer-2", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@aws-sdk/client-resource-explorer-2")>()),
  ResourceExplorer2Client: refusingClient("Resource Explorer"),
}));
vi.mock("@aws-sdk/client-cloudwatch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@aws-sdk/client-cloudwatch")>()),
  CloudWatchClient: refusingClient("CloudWatch"),
}));

// ---------------------------------------------------------------------------------------------
// Shared values and arbitraries
// ---------------------------------------------------------------------------------------------

const RUNS = 100;
/** The fake clock's time at startup: 2026-12-03T09:00:00Z. */
const START = Date.UTC(2026, 11, 3, 9, 0, 0);
const CONFIGURED = "configured" as ConnectionId;
const KEY_ENV = "RACKWALK_CREDENTIAL_KEY";
const ENTRA_SECRET_ENV = "RACKWALK_ENTRA_CLIENT_SECRET";
const ENV = {
  [KEY_ENV]: randomBytes(32).toString("base64"),
  [ENTRA_SECRET_ENV]: "entra-app-secret-value-for-tests",
};
const ALL_CONSTRUCTORS = { ...DEFAULT_ADAPTER_CONSTRUCTORS, ...PRODUCTION_ADAPTER_CONSTRUCTORS };
const AWS_KEY_MESSAGE =
  "The AWS credentials need an access key (accessKeyId and secretAccessKey) or a roleArn";
const CLIENT_ID_MESSAGE = "The Cloud_Sign_In settings need clientId";

const CONNECTION_KINDS_AWS = {
  rackwalkRoleArn: "arn:aws:iam::123456789012:role/rackwalk-backend",
  readerTemplateUrl:
    "https://example-bucket.s3.us-east-1.amazonaws.com/rackwalk-reader.template.json",
};
const CONNECTION_KINDS_ENTRA_APP = {
  entraApp: {
    clientId: "00000000-0000-4000-8000-0000000e17a0",
    clientSecret: { secretRef: { env: ENTRA_SECRET_ENV } },
  },
};

/** A Backend_Configuration document with one configured simulated Cloud_Connection. */
function configWith(connectionKinds?: object): Record<string, unknown> {
  return {
    refreshIntervalSeconds: 300,
    storage: { credentialKey: { secretRef: { env: KEY_ENV } } },
    cloudConnections: [
      {
        id: CONFIGURED,
        name: "Configured",
        adapterType: "simulated",
        simulated: {
          seed: 4242,
          regionCount: 1,
          availabilityZonesPerRegion: 1,
          hostsPerAvailabilityZone: 1,
          vmsPerAvailabilityZone: 1,
        },
      },
    ],
    ...(connectionKinds === undefined ? {} : { connectionKinds }),
  };
}

const nameArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9-]{0,30}$/);
const accountIdArb = fc.stringMatching(/^\d{12}$/);
const roleNameArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9+=,.@_-]{0,40}$/);
const regionArb = fc.constantFrom("us-east-1", "us-west-2", "eu-west-1", "eu-central-1");
const issuerUrlArb = fc
  .stringMatching(/^[a-z][a-z0-9]{2,20}$/)
  .map((portal) => `https://${portal}.awsapps.com/start`);
const accessKeyArb = fc.record({
  accessKeyId: fc.stringMatching(/^AKIA[A-Z0-9]{16}$/),
  secretAccessKey: fc.stringMatching(/^[A-Za-z0-9/+]{40}$/),
});
const azureSecretArb = fc.stringMatching(/^[A-Za-z0-9~._-]{20,40}$/);

// ---------------------------------------------------------------------------------------------
// The backend over HTTP
// ---------------------------------------------------------------------------------------------

interface Run {
  readonly signed: SignedInBackend;
  readonly url: string;
  readonly admin: SignedInUser;
}

const runs: SignedInBackend[] = [];

afterEach(async () => {
  for (const run of runs.splice(0)) await run.backend.stop();
});

/** Starts the backend on the Backend_Configuration document and signs an Administrator in. */
async function started(config: Record<string, unknown>): Promise<Run> {
  const { time, ticker } = fakeAdapterRuntime(START);
  const signed = await createSignedInBackend(config, EXTENSION_MODULES, time, {
    listen: { host: "127.0.0.1", port: 0 },
    sqlitePath: ":memory:",
    timers: time,
    ticker,
    env: ENV,
    adapterConstructors: ALL_CONSTRUCTORS,
  });
  runs.push(signed);
  const { url } = await signed.start();
  const admin = await signed.signIn("Administrator");
  return { signed, url, admin };
}

interface Answer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

async function adminRequest(
  run: Run,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<Answer> {
  const headers: Record<string, string> = { ...run.admin.headers };
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`${run.url}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  return { status: response.status, body: text === "" ? {} : JSON.parse(text) };
}

/** The saved Cloud_Connections, without the configured one. */
async function savedViews(run: Run): Promise<ConnectionView[]> {
  const answer = await adminRequest(run, "GET", ADMIN_ROUTES.connections);
  const views = answer.body as unknown as ConnectionView[];
  return views.filter((view) => view.id !== CONFIGURED);
}

interface Issue {
  readonly path?: readonly (string | number)[];
  readonly message: string;
}

function issuesOf(answer: Answer): Issue[] {
  const issues = answer.body["issues"];
  return Array.isArray(issues) ? (issues as Issue[]) : [];
}

/** Whether an issue refuses a field that the request names (a strict schema's unknown key). */
function refusesField(issue: Issue, field: string): boolean {
  return /unrecognized/i.test(issue.message) && issue.message.includes(field);
}

// ---------------------------------------------------------------------------------------------
// aws-cloud-sign-in (bugfix 1.1, 1.2; criterion 2.1)
// ---------------------------------------------------------------------------------------------

/** Whether a host is on the loopback interface, as `isLoopback` of design.md states it. */
function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host === "[::1]") return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/** Non-loopback public URLs: domain names and IPv4 and IPv6 addresses outside the loopback. */
const nonLoopbackPublicUrlArb = fc
  .tuple(
    fc.oneof(
      fc.domain(),
      fc.ipV4(),
      fc.ipV6().map((address) => `[${address}]`),
    ),
    fc.option(fc.integer({ min: 1, max: 65_535 }), { nil: undefined }),
    fc.constantFrom("https", "http"),
  )
  .map(([host, port, scheme]) => `${scheme}://${host}${port === undefined ? "" : `:${port}`}`)
  .filter((url) => {
    try {
      return !isLoopbackHost(new URL(url).hostname);
    } catch {
      return false;
    }
  });

const SIGN_IN_CONNECTION: CloudConnection = {
  id: "aws-exploration" as ConnectionId,
  name: "Exploration",
  adapterType: "aws",
  credentials: {},
  capabilityRemovals: [],
  excludedResourceTypes: [],
};

function signInContext(publicUrl: string): CloudSignInContext {
  return {
    purpose: "connect",
    connection: SIGN_IN_CONNECTION,
    settings: {
      options: {
        region: "eu-west-1",
        issuerUrl: "https://example.awsapps.com/start",
        accountId: "123456789012",
      },
      credentials: {},
    },
    user: { issuer: "https://login.example.com", subject: "8d1f", displayName: "Ana Ruiz" },
    groups: [],
    pendingId: "pending-exploration",
    callbackUrl: new URL("/auth/cloud/callback", publicUrl).href,
  };
}

/** A Cloud_Sign_In step read through a widened type, so that F's step union compiles. */
interface AnyStep {
  readonly kind: string;
  readonly url?: unknown;
  readonly userCode?: unknown;
  readonly reason?: unknown;
}

describe("Property 1, aws-cloud-sign-in: the device grant on every non-loopback publicUrl", () => {
  let fake: FakeAuthorizationServer;
  let flow: CloudSignInFlow;

  beforeEach(async () => {
    fake = await FakeAuthorizationServer.start();
    flow = createAwsCloudSignInFlow({
      endpoints: { oidc: fake.awsOidcEndpoint, portal: fake.awsPortalEndpoint },
    });
  });

  afterEach(async () => {
    await fake.close();
  });

  it("registers a device-grant client without redirect URIs and answers a device step", async () => {
    await fc.assert(
      fc.asyncProperty(nonLoopbackPublicUrlArb, async (publicUrl) => {
        fake.requests.splice(0);
        const step: AnyStep = await flow.begin(signInContext(publicUrl));
        expect(step.kind, JSON.stringify(step)).toBe("device");
        const [registration] = fake.requestsTo("aws-register-client");
        expect(registration?.body).toMatchObject({ clientType: "public" });
        const grantTypes = registration?.body?.["grantTypes"];
        expect(Array.isArray(grantTypes) ? [...grantTypes].sort() : grantTypes).toEqual(
          ["refresh_token", "urn:ietf:params:oauth:grant-type:device_code"].sort(),
        );
        expect(registration?.body?.["redirectUris"]).toBeUndefined();
        const authorization = fake.requests.find((request) =>
          request.path.endsWith("/device_authorization"),
        );
        const answered = (authorization?.answered ?? {}) as Record<string, unknown>;
        expect(step).toMatchObject({
          kind: "device",
          url: answered["verificationUriComplete"],
          userCode: answered["userCode"],
        });
        expect(typeof step.url).toBe("string");
        expect(typeof step.userCode).toBe("string");
      }),
      { numRuns: RUNS, endOnFailure: true },
    );
  }, 120_000);

  it("observes the loopback edge case (no assertion on F's grant)", async () => {
    // Observation only: on F this registers the loopback callback and redirects, which confirms
    // that the defect lies in the loopback rule; the fix uses the device grant here too.
    const step: AnyStep = await flow.begin(signInContext("http://127.0.0.1:8081"));
    expect(["redirect", "device"]).toContain(step.kind);
  });
});

// ---------------------------------------------------------------------------------------------
// create-connection (bugfix 1.3, 1.4, 1.5, 1.7; criteria 2.5, 2.14, 2.20, 2.22)
// ---------------------------------------------------------------------------------------------

describe("Property 1, create-connection", () => {
  it("saves an AWS Always_On Cloud_Connection with the roleArn as its only read credential", async () => {
    const run = await started(configWith({ aws: CONNECTION_KINDS_AWS }));
    let counter = 0;
    await fc.assert(
      fc.asyncProperty(
        nameArb,
        accountIdArb,
        roleNameArb,
        regionArb,
        issuerUrlArb,
        async (name, accountId, roleName, region, issuerUrl) => {
          counter += 1;
          const answer = await adminRequest(run, "POST", ADMIN_ROUTES.connections, {
            adapterType: "aws",
            name: `${name}-${counter}`,
            connectionKind: "always-on",
            credentials: { roleArn: `arn:aws:iam::${accountId}:role/${roleName}` },
            cloudSignIn: { options: { region, issuerUrl, accountId } },
          });
          expect(answer.status, JSON.stringify(answer.body)).toBe(201);
          const connection = answer.body["connection"] as Record<string, unknown> | undefined;
          expect(connection?.["connectionKind"]).toBe("always-on");
          expect(connection?.["credentialNames"]).toEqual(["roleArn"]);
        },
      ),
      { numRuns: RUNS, endOnFailure: true },
    );
  }, 120_000);

  it("demands no key of an AWS Quick_Connect request and accepts its fields", async () => {
    const run = await started(configWith());
    await fc.assert(
      fc.asyncProperty(
        regionArb,
        issuerUrlArb,
        accountIdArb,
        roleNameArb,
        async (region, issuerUrl, accountId, roleName) => {
          // No name, so that nothing is saved on either build.
          const answer = await adminRequest(run, "POST", ADMIN_ROUTES.connections, {
            adapterType: "aws",
            connectionKind: "quick-connect",
            cloudSignIn: { options: { region, issuerUrl, accountId, roleName } },
          });
          const issues = issuesOf(answer);
          expect(issues.filter((issue) => issue.message === AWS_KEY_MESSAGE)).toEqual([]);
          expect(issues.filter((issue) => issue.path?.[0] === "credentials")).toEqual([]);
          expect(
            issues.filter(
              (issue) => refusesField(issue, "connectionKind") || refusesField(issue, "roleName"),
            ),
          ).toEqual([]);
          expect(await savedViews(run)).toEqual([]);
        },
      ),
      { numRuns: RUNS, endOnFailure: true },
    );
  }, 120_000);

  it("accepts an Azure request without cloudSignIn.options.clientId where the deployment names the Rackwalk_Entra_App", async () => {
    const run = await started(configWith({ azure: CONNECTION_KINDS_ENTRA_APP }));
    await fc.assert(
      fc.asyncProperty(
        fc.uuid(),
        fc.uuid(),
        fc.uuid(),
        azureSecretArb,
        async (tenantId, clientId, subscriptionId, clientSecret) => {
          // No name, so that nothing is saved and nothing reaches Azure on either build.
          const answer = await adminRequest(run, "POST", ADMIN_ROUTES.connections, {
            adapterType: "azure",
            credentials: { tenantId, clientId, clientSecret, subscriptionId },
            cloudSignIn: { options: { tenantId } },
          });
          const issues = issuesOf(answer);
          expect(issues.filter((issue) => issue.message === CLIENT_ID_MESSAGE)).toEqual([]);
          expect(issues.filter((issue) => /unrecognized/i.test(issue.message))).toEqual([]);
        },
      ),
      { numRuns: RUNS, endOnFailure: true },
    );
  }, 120_000);

  it("parses storedKeys refused and rejects every request with an AWS access key or an Azure client secret", async () => {
    const config = configWith({ storedKeys: "refused" });
    const parsed = backendConfigSchema.safeParse(withAccessAndAudit(config));
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);

    const run = await started(config);
    const requestArb = fc.oneof(
      fc
        .tuple(nameArb, accessKeyArb, accountIdArb, regionArb, issuerUrlArb)
        .map(([name, key, accountId, region, issuerUrl]) => ({
          adapterType: "aws",
          name,
          credentials: key,
          cloudSignIn: { options: { region, issuerUrl, accountId } },
        })),
      fc
        .tuple(nameArb, fc.uuid(), fc.uuid(), fc.uuid(), azureSecretArb)
        .map(([name, tenantId, clientId, subscriptionId, clientSecret]) => ({
          adapterType: "azure",
          name,
          credentials: { tenantId, clientId, clientSecret, subscriptionId },
          cloudSignIn: { options: { tenantId, clientId } },
        })),
    );
    await fc.assert(
      fc.asyncProperty(requestArb, async (request) => {
        const answer = await adminRequest(run, "POST", ADMIN_ROUTES.connections, request);
        expect(answer.body["kind"], JSON.stringify(answer.body)).toBe("stored-keys-refused");
        expect(await savedViews(run)).toEqual([]);
      }),
      { numRuns: RUNS, endOnFailure: true },
    );
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------
// assume-role (bugfix 1.6; criterion 2.15)
// ---------------------------------------------------------------------------------------------

describe("Property 1, assume-role: the ExternalId and a session name per saved Cloud_Connection", () => {
  beforeAll(() => {
    recorded.sts.splice(0);
  });

  afterAll(() => {
    recorded.sts.splice(0);
  });

  it("sends the deployment's ExternalId and rackwalk-<id> with every AssumeRole of a saved Cloud_Connection", async () => {
    const run = await started(configWith());
    const externalIds = new Set<unknown>();
    let counter = 0;
    await fc.assert(
      fc.asyncProperty(
        nameArb,
        accountIdArb,
        roleNameArb,
        regionArb,
        issuerUrlArb,
        async (name, accountId, roleName, region, issuerUrl) => {
          counter += 1;
          const roleArn = `arn:aws:iam::${accountId}:role/${roleName}-${counter}`;
          const answer = await adminRequest(run, "POST", ADMIN_ROUTES.connections, {
            adapterType: "aws",
            name: `${name}-${counter}`,
            credentials: { roleArn },
            cloudSignIn: { options: { region, issuerUrl, accountId } },
          });
          expect(answer.status, JSON.stringify(answer.body)).toBe(201);
          const connection = answer.body["connection"] as { id?: unknown } | undefined;
          const id = connection?.id;
          expect(typeof id).toBe("string");
          const calls = recorded.sts.filter((input) => input["RoleArn"] === roleArn);
          expect(calls.length).toBeGreaterThan(0);
          for (const input of calls) {
            expect(input["RoleSessionName"]).toBe(`rackwalk-${String(id)}`);
            expect(input["ExternalId"]).toMatch(/^[A-Za-z0-9_-]{43}$/);
            externalIds.add(input["ExternalId"]);
          }
          expect(externalIds.size).toBe(1);
        },
      ),
      { numRuns: RUNS, endOnFailure: true },
    );
  }, 120_000);
});
