// Property test that no secret leaves the backend (keyless-connections tasks.md, task 19.1;
// design.md, Property 15 and Testing Strategy).
//
// Feature: keyless-connections, Property 15: No secret leaves the backend
// **Validates: Requirements 3.7, 3.14**
//
// Each run starts the whole backend in-process through `createSignedInBackend`, on a fake clock
// with fake timers, beside a fresh fake authorization server. The deployment names a
// `connectionKinds` section with a generated Stored_Keys_Setting, the AWS Always_On setup, and a
// Rackwalk_Entra_App whose credential is a generated client secret or a certificate, both read
// through a Secret_Reference. The AWS flow and the Azure flow through the Rackwalk_Entra_App point
// at the fake; the AWS and Azure adapter types run the Simulated_Adapter underneath, so nothing
// contacts a cloud. The run then plays a generated sequence of the things that the fix adds:
// - an AWS Cloud_Sign_In of a Member through the device grant, approved or denied, with one or
//   several roles, with or without a refresh token, and renewed at times;
// - an AWS Quick_Connect created by an Administrator through a ConnectionDraft (`setup-aws`, with
//   the choice of account and role in the opener), and at times its Cloud_Identity disconnected,
//   which hands reading over and writes the reader Audit_Entries;
// - an Azure Quick_Connect draft sign-in (`setup-azure`), with the choice of subscription or with
//   a tenant that requires admin consent;
// - an Azure Always_On draft with its ownership check (`verify-azure`) passing or failing, and at
//   times the save that the check gates;
// - a Stored_Key create with a generated AWS access key or Azure client secret, accepted or
//   refused by the Stored_Keys_Setting.
// At the end it reads the setup view, the ConnectionViews, the Administrator records, and each
// User's SessionInfo, and stops the backend.
//
// What is scanned: every HTTP answer of the backend (the popup pages and redirects, the drafts,
// the setup view, the views, the records, and the SessionInfo), every State_Sync socket message
// (progress and result messages among them), every Audit_Entry, and every log line that the
// server's logger wrote at level `trace`, with the backend's problems logged by its default
// handler. The logger writes to file descriptor 1 through `fs.write`, which the test captures.
// What is looked for: every device code, registered client secret, access token, refresh token,
// ID token, client assertion, and role credential that the fake issued or received, the
// Rackwalk_Entra_App's client secret or certificate and private key, the generated stored keys,
// and the credential key; each in its plain form and in its JSON-escaped form. A Secret_Reference
// may be named (only the variable names appear in the configuration), never its value.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import {
  ACCESS_ROUTES,
  ADMIN_ROUTES,
  AUTH_PATHS,
  type ConnectionId,
  STATE_SYNC_PATH,
} from "@rackwalk/contract";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { createAwsCloudSignInFlow } from "../src/adapters/aws/sign-in-flow.js";
import { createAzureCloudSignInFlow } from "../src/adapters/azure/sign-in-flow.js";
import { type AdapterConstructors, simulatedAdapterConstructor } from "../src/adapters/factory.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
import { leakForms } from "./support/arb/admin.js";
import { arbKeylessAdminRequest, type KeylessAdminRequestCase } from "./support/arb/keyless.js";
import { FakeAuthorizationServer } from "./support/fake-authorization-server.js";
import { type FakeTime, fakeAdapterRuntime } from "./support/fake-runtime.js";
import { selfSignedCertificate } from "./support/self-signed-certificate.js";
import {
  createSignedInBackend,
  type SignedInBackend,
  type SignedInUser,
} from "./support/signed-in-backend.js";

const RUNS = 100;
const TIMEOUT = 1_200_000;

/** The fake clock's time at startup: 2026-12-01T09:00:00Z. */
const START = Date.UTC(2026, 11, 1, 9, 0, 0);
const CONFIGURED = "aws-lab" as ConnectionId;
const ACCOUNT = "123456789012";
const OTHER_ACCOUNT = "210987654321";
const ROLES = ["PowerUser", "ReadOnly", "Admin"] as const;
const ENTRA_APP = "6f1c2d3e-0000-4000-8000-00000000e1a0";
const KEY_ENV = "RACKWALK_CREDENTIAL_KEY";
const ENTRA_ENV = "RACKWALK_ENTRA_CREDENTIAL";
const DEVICE_INTERVAL_MS = 5_000;
const SUBSCRIPTIONS = [
  "5b1e2c3d-4e5f-4a60-9b71-c2d3e4f5a6b7",
  "7c2f3d4e-5f60-4b71-8c82-d3e4f5a6b7c8",
] as const;

/** The Rackwalk_Entra_App certificate, made once: RSA, as an Entra app certificate is. */
const CERTIFICATE = selfSignedCertificate(START, "rsa");

const simulatedUnder: NonNullable<AdapterConstructors["aws"]> = (connection, context) =>
  simulatedAdapterConstructor(
    {
      ...connection,
      simSettings: {
        seed: 15,
        hideHosts: false,
        regionCount: 1,
        availabilityZonesPerRegion: 1,
        hostsPerAvailabilityZone: 1,
        vmsPerAvailabilityZone: 1,
        extensionCounts: {},
      },
    },
    context,
  );

const FAKE_CLOUDS: AdapterConstructors = {
  simulated: simulatedAdapterConstructor,
  aws: simulatedUnder,
  azure: simulatedUnder,
};

// ---------------------------------------------------------------------------------------------
// The generated cases
// ---------------------------------------------------------------------------------------------

type Step =
  | {
      readonly kind: "aws-connect";
      readonly roles: 1 | 2 | 3;
      readonly approve: boolean;
      readonly refreshToken: boolean;
      readonly renew: boolean;
    }
  | { readonly kind: "aws-quick-connect"; readonly accounts: 1 | 2; readonly disconnect: boolean }
  | { readonly kind: "azure-setup"; readonly subscriptions: 1 | 2; readonly consent: boolean }
  | { readonly kind: "azure-verify"; readonly access: 200 | 403 | 404; readonly save: boolean }
  | { readonly kind: "stored-key"; readonly request: KeylessAdminRequestCase };

interface SecretsCase {
  readonly storedKeys: "allowed" | "refused" | undefined;
  readonly entraCredential: "client-secret" | "certificate";
  readonly entraSecret: string;
  readonly steps: readonly Step[];
}

const arbStep: fc.Arbitrary<Step> = fc.oneof(
  fc.record({
    kind: fc.constant("aws-connect" as const),
    roles: fc.constantFrom(1 as const, 2 as const, 3 as const),
    approve: fc.boolean(),
    refreshToken: fc.boolean(),
    renew: fc.boolean(),
  }),
  fc.record({
    kind: fc.constant("aws-quick-connect" as const),
    accounts: fc.constantFrom(1 as const, 2 as const),
    disconnect: fc.boolean(),
  }),
  fc.record({
    kind: fc.constant("azure-setup" as const),
    subscriptions: fc.constantFrom(1 as const, 2 as const),
    consent: fc.boolean(),
  }),
  fc.record({
    kind: fc.constant("azure-verify" as const),
    access: fc.constantFrom(200 as const, 200 as const, 403 as const, 404 as const),
    save: fc.boolean(),
  }),
  fc.record({
    kind: fc.constant("stored-key" as const),
    request: arbKeylessAdminRequest({ connectionKinds: ["stored-key"] }),
  }),
);

const arbSecretsCase: fc.Arbitrary<SecretsCase> = fc.record({
  storedKeys: fc.constantFrom("allowed" as const, "refused" as const, undefined),
  entraCredential: fc.constantFrom("client-secret" as const, "certificate" as const),
  entraSecret: fc
    .stringMatching(/^[A-Za-z0-9~._-]{16,40}$/)
    .map((value) => `entra-app-secret-${value}`),
  steps: fc.array(arbStep, { minLength: 1, maxLength: 3 }),
});

// ---------------------------------------------------------------------------------------------
// Log capture
// ---------------------------------------------------------------------------------------------

/** Every chunk that the process wrote to file descriptors 1 and 2 while a run was active. */
const logLines: string[] = [];

beforeAll(() => {
  // The server's pino logger writes through sonic-boom with `fs.write` and `fs.writeSync` on file
  // descriptor 1; the chunks are kept and not written, so the run stays quiet.
  const originalWrite = fs.write;
  const originalWriteSync = fs.writeSync;
  const capture = (data: unknown): number => {
    const text = typeof data === "string" ? data : Buffer.from(data as Uint8Array).toString("utf8");
    logLines.push(text);
    return typeof data === "string" ? Buffer.byteLength(data) : (data as Uint8Array).byteLength;
  };
  vi.spyOn(fs, "write").mockImplementation(((fd: number, data: unknown, ...rest: unknown[]) => {
    if (fd !== 1 && fd !== 2) return Reflect.apply(originalWrite, fs, [fd, data, ...rest]);
    const written = capture(data);
    const callback = [...rest].reverse().find((arg) => typeof arg === "function") as
      | ((error: null, written: number) => void)
      | undefined;
    process.nextTick(() => callback?.(null, written));
    return undefined;
  }) as never);
  vi.spyOn(fs, "writeSync").mockImplementation(((fd: number, data: unknown, ...rest: unknown[]) => {
    if (fd !== 1 && fd !== 2) return Reflect.apply(originalWriteSync, fs, [fd, data, ...rest]);
    return capture(data);
  }) as never);
});

afterAll(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------------------------
// One run
// ---------------------------------------------------------------------------------------------

interface Run {
  readonly signed: SignedInBackend;
  readonly url: string;
  readonly time: FakeTime;
  readonly fake: FakeAuthorizationServer;
  /** Every HTTP answer of the backend: status, location, and body. */
  readonly answers: string[];
  readonly sockets: WebSocket[];
  /** The message texts of each opened socket. */
  readonly socketTexts: string[][];
  /** The secret values that the run itself generated. */
  readonly ownSecrets: string[];
  member?: { user: SignedInUser; texts: string[] };
  admin?: { user: SignedInUser; texts: string[] };
}

function configOf(input: SecretsCase): Record<string, unknown> {
  return {
    refreshIntervalSeconds: 300,
    storage: { sqlitePath: ":memory:", credentialKey: { secretRef: { env: KEY_ENV } } },
    connectionKinds: {
      ...(input.storedKeys !== undefined ? { storedKeys: input.storedKeys } : {}),
      aws: {
        rackwalkRoleArn: "arn:aws:iam::123456789012:role/rackwalk-backend",
        readerTemplateUrl:
          "https://bucket.s3.us-east-1.amazonaws.com/rackwalk-reader.template.json",
      },
      azure: {
        entraApp: {
          clientId: ENTRA_APP,
          [input.entraCredential === "client-secret" ? "clientSecret" : "certificate"]: {
            secretRef: { env: ENTRA_ENV },
          },
        },
      },
    },
    cloudConnections: [
      {
        id: CONFIGURED,
        name: "AWS lab",
        adapterType: "simulated",
        simulated: {
          seed: 1915,
          regionCount: 1,
          availabilityZonesPerRegion: 1,
          hostsPerAvailabilityZone: 1,
          vmsPerAvailabilityZone: 1,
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
}

async function startRun(input: SecretsCase): Promise<Run> {
  const { time, ticker } = fakeAdapterRuntime(START);
  const fake = await FakeAuthorizationServer.start({ now: () => time.now() });
  const credentialKey = randomBytes(32).toString("base64");
  const entraValue =
    input.entraCredential === "client-secret"
      ? input.entraSecret
      : `${CERTIFICATE.certificatePem}\n${CERTIFICATE.privateKeyPem}`;
  fake.config.azure.apps[ENTRA_APP] =
    input.entraCredential === "client-secret"
      ? { clientSecret: input.entraSecret }
      : { certificatePem: CERTIFICATE.certificatePem };
  const awsFlow = createAwsCloudSignInFlow({
    endpoints: { oidc: fake.awsOidcEndpoint, portal: fake.awsPortalEndpoint },
    clock: time,
  });
  const azureWithoutApp = createAzureCloudSignInFlow({
    authorityHost: fake.azureAuthorityHost,
    armEndpoint: fake.armEndpoint,
    now: () => time.now(),
  });
  let signed: SignedInBackend;
  try {
    signed = await createSignedInBackend(configOf(input), EXTENSION_MODULES, time, {
      listen: { host: "127.0.0.1", port: 0 },
      timers: time,
      ticker,
      env: { [KEY_ENV]: credentialKey, [ENTRA_ENV]: entraValue },
      logLevel: "trace",
      adapterConstructors: FAKE_CLOUDS,
      cloudSignInFlows: { simulated: awsFlow, aws: awsFlow, azure: azureWithoutApp },
      entraAppAdapters: (app) => ({
        constructors: { azure: simulatedUnder },
        cloudSignInFlows: {
          azure: createAzureCloudSignInFlow({
            authorityHost: fake.azureAuthorityHost,
            armEndpoint: fake.armEndpoint,
            entraApp: app,
            now: () => time.now(),
          }),
        },
      }),
    });
  } catch (error) {
    await fake.close();
    throw error;
  }
  const run: Run = {
    signed,
    url: "",
    time,
    fake,
    answers: [],
    sockets: [],
    socketTexts: [],
    ownSecrets: [credentialKey, input.entraSecret],
  };
  try {
    const { url } = await signed.start();
    return { ...run, url };
  } catch (error) {
    await signed.backend.stop();
    await fake.close();
    throw error;
  }
}

async function stopRun(run: Run): Promise<void> {
  for (const socket of run.sockets) socket.terminate();
  await run.signed.backend.stop();
  await run.fake.close();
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
    await new Promise((done) => setTimeout(done, 5));
  }
}

/** Lets settled promises be handled. */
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

function textOf(data: WebSocket.RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.isBuffer(data) ? data.toString("utf8") : Buffer.from(data).toString("utf8");
}

/** Signs a User in and opens the User's State_Sync socket, whose texts the run keeps. */
async function signedInWithSocket(
  run: Run,
  role: "Member" | "Administrator",
): Promise<{ user: SignedInUser; texts: string[] }> {
  const user = await run.signed.signIn(role);
  const before = run.signed.backend.hub.clientCount;
  const socket = new WebSocket(`${run.url.replace(/^http/, "ws")}${STATE_SYNC_PATH}`, {
    headers: user.headers,
  });
  run.sockets.push(socket);
  const texts: string[] = [];
  run.socketTexts.push(texts);
  socket.on("message", (data) => texts.push(textOf(data)));
  await until(() => run.signed.backend.hub.clientCount === before + 1, "the hub has the socket");
  return { user, texts };
}

async function memberOf(run: Run) {
  run.member ??= await signedInWithSocket(run, "Member");
  return run.member;
}

async function adminOf(run: Run) {
  run.admin ??= await signedInWithSocket(run, "Administrator");
  return run.admin;
}

interface Answer {
  readonly status: number;
  readonly location: string | null;
  readonly text: string;
}

/** Sends a request to the backend as `user` and keeps the whole answer for the scan. */
async function call(
  run: Run,
  user: SignedInUser,
  method: "GET" | "POST" | "DELETE",
  path: string,
  options: { json?: unknown; form?: Record<string, string>; accept?: string } = {},
): Promise<Answer> {
  const headers: Record<string, string> = { ...user.headers };
  let body: string | undefined;
  if (options.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.json);
  } else if (options.form !== undefined) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(options.form).toString();
  }
  if (options.accept !== undefined) headers.accept = options.accept;
  const response = await fetch(`${run.url}${path}`, {
    method,
    headers,
    redirect: "manual",
    ...(body !== undefined ? { body } : {}),
  });
  const answer = {
    status: response.status,
    location: response.headers.get("location"),
    text: await response.text(),
  };
  run.answers.push(
    `${method} ${path} ${answer.status}\n${answer.location ?? ""}\n` +
      `${[...response.headers.entries()].map(([name, value]) => `${name}: ${value}`).join("\n")}\n` +
      answer.text,
  );
  return answer;
}

type Message = Record<string, unknown>;

function messagesOf(texts: readonly string[], from: number): Message[] {
  return texts.slice(from).map((text) => JSON.parse(text) as Message);
}

/** The target of a Cloud_Sign_In's messages: a Cloud_Connection or a draft. */
type Target = { connectionId: string } | { draftId: string };

function isFor(message: Message, target: Target): boolean {
  return "draftId" in target
    ? message["draftId"] === target.draftId
    : message["connectionId"] === target.connectionId;
}

/** Waits for the next `choose` progress message or result of the target after `from`. */
async function nextStep(
  texts: readonly string[],
  from: number,
  target: Target,
): Promise<{ message: Message; index: number }> {
  let found: { message: Message; index: number } | undefined;
  await until(() => {
    for (let index = from; index < texts.length; index += 1) {
      const message = JSON.parse(texts[index] ?? "{}") as Message;
      if (!isFor(message, target)) continue;
      if (
        message["type"] === "cloud-sign-in-result" ||
        (message["type"] === "cloud-sign-in-progress" && message["stage"] === "choose")
      ) {
        found = { message, index };
        return true;
      }
    }
    return false;
  }, "the socket received the next step of the Cloud_Sign_In");
  if (found === undefined) throw new Error("no step");
  return found;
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

/**
 * Runs an AWS device-grant Cloud_Sign_In from its start page: waits for the user code, approves
 * or denies it at the fake, polls, and posts the first offered choice at each `choose` step from
 * the opener, until the result arrives. Gives the result message.
 */
async function deviceSignIn(
  run: Run,
  party: { user: SignedInUser; texts: string[] },
  startPath: string,
  target: Target,
  approve: boolean,
): Promise<Message> {
  const from = party.texts.length;
  const start = await call(run, party.user, "GET", startPath);
  expect(start.status, start.text).toBe(302);
  let approval: Message | undefined;
  await until(() => {
    approval = messagesOf(party.texts, from).find(
      (message) =>
        message["type"] === "cloud-sign-in-progress" &&
        message["stage"] === "approve" &&
        isFor(message, target),
    );
    return approval !== undefined;
  }, "the socket received the user code");
  const userCode = String(approval?.["userCode"]);
  if (approve) run.fake.approveDevice(userCode);
  else run.fake.denyDevice(userCode);
  await pollOnce(run);
  let index = from;
  for (;;) {
    const step = await nextStep(party.texts, index, target);
    index = step.index + 1;
    if (step.message["type"] === "cloud-sign-in-result") return step.message;
    const [choice] = step.message["choices"] as { id: string }[];
    const chosen = await call(run, party.user, "POST", AUTH_PATHS.cloudSignInChoose, {
      form: { pendingId: String(step.message["pendingId"]), choice: String(choice?.id) },
      accept: "application/json",
    });
    expect(chosen.status, chosen.text).toBe(204);
  }
}

/**
 * Runs an Azure draft Cloud_Sign_In: the start page's redirect to the fake, the browser step, the
 * callback, and the choice of the first subscription from the opener where one is offered.
 */
async function azureDraftSignIn(
  run: Run,
  party: { user: SignedInUser; texts: string[] },
  draftId: string,
  chooses: boolean,
): Promise<Message> {
  const from = party.texts.length;
  const start = await call(
    run,
    party.user,
    "GET",
    AUTH_PATHS.cloudSignInDraftStart.replace(":draftId", encodeURIComponent(draftId)),
  );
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
  const target = { draftId };
  if (!chooses) return (await nextStep(party.texts, from, target)).message;
  // A `choose` step: the popup got the form; the opener posts the choice of subscription with the
  // pending identifier, which the flow sent to Entra ID as the OAuth `state`.
  const pendingId = authorize.searchParams.get("state") ?? "";
  const chosen = await call(run, party.user, "POST", AUTH_PATHS.cloudSignInChoose, {
    form: { pendingId, choice: SUBSCRIPTIONS[0] },
    accept: "application/json",
  });
  expect(chosen.status, chosen.text).toBe(204);
  return (await nextStep(party.texts, from, target)).message;
}

async function createDraft(
  run: Run,
  user: SignedInUser,
  body: Record<string, string>,
): Promise<{ draftId: string; connectionId: string }> {
  const created = await call(run, user, "POST", ADMIN_ROUTES.connectionDrafts, { json: body });
  expect(created.status, created.text).toBe(201);
  return JSON.parse(created.text) as { draftId: string; connectionId: string };
}

/** The number of Audit_Entries of the event type whose target is the Cloud_Connection. */
function readerEventsFor(run: Run, eventType: string, connectionId: string): number {
  return (run.signed.auditOutput.entries as Record<string, unknown>[]).filter(
    (entry) =>
      entry["eventType"] === eventType &&
      (entry["target"] as { id?: unknown } | undefined)?.id === connectionId,
  ).length;
}

async function playStep(run: Run, input: SecretsCase, step: Step): Promise<void> {
  const aws = run.fake.config.aws;
  const azure = run.fake.config.azure;
  switch (step.kind) {
    case "aws-connect": {
      const member = await memberOf(run);
      aws.rolesByAccount = { [ACCOUNT]: ROLES.slice(0, step.roles) };
      aws.issueRefreshToken = step.refreshToken;
      const renew = step.renew && step.refreshToken && step.approve;
      aws.accessTokenLifetimeSeconds = renew ? 120 : 3600;
      aws.roleCredentialsLifetimeSeconds = renew ? 120 : 3600;
      const result = await deviceSignIn(
        run,
        member,
        AUTH_PATHS.cloudSignInStart.replace(":connectionId", CONFIGURED),
        { connectionId: CONFIGURED },
        step.approve,
      );
      expect(result["outcome"]).toBe(step.approve ? "connected" : "failed");
      if (renew) {
        const refreshes = () =>
          run.fake
            .requestsTo("aws-create-token")
            .filter(({ body }) => body?.["grantType"] === "refresh_token").length;
        const before = refreshes();
        await advance(run.time, 70_000);
        await until(() => refreshes() > before, "the vault renewed the AWS credentials");
      }
      return;
    }
    case "aws-quick-connect": {
      const admin = await adminOf(run);
      aws.rolesByAccount =
        step.accounts === 1
          ? { [ACCOUNT]: ["RackwalkReader"] }
          : { [ACCOUNT]: ["RackwalkReader", "Admin"], [OTHER_ACCOUNT]: ["ReadOnly"] };
      aws.issueRefreshToken = true;
      aws.accessTokenLifetimeSeconds = 3600;
      aws.roleCredentialsLifetimeSeconds = 3600;
      const draft = await createDraft(run, admin.user, {
        adapterType: "aws",
        name: "AWS Quick_Connect",
        connectionKind: "quick-connect",
        region: "eu-west-1",
        issuerUrl: "https://example.awsapps.com/start",
      });
      const result = await deviceSignIn(
        run,
        admin,
        AUTH_PATHS.cloudSignInDraftStart.replace(":draftId", encodeURIComponent(draft.draftId)),
        { draftId: draft.draftId },
        true,
      );
      expect(result["outcome"], JSON.stringify(result)).toBe("connected");
      const saved = await call(run, admin.user, "POST", ADMIN_ROUTES.connections, {
        json: {
          adapterType: "aws",
          name: "AWS Quick_Connect",
          connectionKind: "quick-connect",
          draftId: draft.draftId,
        },
      });
      expect(saved.status, saved.text).toBe(201);
      const connectionId = draft.connectionId;
      await until(
        () => readerEventsFor(run, "cloud-connection-reader-started", connectionId) > 0,
        "the reader started",
      );
      if (step.disconnect) {
        const gone = await call(
          run,
          admin.user,
          "DELETE",
          ACCESS_ROUTES.cloudIdentity.replace(":connectionId", encodeURIComponent(connectionId)),
        );
        expect(gone.status, gone.text).toBe(204);
        await until(
          () => readerEventsFor(run, "cloud-connection-reader-stopped", connectionId) > 0,
          "the reader stopped",
        );
      }
      return;
    }
    case "azure-setup": {
      const admin = await adminOf(run);
      azure.subscriptions = SUBSCRIPTIONS.slice(0, step.subscriptions).map(
        (subscriptionId, index) => ({ subscriptionId, displayName: `Subscription ${index + 1}` }),
      );
      azure.subscriptionAccess = {};
      azure.requireAdminConsent = step.consent;
      try {
        const draft = await createDraft(run, admin.user, {
          adapterType: "azure",
          name: "Azure Quick_Connect",
          connectionKind: "quick-connect",
        });
        const result = await azureDraftSignIn(run, admin, draft.draftId, !step.consent);
        expect(result["outcome"], JSON.stringify(result)).toBe(
          step.consent ? "failed" : "connected",
        );
        if (step.consent) expect(result["adminConsentUrl"]).toEqual(expect.any(String));
      } finally {
        azure.requireAdminConsent = false;
      }
      return;
    }
    case "azure-verify": {
      const admin = await adminOf(run);
      const [subscriptionId] = SUBSCRIPTIONS;
      azure.subscriptions = [{ subscriptionId, displayName: "Production" }];
      azure.subscriptionAccess = { [subscriptionId]: step.access };
      const draft = await createDraft(run, admin.user, {
        adapterType: "azure",
        name: "Azure Always_On",
        connectionKind: "always-on",
        tenantId: azure.tenantId,
        subscriptionId,
      });
      const result = await azureDraftSignIn(run, admin, draft.draftId, false);
      expect(result["outcome"], JSON.stringify(result)).toBe(
        step.access === 200 ? "connected" : "failed",
      );
      if (step.save) {
        const saved = await call(run, admin.user, "POST", ADMIN_ROUTES.connections, {
          json: {
            adapterType: "azure",
            name: "Azure Always_On",
            connectionKind: "always-on",
            draftId: draft.draftId,
            credentials: { tenantId: azure.tenantId, subscriptionId },
            cloudSignIn: { options: { tenantId: azure.tenantId } },
          },
        });
        if (step.access === 200) expect(saved.status, saved.text).toBe(201);
        else expect(JSON.parse(saved.text)).toMatchObject({ kind: "ownership-not-verified" });
      }
      return;
    }
    case "stored-key": {
      const admin = await adminOf(run);
      run.ownSecrets.push(...step.request.secretValues);
      const saved = await call(run, admin.user, "POST", ADMIN_ROUTES.connections, {
        json: step.request.request,
      });
      if (input.storedKeys === "refused" && step.request.holdsStoredKey) {
        expect(saved.status, saved.text).toBe(400);
        expect(JSON.parse(saved.text)).toMatchObject({ kind: "stored-keys-refused" });
      }
      return;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// The secrets and the scan
// ---------------------------------------------------------------------------------------------

/** The fields of the fake's answers and of the requests it received that hold a secret. */
const SECRET_FIELDS = new Set([
  "clientSecret",
  "deviceCode",
  "accessToken",
  "refreshToken",
  "accessKeyId",
  "secretAccessKey",
  "sessionToken",
  "access_token",
  "refresh_token",
  "id_token",
  "client_secret",
  "client_assertion",
]);

function collectSecrets(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectSecrets(item, into);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_FIELDS.has(key) && typeof item === "string" && item.length >= 8) into.add(item);
    else collectSecrets(item, into);
  }
}

/** Every secret of the run: what the fake issued and received, and what the run generated. */
function secretsOf(run: Run, input: SecretsCase): Set<string> {
  const secrets = new Set<string>();
  for (const request of run.fake.requests) {
    collectSecrets(request.answered, secrets);
    collectSecrets(request.body, secrets);
    const bearer = request.headers["x-amz-sso_bearer_token"];
    if (bearer !== undefined && bearer.length >= 8) secrets.add(bearer);
    const authorization = request.headers["authorization"]?.replace(/^Bearer\s+/i, "");
    if (authorization !== undefined && authorization.length >= 8) secrets.add(authorization);
  }
  for (const secret of run.ownSecrets) if (secret.length > 0) secrets.add(secret);
  if (input.entraCredential === "certificate") {
    for (const pem of [CERTIFICATE.certificatePem, CERTIFICATE.privateKeyPem]) {
      for (const line of pem.split("\n")) {
        if (line.length >= 16 && !line.startsWith("-----")) secrets.add(line);
      }
    }
  }
  return secrets;
}

describe("keyless-connections: no secret leaves the backend (Property 15)", () => {
  it(
    "holds no secret value in any answer, socket message, Audit_Entry, or log line",
    async () => {
      await fc.assert(
        fc.asyncProperty(arbSecretsCase, async (input) => {
          logLines.length = 0;
          const run = await startRun(input);
          try {
            for (const step of input.steps) await playStep(run, input, step);
            // The views that the fix adds or extends, read by an Administrator.
            const admin = await adminOf(run);
            for (const path of [
              ADMIN_ROUTES.connectionSetup,
              ADMIN_ROUTES.connections,
              ADMIN_ROUTES.records,
              ACCESS_ROUTES.session,
            ]) {
              const answer = await call(run, admin.user, "GET", path);
              expect(answer.status, `${path}: ${answer.text}`).toBe(200);
            }
            if (run.member !== undefined) {
              await call(run, run.member.user, "GET", ACCESS_ROUTES.session);
            }
            await flush();
          } finally {
            await stopRun(run);
          }

          const secrets = secretsOf(run, input);
          const issuing = input.steps.some(
            (step) => step.kind !== "stored-key" && !(step.kind === "azure-setup" && step.consent),
          );
          if (issuing) {
            // The fake issued a client secret or a token in every sign-in that reached its token
            // endpoint (an Azure tenant that requires admin consent stops at the authorize step).
            expect(secrets.size).toBeGreaterThan(run.ownSecrets.length);
          }
          // The logger wrote, so the capture of log lines works.
          expect(logLines.some((line) => line.includes("incoming request"))).toBe(true);

          const outputs: { where: string; text: string }[] = [
            ...run.answers.map((text) => ({ where: "an HTTP answer", text })),
            ...run.socketTexts.flat().map((text) => ({ where: "a socket message", text })),
            ...run.signed.auditOutput.entries.map((entry) => ({
              where: "an Audit_Entry",
              text: JSON.stringify(entry),
            })),
            ...logLines.map((text) => ({ where: "a log line", text })),
          ];
          const leaks: string[] = [];
          for (const secret of secrets) {
            const forms = leakForms(secret);
            for (const { where, text } of outputs) {
              if (forms.some((form) => text.includes(form))) {
                leaks.push(`${where} holds the secret ${JSON.stringify(secret.slice(0, 24))}…`);
              }
            }
          }
          expect(leaks).toEqual([]);
        }),
        { numRuns: RUNS, endOnFailure: true },
      );
    },
    TIMEOUT,
  );
});
