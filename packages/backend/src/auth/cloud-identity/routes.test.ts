// Unit tests of the Cloud_Identity routes (access-and-audit tasks.md, task 8.10; design.md,
// "Cloud_Sign_In flow" and "CloudSignInFlow, the vault, and the Cloud_Identity routes"; design
// choices 10 and 11; Req 3.2, 3.6, 3.11, 3.12, 4.2). Each test builds a Fastify instance with the
// real access gate, a real SessionStore and AuditLog over a MemoryAuditOutput, a real
// CloudIdentityVault, a real SessionClients with a recording socket per Session, and a real
// SecretResolver over an injected environment. The Cloud_Connections are a small table in place
// of the Inventory_Service, each with its flow: the simulated flow, a scripted flow that walks
// redirect, callback, choose, and connected, a flow that fails, and one that throws.
import {
  ACCESS_ROUTES,
  AUTH_PATHS,
  type CloudConnection,
  type CloudSignInDescriptor,
  type ConnectionId,
} from "@rackwalk/contract";
import Fastify, { type FastifyInstance, type LightMyRequestResponse } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { FakeTime } from "../../../test/support/fake-runtime.js";
import {
  createTestSessions,
  type TestSession,
  type TestSessions,
} from "../../../test/support/test-session.js";
import { type Clock, SYSTEM_CLOCK, SYSTEM_TIMERS, type Timers } from "../../adapters/runtime.js";
import { SecretResolver } from "../../config/secrets.js";
import type { ConnectionRuntime } from "../../inventory/inventory-service.js";
import { registerAccessGate } from "../gate.js";
import { escapeHtml } from "../pages.js";
import { SessionClients, type SessionSocket } from "../session-clients.js";
import { CloudCredentials } from "./credentials.js";
import type { DevicePoller } from "./device-poller.js";
import { ConnectionDraftStore } from "./drafts.js";
import type { CloudSignInContext, CloudSignInFlow, CloudSignInStep } from "./flow.js";
import {
  CLOUD_SIGN_IN_TEXTS,
  type CloudIdentityRoutesDrafts,
  connectedMessage,
  flowErrorReason,
  registerCloudIdentityRoutes,
} from "./routes.js";
import type { ResolvedCloudSignInSettings } from "./sign-in-settings.js";
import {
  SIMULATED_CLOUD_SIGN_IN_FLOW,
  SimulatedCloudCredentials,
  simulatedCloudIdentityOf,
  simulatedIdentityName,
} from "./simulated-flow.js";
import { CloudIdentityVault } from "./vault.js";

const PUBLIC_URL = "https://rackwalk.test";
const PROVIDER_AUTHORIZE = "https://provider.test/authorize";

const SIM = "sim-lab" as ConnectionId;
const SCRIPTED = "scripted-cloud" as ConnectionId;
const FAILING = "failing-cloud" as ConnectionId;
const THROWING = "throwing-cloud" as ConnectionId;
const SECRETS = "secret-cloud" as ConnectionId;
const NO_FLOW = "read-only" as ConnectionId;
const DEVICE = "device-cloud" as ConnectionId;

const SCRIPTED_DESCRIPTOR: CloudSignInDescriptor = Object.freeze({
  method: "provider",
  displayName: "Scripted sign-in",
});

/** A secret value that must not reach a page, a message, or an Audit_Entry. */
const CLIENT_SECRET_VALUE = "rwSecret-cloud-sign-in-client-secret-Z8q";

// ---------------------------------------------------------------------------------------------
// Scripted flows
// ---------------------------------------------------------------------------------------------

/** The roles that the scripted provider offers. */
const ROLES = Object.freeze([
  { id: "role-operator", label: "Operator" },
  { id: "role-reader", label: "Reader" },
]);

/**
 * A provider sign-in in three steps: `begin` redirects to the provider with the pending identifier
 * as the OAuth `state`; `callback` turns the provider's `code` into a choice of roles, or an
 * `error_description` into a failure; `choose` connects with the chosen role. It records each call
 * with the flow state it received and each revocation.
 */
class ScriptedFlow implements CloudSignInFlow {
  readonly descriptor = SCRIPTED_DESCRIPTOR;
  readonly calls: { step: string; flowState?: unknown; settings?: ResolvedCloudSignInSettings }[] =
    [];
  readonly revoked: unknown[] = [];

  async begin(ctx: CloudSignInContext): Promise<CloudSignInStep> {
    this.calls.push({ step: "begin", settings: ctx.settings });
    const url = new URL(PROVIDER_AUTHORIZE);
    url.searchParams.set("state", ctx.pendingId);
    url.searchParams.set("redirect_uri", ctx.callbackUrl);
    return { kind: "redirect", url: url.href, flowState: { nonce: "nonce-1" } };
  }

  async callback(
    _ctx: CloudSignInContext,
    flowState: unknown,
    query: URLSearchParams,
  ): Promise<CloudSignInStep> {
    this.calls.push({ step: "callback", flowState });
    const error = query.get("error_description");
    if (error !== null) return { kind: "failed", reason: error };
    return {
      kind: "choose",
      choices: ROLES,
      flowState: { ...(flowState as object), code: query.get("code") },
    };
  }

  async choose(
    ctx: CloudSignInContext,
    flowState: unknown,
    choiceId: string,
  ): Promise<CloudSignInStep> {
    this.calls.push({ step: "choose", flowState });
    const role = ROLES.find(({ id }) => id === choiceId)?.label ?? "unknown";
    return {
      kind: "connected",
      identityName: `${role}/${ctx.user.subject}`,
      credentials: new CloudCredentials({ token: `rwSecret-provider-token-${choiceId}` }),
      renewable: false,
    };
  }

  async revoke(credentials: CloudCredentials): Promise<void> {
    this.revoked.push(credentials.reveal());
  }
}

/** A provider that refuses at once, with control characters in a long reason. */
const FAILING_REASON = `Access\u0007 denied\u001b by policy. ${"x".repeat(600)}`;
/** FAILING_REASON as the routes show and record it: no control characters, 500 characters. */
const FAILING_REASON_CLEANED = `Access denied by policy. ${"x".repeat(600)}`.slice(0, 500);
const FAILING_FLOW: CloudSignInFlow = Object.freeze({
  descriptor: SCRIPTED_DESCRIPTOR,
  begin: async (): Promise<CloudSignInStep> => ({ kind: "failed", reason: FAILING_REASON }),
  callback: async (): Promise<CloudSignInStep> => ({ kind: "failed", reason: "unused" }),
});

/** A flow whose provider call throws an error whose message holds a secret. */
const THROWING_FLOW: CloudSignInFlow = Object.freeze({
  descriptor: SCRIPTED_DESCRIPTOR,
  begin: async (): Promise<CloudSignInStep> => {
    throw Object.assign(new Error(`connect failed with ${CLIENT_SECRET_VALUE}`), {
      code: "ECONNRESET",
    });
  },
  callback: async (): Promise<CloudSignInStep> => ({ kind: "failed", reason: "unused" }),
});

const DEVICE_URL = "https://provider.test/device?user_code=WXYZ-1234";
const DEVICE_USER_CODE = "WXYZ-1234";
const DEVICE_INTERVAL_MS = 5_000;

/**
 * A device-grant sign-in (keyless-connections design choice 2): `begin` answers a `device` step
 * that expires `expiresInMs` after it; each `poll` takes the next answer of `answers` (`pending`
 * by default), where `roles` answers a choice of the two roles; `choose` connects.
 */
class DeviceFlow implements CloudSignInFlow {
  readonly descriptor = SCRIPTED_DESCRIPTOR;
  readonly answers: ("pending" | "roles")[] = [];
  polls = 0;
  expiresInMs = 600_000;

  readonly clock: Clock;

  constructor(clock: Clock) {
    this.clock = clock;
  }

  #device(flowState: unknown): CloudSignInStep {
    return {
      kind: "device",
      url: DEVICE_URL,
      userCode: DEVICE_USER_CODE,
      intervalMs: DEVICE_INTERVAL_MS,
      expiresAt: (flowState as { expiresAt: number }).expiresAt,
      flowState,
    };
  }

  async begin(): Promise<CloudSignInStep> {
    return this.#device({
      deviceCode: "device-code-1",
      expiresAt: this.clock.now() + this.expiresInMs,
    });
  }

  async callback(): Promise<CloudSignInStep> {
    return { kind: "failed", reason: "unused" };
  }

  async poll(_ctx: CloudSignInContext, flowState: unknown): Promise<CloudSignInStep> {
    this.polls += 1;
    if (this.answers.shift() === "roles") return { kind: "choose", choices: ROLES, flowState };
    return this.#device(flowState);
  }

  async choose(
    _ctx: CloudSignInContext,
    _flowState: unknown,
    choiceId: string,
  ): Promise<CloudSignInStep> {
    return {
      kind: "connected",
      identityName: `device/${choiceId}`,
      credentials: new CloudCredentials({ token: `rwSecret-device-token-${choiceId}` }),
      renewable: false,
    };
  }
}

// ---------------------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------------------

interface ConnectionEntry {
  readonly connection: CloudConnection;
  readonly flow: CloudSignInFlow | null;
  /** The settings the Inventory_Service holds; absent while it holds none. */
  readonly settings?: ResolvedCloudSignInSettings;
}

function cloudConnection(
  id: ConnectionId,
  name: string,
  cloudSignIn?: CloudConnection["cloudSignIn"],
): CloudConnection {
  return {
    id,
    name,
    adapterType: "simulated",
    credentials: {},
    capabilityRemovals: [],
    excludedResourceTypes: [],
    ...(cloudSignIn === undefined ? {} : { cloudSignIn }),
  };
}

const NO_SETTINGS: ResolvedCloudSignInSettings = Object.freeze({ options: {}, credentials: {} });

interface Harness {
  readonly app: FastifyInstance;
  readonly sessions: TestSessions;
  readonly vault: CloudIdentityVault;
  readonly scripted: ScriptedFlow;
  /** The session messages that each Session's socket received, parsed. */
  readonly messages: Map<string, Record<string, unknown>[]>;
  readonly env: Record<string, string | undefined>;
  readonly device: DeviceFlow;
  readonly devicePoller: DevicePoller;
}

interface HarnessOptions {
  /** The clock and timers of the routes; the system ones by default. */
  readonly time?: Clock & Timers;
  readonly drafts?: CloudIdentityRoutesDrafts;
}

const opened: FastifyInstance[] = [];

afterEach(async () => {
  for (const app of opened.splice(0)) await app.close();
});

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const scripted = new ScriptedFlow();
  const device = new DeviceFlow(options.time ?? SYSTEM_CLOCK);
  const entries = new Map<ConnectionId, ConnectionEntry>([
    [
      SIM,
      {
        connection: cloudConnection(SIM, "Simulated lab"),
        flow: SIMULATED_CLOUD_SIGN_IN_FLOW,
        settings: NO_SETTINGS,
      },
    ],
    [
      SCRIPTED,
      {
        connection: cloudConnection(SCRIPTED, "Scripted cloud"),
        flow: scripted,
        settings: NO_SETTINGS,
      },
    ],
    [
      FAILING,
      {
        connection: cloudConnection(FAILING, "Failing cloud"),
        flow: FAILING_FLOW,
        settings: NO_SETTINGS,
      },
    ],
    [
      THROWING,
      {
        connection: cloudConnection(THROWING, "Throwing cloud"),
        flow: THROWING_FLOW,
        settings: NO_SETTINGS,
      },
    ],
    [
      SECRETS,
      {
        connection: cloudConnection(SECRETS, "Secret cloud", {
          options: { tenant: "ops" },
          credentials: { clientSecret: { env: "RW_TEST_CLOUD_SIGN_IN_SECRET" } },
        }),
        flow: scripted,
      },
    ],
    [NO_FLOW, { connection: cloudConnection(NO_FLOW, "Read-only"), flow: null }],
    [
      DEVICE,
      { connection: cloudConnection(DEVICE, "Device cloud"), flow: device, settings: NO_SETTINGS },
    ],
  ]);
  const env: Record<string, string | undefined> = {};

  const app = Fastify({ logger: false });
  opened.push(app);
  const sessions = await createTestSessions();
  const vault = new CloudIdentityVault({
    clock: SYSTEM_CLOCK,
    timers: SYSTEM_TIMERS,
    connections: () =>
      [...entries.values()].map(({ connection, flow }) => ({
        connectionId: connection.id,
        connectionName: connection.name,
        signIn: flow?.descriptor ?? null,
      })),
    flowFor: (id) => entries.get(id)?.flow ?? undefined,
  });
  const sessionClients = new SessionClients({ hub: { unregister: () => {} } });
  const messages = new Map<string, Record<string, unknown>[]>();
  const originalStart = sessions.start.bind(sessions);
  // Every Session gets one open socket that records the session messages it receives.
  const startWithSocket: TestSessions["start"] = (role, options) => {
    const started = originalStart(role, options);
    const received: Record<string, unknown>[] = [];
    messages.set(started.session.key, received);
    const socket: SessionSocket = {
      readyState: 1,
      bufferedAmount: 0,
      send: (text) => received.push(JSON.parse(text) as Record<string, unknown>),
      close: () => {},
      terminate: () => {},
      once: () => undefined,
    };
    sessionClients.add(started.session.key, socket);
    return started;
  };

  await registerAccessGate(app, {
    sessions: sessions.store,
    audit: sessions.audit,
    publicUrl: PUBLIC_URL,
  });
  const { devicePoller } = await registerCloudIdentityRoutes(app, {
    ...(options.time === undefined ? {} : { clock: options.time, timers: options.time }),
    ...(options.drafts === undefined ? {} : { drafts: options.drafts }),
    connections: {
      connection: (id) => {
        const entry = entries.get(id);
        return entry === undefined
          ? undefined
          : ({ connection: entry.connection } as unknown as ConnectionRuntime);
      },
      cloudSignInFlow: (id) => entries.get(id)?.flow,
      cloudSignInSettings: (id) => entries.get(id)?.settings,
    },
    secrets: new SecretResolver({ env }),
    vault,
    sessionClients,
    audit: sessions.audit,
    publicUrl: PUBLIC_URL,
  });
  await app.ready();
  return {
    app,
    sessions: { ...sessions, start: startWithSocket },
    vault,
    scripted,
    messages,
    env,
    device,
    devicePoller,
  };
}

function startUrl(connectionId: string): string {
  return AUTH_PATHS.cloudSignInStart.replace(":connectionId", encodeURIComponent(connectionId));
}

function disconnectUrl(connectionId: string): string {
  return ACCESS_ROUTES.cloudIdentity.replace(":connectionId", encodeURIComponent(connectionId));
}

function start(h: Harness, session: TestSession, connectionId: string) {
  return h.app.inject({
    method: "GET",
    url: startUrl(connectionId),
    headers: { cookie: session.cookie },
  });
}

function providerCallback(h: Harness, session: TestSession, query: string) {
  return h.app.inject({
    method: "GET",
    url: `${AUTH_PATHS.cloudSignInCallback}?${query}`,
    headers: { cookie: session.cookie },
  });
}

function postChoice(h: Harness, session: TestSession, form: Record<string, string>) {
  return h.app.inject({
    method: "POST",
    url: AUTH_PATHS.cloudSignInChoose,
    headers: {
      cookie: session.cookie,
      origin: PUBLIC_URL,
      "content-type": "application/x-www-form-urlencoded",
    },
    payload: new URLSearchParams(form).toString(),
  });
}

function disconnect(h: Harness, session: TestSession, connectionId: string) {
  return h.app.inject({
    method: "DELETE",
    url: disconnectUrl(connectionId),
    headers: { cookie: session.cookie, origin: PUBLIC_URL },
  });
}

/** The pending identifier that a redirect to the scripted provider carries as `state`. */
function stateOf(response: LightMyRequestResponse): string {
  expect(response.statusCode).toBe(302);
  const location = new URL(String(response.headers.location));
  expect(`${location.origin}${location.pathname}`).toBe(PROVIDER_AUTHORIZE);
  const state = location.searchParams.get("state");
  if (state === null) throw new Error("The redirect carries no state.");
  return state;
}

/** The pending identifier of a choice form page. */
function pendingIdOf(response: LightMyRequestResponse): string {
  const match = /name="pendingId" value="([^"]+)"/.exec(response.body);
  if (match?.[1] === undefined) throw new Error("The page holds no pendingId field.");
  return match[1];
}

interface EntryShape {
  readonly eventType: string;
  readonly action: string;
  readonly outcome: string;
  readonly role: string | null;
  readonly target?: { readonly type: string; readonly id: string; readonly name: string };
  readonly cloudIdentity?: string;
  readonly reason?: string;
}

function entries(h: Harness): EntryShape[] {
  return h.sessions.output.entries as EntryShape[];
}

function messagesOf(h: Harness, session: TestSession): Record<string, unknown>[] {
  return h.messages.get(session.session.key) ?? [];
}

function stateFor(h: Harness, session: TestSession, connectionId: ConnectionId) {
  return h.vault.status(session.session.key).find((status) => status.connectionId === connectionId);
}

/** Connects the scripted Cloud_Identity of a Session with the role `choice`. */
async function connectScripted(
  h: Harness,
  session: TestSession,
  choice = "role-operator",
): Promise<LightMyRequestResponse> {
  const state = stateOf(await start(h, session, SCRIPTED));
  const page = await providerCallback(h, session, `state=${state}&code=code-1`);
  expect(page.statusCode).toBe(200);
  return postChoice(h, session, { pendingId: pendingIdOf(page), choice });
}

// ---------------------------------------------------------------------------------------------
// The simulated flow
// ---------------------------------------------------------------------------------------------

describe("GET /auth/cloud/:connectionId/start with the simulated flow", () => {
  it("connects at once with the simulated name, writes the entry, and pushes the status (Req 3.2, 4.2)", async () => {
    const h = await harness();
    const member = h.sessions.start("Member", { groups: ["rackwalk-users"] });
    const displayName = member.session.identity.displayName;
    const response = await start(h, member, SIM);
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toContain(
      escapeHtml(connectedMessage(simulatedIdentityName(displayName))),
    );

    expect(stateFor(h, member, SIM)).toMatchObject({
      state: "connected",
      identityName: simulatedIdentityName(displayName),
    });
    const credentials = h.vault.credentialsFor(member.session.key, member.session.userId, SIM);
    expect(credentials).toBeInstanceOf(SimulatedCloudCredentials);
    expect(credentials === undefined ? undefined : simulatedCloudIdentityOf(credentials)).toEqual({
      user: member.session.identity,
      groups: ["rackwalk-users"],
    });

    expect(entries(h)).toMatchObject([
      {
        eventType: "cloud-sign-in",
        action: "use-cloud-identity",
        role: "Member",
        target: { type: "cloud-connection", id: SIM, name: "Simulated lab" },
        cloudIdentity: simulatedIdentityName(displayName),
        outcome: "Succeeded",
      },
    ]);
    const received = messagesOf(h, member);
    expect(received.map((message) => message.type)).toStrictEqual([
      "cloud-identities",
      "cloud-sign-in-result",
    ]);
    expect(received[1]).toStrictEqual({
      type: "cloud-sign-in-result",
      connectionId: SIM,
      outcome: "connected",
    });
    const identities = received[0]?.identities as { connectionId: string; state: string }[];
    expect(identities.find(({ connectionId }) => connectionId === SIM)?.state).toBe("connected");
  });

  it("answers the fixed pages for a Cloud_Connection without a flow and an unknown one", async () => {
    const h = await harness();
    const member = h.sessions.start("Member");
    const noFlow = await start(h, member, NO_FLOW);
    expect(noFlow.statusCode).toBe(200);
    expect(noFlow.body).toContain(escapeHtml(CLOUD_SIGN_IN_TEXTS.noFlow));
    const unknown = await start(h, member, "no-such-connection");
    expect(unknown.statusCode).toBe(404);
    expect(unknown.body).toContain(escapeHtml(CLOUD_SIGN_IN_TEXTS.unknownConnection));
    expect(h.vault.status(member.session.key).every(({ state }) => state === "none")).toBe(true);
  });

  it("answers 401 without a Session", async () => {
    const h = await harness();
    const response = await h.app.inject({ method: "GET", url: startUrl(SIM) });
    expect(response.statusCode).toBe(401);
    expect(entries(h)).toStrictEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// A provider flow with a choose step
// ---------------------------------------------------------------------------------------------

describe("a provider Cloud_Sign_In with several roles", () => {
  it("redirects, offers the roles, and connects with the chosen one", async () => {
    const h = await harness();
    const member = h.sessions.start("Member");

    const state = stateOf(await start(h, member, SCRIPTED));
    const page = await providerCallback(h, member, `state=${state}&code=code-1`);
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('value="role-operator"');
    expect(page.body).toContain('value="role-reader"');
    expect(pendingIdOf(page)).toBe(state);
    expect(stateFor(h, member, SCRIPTED)?.state).toBe("none");

    const result = await postChoice(h, member, { pendingId: state, choice: "role-reader" });
    expect(result.statusCode).toBe(200);
    const identityName = `Reader/${member.session.identity.subject}`;
    expect(result.body).toContain(escapeHtml(connectedMessage(identityName)));
    expect(stateFor(h, member, SCRIPTED)).toMatchObject({ state: "connected", identityName });
    expect(
      h.vault.credentialsFor(member.session.key, member.session.userId, SCRIPTED)?.reveal(),
    ).toStrictEqual({ token: "rwSecret-provider-token-role-reader" });

    // Each step got the state the step before it kept.
    expect(h.scripted.calls.map(({ step, flowState }) => [step, flowState])).toStrictEqual([
      ["begin", undefined],
      ["callback", { nonce: "nonce-1" }],
      ["choose", { nonce: "nonce-1", code: "code-1" }],
    ]);
    expect(entries(h)).toMatchObject([
      { eventType: "cloud-sign-in", cloudIdentity: identityName, outcome: "Succeeded" },
    ]);

    // The pending Cloud_Sign_In ended with the connect: a replayed choice finds nothing.
    const replay = await postChoice(h, member, { pendingId: state, choice: "role-operator" });
    expect(replay.statusCode).toBe(400);
    expect(replay.body).toContain(escapeHtml(CLOUD_SIGN_IN_TEXTS.expired));
    expect(stateFor(h, member, SCRIPTED)).toMatchObject({ state: "connected", identityName });
  });

  it("rejects a choice that the step did not offer and connects nothing", async () => {
    const h = await harness();
    const member = h.sessions.start("Member");
    const state = stateOf(await start(h, member, SCRIPTED));
    const page = await providerCallback(h, member, `state=${state}&code=code-1`);
    const response = await postChoice(h, member, {
      pendingId: pendingIdOf(page),
      choice: "role-root",
    });
    expect(response.statusCode).toBe(400);
    expect(response.body).toContain(escapeHtml(CLOUD_SIGN_IN_TEXTS.invalidChoice));
    expect(stateFor(h, member, SCRIPTED)?.state).toBe("none");
    expect(entries(h)).toMatchObject([
      { eventType: "cloud-sign-in-failed", reason: CLOUD_SIGN_IN_TEXTS.invalidChoice },
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// Failed Cloud_Sign_Ins
// ---------------------------------------------------------------------------------------------

describe("a failed Cloud_Sign_In", () => {
  it("leaves the vault unchanged and sends the provider's reason (Req 3.11, 4.2)", async () => {
    const h = await harness();
    const member = h.sessions.start("Member");
    expect((await start(h, member, SIM)).statusCode).toBe(200);
    expect((await connectScripted(h, member)).statusCode).toBe(200);
    const before = h.vault.status(member.session.key);
    const credentialsBefore = h.vault.credentialsFor(
      member.session.key,
      member.session.userId,
      SCRIPTED,
    );
    const messagesBefore = messagesOf(h, member).length;
    const entriesBefore = entries(h).length;

    // A second sign-in of the scripted Cloud_Connection that the provider refuses.
    const state = stateOf(await start(h, member, SCRIPTED));
    const reason = "The user cancelled the sign-in at the provider.";
    const refused = await providerCallback(
      h,
      member,
      `state=${state}&error=access_denied&error_description=${encodeURIComponent(reason)}`,
    );
    expect(refused.statusCode).toBe(200);
    expect(refused.body).toContain(escapeHtml(reason));

    // A provider that refuses at once, with control characters and 600 more characters.
    const failing = await start(h, member, FAILING);
    expect(failing.statusCode).toBe(200);
    const cleaned = FAILING_REASON_CLEANED;
    expect(failing.body).toContain(escapeHtml(cleaned));
    expect(failing.body).not.toContain("\u0007");

    // The Session and every Cloud_Identity stay as they were.
    expect(h.vault.status(member.session.key)).toStrictEqual(before);
    expect(h.vault.credentialsFor(member.session.key, member.session.userId, SCRIPTED)).toBe(
      credentialsBefore,
    );
    expect(h.sessions.store.lookup(member.cookieValue, Date.now())).toBeDefined();
    expect(h.scripted.revoked).toStrictEqual([]);

    expect(messagesOf(h, member).slice(messagesBefore)).toStrictEqual([
      { type: "cloud-sign-in-result", connectionId: SCRIPTED, outcome: "failed", reason },
      { type: "cloud-sign-in-result", connectionId: FAILING, outcome: "failed", reason: cleaned },
    ]);
    expect(entries(h).slice(entriesBefore)).toMatchObject([
      {
        eventType: "cloud-sign-in-failed",
        action: "use-cloud-identity",
        target: { type: "cloud-connection", id: SCRIPTED, name: "Scripted cloud" },
        reason,
      },
      {
        eventType: "cloud-sign-in-failed",
        target: { type: "cloud-connection", id: FAILING, name: "Failing cloud" },
        reason: cleaned,
      },
    ]);
  });

  it("names only the error code of a flow that throws", async () => {
    const h = await harness();
    const member = h.sessions.start("Member");
    const response = await start(h, member, THROWING);
    expect(response.statusCode).toBe(200);
    const reason = flowErrorReason(Object.assign(new Error("x"), { code: "ECONNRESET" }));
    expect(reason).toContain("ECONNRESET");
    expect(response.body).toContain(escapeHtml(reason));
    expect(response.body).not.toContain(CLIENT_SECRET_VALUE);
    expect(h.sessions.output.lines.join("")).not.toContain(CLIENT_SECRET_VALUE);
    expect(entries(h)).toMatchObject([{ eventType: "cloud-sign-in-failed", reason }]);
    expect(stateFor(h, member, THROWING)?.state).toBe("none");
  });
});

// ---------------------------------------------------------------------------------------------
// Cloud_Sign_In secrets
// ---------------------------------------------------------------------------------------------

describe("the secrets of the Cloud_Sign_In settings", () => {
  it("fail the Cloud_Sign_In with a reason that names the Secret_Reference only (Req 3.12)", async () => {
    const h = await harness();
    const member = h.sessions.start("Member");
    const response = await start(h, member, SECRETS);
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("environment variable");
    expect(response.body).toContain("RW_TEST_CLOUD_SIGN_IN_SECRET");
    expect(h.scripted.calls).toStrictEqual([]);
    expect(stateFor(h, member, SECRETS)?.state).toBe("none");
    const [entry] = entries(h);
    expect(entry).toMatchObject({
      eventType: "cloud-sign-in-failed",
      target: { type: "cloud-connection", id: SECRETS },
    });
    expect(entry?.reason).toContain('environment variable "RW_TEST_CLOUD_SIGN_IN_SECRET"');
    expect(messagesOf(h, member)).toMatchObject([
      { type: "cloud-sign-in-result", connectionId: SECRETS, outcome: "failed" },
    ]);
  });

  it("reach the flow resolved and nowhere else", async () => {
    const h = await harness();
    h.env.RW_TEST_CLOUD_SIGN_IN_SECRET = CLIENT_SECRET_VALUE;
    const member = h.sessions.start("Member");
    const response = await start(h, member, SECRETS);
    expect(response.statusCode).toBe(302);
    const settings = h.scripted.calls[0]?.settings;
    expect(settings?.options).toStrictEqual({ tenant: "ops" });
    expect(settings?.credentials.clientSecret?.reveal()).toBe(CLIENT_SECRET_VALUE);
    expect(response.body).not.toContain(CLIENT_SECRET_VALUE);
    expect(String(response.headers.location)).not.toContain(CLIENT_SECRET_VALUE);
  });
});

// ---------------------------------------------------------------------------------------------
// Session scoping
// ---------------------------------------------------------------------------------------------

describe("a callback from another Session", () => {
  it("finds nothing and leaves the pending Cloud_Sign_In to its own Session", async () => {
    const h = await harness();
    const owner = h.sessions.start("Member");
    const other = h.sessions.start("Administrator");
    const state = stateOf(await start(h, owner, SCRIPTED));

    const stolen = await providerCallback(h, other, `state=${state}&code=code-1`);
    expect(stolen.statusCode).toBe(400);
    expect(stolen.body).toContain(escapeHtml(CLOUD_SIGN_IN_TEXTS.expired));
    expect(h.scripted.calls.map(({ step }) => step)).toStrictEqual(["begin"]);
    expect(stateFor(h, other, SCRIPTED)?.state).toBe("none");
    expect(messagesOf(h, other)).toStrictEqual([]);

    // The owner's sign-in goes on.
    const page = await providerCallback(h, owner, `state=${state}&code=code-1`);
    expect(page.statusCode).toBe(200);
    expect(
      (await postChoice(h, owner, { pendingId: pendingIdOf(page), choice: "role-operator" }))
        .statusCode,
    ).toBe(200);
    expect(stateFor(h, owner, SCRIPTED)?.state).toBe("connected");
    expect(h.vault.credentialsFor(other.session.key, other.session.userId, SCRIPTED)).toBe(
      undefined,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// DELETE /api/cloud-identities/:connectionId
// ---------------------------------------------------------------------------------------------

describe("DELETE /api/cloud-identities/:connectionId", () => {
  it("removes and revokes the credentials, writes the entry, and pushes the status (Req 3.6, 4.2)", async () => {
    const h = await harness();
    const member = h.sessions.start("Member");
    expect((await connectScripted(h, member)).statusCode).toBe(200);
    const identityName = `Operator/${member.session.identity.subject}`;
    const messagesBefore = messagesOf(h, member).length;

    const response = await disconnect(h, member, SCRIPTED);
    expect(response.statusCode).toBe(204);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(
      h.vault.credentialsFor(member.session.key, member.session.userId, SCRIPTED),
    ).toBeUndefined();
    expect(stateFor(h, member, SCRIPTED)?.state).toBe("none");
    expect(h.scripted.revoked).toStrictEqual([{ token: "rwSecret-provider-token-role-operator" }]);

    expect(entries(h).at(-1)).toMatchObject({
      eventType: "cloud-identity-disconnected",
      action: "use-cloud-identity",
      role: "Member",
      target: { type: "cloud-connection", id: SCRIPTED, name: "Scripted cloud" },
      cloudIdentity: identityName,
      outcome: "Succeeded",
    });
    const pushed = messagesOf(h, member).slice(messagesBefore);
    expect(pushed.map((message) => message.type)).toStrictEqual(["cloud-identities"]);
    const identities = pushed[0]?.identities as { connectionId: string; state: string }[];
    expect(identities.find(({ connectionId }) => connectionId === SCRIPTED)?.state).toBe("none");

    // A second disconnect finds nothing to remove and records nothing.
    const entriesAfter = entries(h).length;
    expect((await disconnect(h, member, SCRIPTED)).statusCode).toBe(204);
    expect(entries(h)).toHaveLength(entriesAfter);
  });

  it("answers 404 for an unknown Cloud_Connection and 403 from another origin", async () => {
    const h = await harness();
    const member = h.sessions.start("Member");
    expect((await start(h, member, SIM)).statusCode).toBe(200);
    expect((await disconnect(h, member, "no-such-connection")).statusCode).toBe(404);
    const crossOrigin = await h.app.inject({
      method: "DELETE",
      url: disconnectUrl(SIM),
      headers: { cookie: member.cookie, origin: "https://evil.example" },
    });
    expect(crossOrigin.statusCode).toBe(403);
    expect(stateFor(h, member, SIM)?.state).toBe("connected");
  });
});

// ---------------------------------------------------------------------------------------------
// The device step and drafts (keyless-connections task 12.2; design choices 2 and 5)
// ---------------------------------------------------------------------------------------------

/** Lets settled promises be handled. */
async function flush(): Promise<void> {
  for (let round = 0; round < 5; round += 1) {
    await new Promise<void>((done) => setImmediate(done));
  }
}

function progressOf(h: Harness, session: TestSession): Record<string, unknown>[] {
  return messagesOf(h, session).filter(({ type }) => type === "cloud-sign-in-progress");
}

describe("a Cloud_Sign_In with a device step", () => {
  it("answers a 302 to the verification URL and sends the user code to the Session's sockets", async () => {
    const time = new FakeTime(Date.now());
    const h = await harness({ time });
    const member = h.sessions.start("Member");
    const response = await start(h, member, DEVICE);
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe(DEVICE_URL);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(messagesOf(h, member)).toStrictEqual([
      {
        type: "cloud-sign-in-progress",
        connectionId: DEVICE,
        stage: "approve",
        userCode: DEVICE_USER_CODE,
        expiresAt: time.now() + 600_000,
      },
    ]);
    expect(h.devicePoller.size).toBe(1);
    expect(entries(h)).toStrictEqual([]);
  });

  it("offers a polled choice in the opener and answers a JSON choice with 204", async () => {
    const time = new FakeTime(Date.now());
    const h = await harness({ time });
    const member = h.sessions.start("Member");
    h.device.answers.push("roles");
    expect((await start(h, member, DEVICE)).statusCode).toBe(302);
    time.advance(DEVICE_INTERVAL_MS);
    await flush();
    const choice = progressOf(h, member).find(({ stage }) => stage === "choose");
    expect(choice).toStrictEqual({
      type: "cloud-sign-in-progress",
      connectionId: DEVICE,
      stage: "choose",
      pendingId: expect.any(String),
      choices: ROLES,
    });
    expect(h.devicePoller.size).toBe(0);

    const chosen = await h.app.inject({
      method: "POST",
      url: AUTH_PATHS.cloudSignInChoose,
      headers: {
        cookie: member.cookie,
        origin: PUBLIC_URL,
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
      },
      payload: new URLSearchParams({
        pendingId: String(choice?.pendingId),
        choice: "role-reader",
      }).toString(),
    });
    expect(chosen.statusCode).toBe(204);
    expect(chosen.body).toBe("");
    expect(messagesOf(h, member).at(-1)).toStrictEqual({
      type: "cloud-sign-in-result",
      connectionId: DEVICE,
      outcome: "connected",
    });
    expect(stateFor(h, member, DEVICE)).toMatchObject({
      state: "connected",
      identityName: "device/role-reader",
    });
    expect(entries(h)).toMatchObject([
      { eventType: "cloud-sign-in", cloudIdentity: "device/role-reader", outcome: "Succeeded" },
    ]);
  });

  it("stops polling once the pending Cloud_Sign_In expires", async () => {
    const time = new FakeTime(Date.now());
    const h = await harness({ time });
    const member = h.sessions.start("Member");
    // The approval expires after 12 seconds: polls at 5 and 10 seconds, none after.
    h.device.expiresInMs = 12_000;
    expect((await start(h, member, DEVICE)).statusCode).toBe(302);
    for (let step = 0; step < 6; step += 1) {
      time.advance(DEVICE_INTERVAL_MS);
      await flush();
    }
    expect(h.device.polls).toBe(2);
    expect(h.devicePoller.size).toBe(0);
    expect(stateFor(h, member, DEVICE)?.state).toBe("none");
  });
});

describe("GET /auth/cloud/drafts/:draftId/start", () => {
  it("runs the flow for the Session's own draft and refuses another Session's draft", async () => {
    const time = new FakeTime(Date.now());
    const store = new ConnectionDraftStore({ clock: time, timers: time, flowFor: () => undefined });
    // The drafts' flow is the harness's scripted flow, known once the harness exists.
    let draftFlow: CloudSignInFlow | undefined;
    const h = await harness({ time, drafts: { store, flowFor: () => draftFlow } });
    draftFlow = h.scripted;
    const owner = h.sessions.start("Administrator");
    const other = h.sessions.start("Administrator");
    const draft = store.open(owner.session.key, {
      connectionId: "draft-connection" as ConnectionId,
      connectionKind: "quick-connect",
      adapterType: "azure",
      name: "New subscription",
    });
    const url = AUTH_PATHS.cloudSignInDraftStart.replace(":draftId", draft.draftId);

    const refused = await h.app.inject({ method: "GET", url, headers: { cookie: other.cookie } });
    expect(refused.statusCode).toBe(404);
    expect(refused.body).toContain(escapeHtml(CLOUD_SIGN_IN_TEXTS.unknownDraft));
    expect(h.scripted.calls).toStrictEqual([]);
    expect(messagesOf(h, other)).toStrictEqual([]);

    const accepted = await h.app.inject({ method: "GET", url, headers: { cookie: owner.cookie } });
    expect(stateOf(accepted)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(h.scripted.calls.map(({ step }) => step)).toStrictEqual(["begin"]);
  });
});
