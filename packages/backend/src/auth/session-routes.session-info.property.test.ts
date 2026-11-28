// Feature: access-and-audit, Property 11: Cloud_Identity status and SessionInfo carry no
// credential.
// For all vault states and Sessions, every `CloudIdentityStatus` and every `SessionInfo` the
// Rackwalk_Backend builds holds only the scalar fields and the Cloud_Sign_In descriptor that their
// types declare, and no `CloudCredentials`, Secret_Reference, or ID token value; in particular the
// status carries at most the Cloud_Identity name that the provider reports.
//
// **Validates: Requirements 3.4, 3.9**
//
// Each generated scenario starts a real Session in a real SessionStore (with Identity_Provider
// groups and an ID token that hold known secret values) and fills a real CloudIdentityVault for
// that Session: per Cloud_Connection no Cloud_Identity, a connected one, one that expired on the
// fake clock, or one that was disconnected, each with CloudCredentials whose revealed value holds
// known secrets, the User, and the groups. The SessionInfo is then built twice:
//
// - by the pure `buildSessionInfo`, from the Session and the vault's status, both at times with
//   smuggled extra properties (the cookie value, the Session key, the ID token text, the groups,
//   CloudCredentials, Secret_References, and secret strings), as a caller that spread a record
//   would pass them;
// - by `GET /api/session` through Fastify's `inject`, with `registerSessionRoutes` over the real
//   vault and a stub `request.session`, so the serialized response is what a Rackwalk_Client gets.
//
// Each result is checked as JSON text and as a parsed value. The text holds no known secret value,
// no smuggled Secret_Reference name, no `secretRef` key, no `[redacted]` marker (which a
// CloudCredentials or SecretText that reached it would print), no revealed credential string, no
// ID token, no Identity_Provider group, no Session cookie value, and no Session key. The value holds
// exactly the fields that `SessionInfo` and `CloudIdentityStatus` declare, each a scalar except
// the Cloud_Sign_In descriptor and the settings, and each status carries the Cloud_Identity name
// that the provider reported exactly when the vault holds a connected or expired record for it.
import {
  ACCESS_ROUTES,
  type CloudIdentityStatus,
  type CloudSignInDescriptor,
  type ConnectionId,
  DEFAULT_SETTINGS,
  permittedActions,
  type RackwalkSettings,
  type Role,
  type SessionInfo,
} from "@rackwalk/contract";
import fc from "fast-check";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { arbRole, arbSessionLimits, type SessionLimits } from "../../test/support/arb/access.js";
import {
  KNOWN_SECRET_VALUES,
  KNOWN_SECRETS,
  SMUGGLED_SECRET_REFERENCE_NAMES,
  SMUGGLED_SECRET_REFERENCES,
} from "../../test/support/arb/audit-events.js";
import { FakeTime } from "../../test/support/fake-runtime.js";
import type { AuditEntryId } from "../audit/audit-entry.js";
import { REDACTED, SecretText } from "../config/secrets.js";
import type { Storage } from "../storage/storage.js";
import { CloudCredentials } from "./cloud-identity/credentials.js";
import { CloudIdentityVault, type VaultConnectionInfo } from "./cloud-identity/vault.js";
import { buildSessionInfo, registerSessionRoutes } from "./session-routes.js";
import { type Session, SessionStore } from "./session-store.js";

// ---------------------------------------------------------------------------------------------
// Pools
// ---------------------------------------------------------------------------------------------

/** Identity_Provider groups; distinctive, so a response that holds one leaked it. */
const GROUP_MARKERS: readonly string[] = Object.freeze([
  "rwKnownGroup-rackwalk-admins-Q7mX",
  "rwKnownGroup-rackwalk-users-T2pL",
  "rwKnownGroup-ops-cloud-platform-W9kD",
  "/realms/ops/groups/rwKnownGroup-nested-H4sZ",
]);

const DISPLAY_NAMES: readonly string[] = Object.freeze([
  "Ana Ruiz",
  "Bo Chen",
  "Łukasz Żółć",
  'O\'Brien <script>"x"</script>',
  "",
]);

const CONNECTION_NAMES: readonly string[] = Object.freeze([
  "AWS production",
  "Azure dev",
  "Simulated lab",
  'Cloud "quoted" & <tagged>',
]);

/** Cloud_Identity names as providers report them. */
const IDENTITY_NAMES: readonly string[] = Object.freeze([
  "AWSReservedSSO_Operator/ana.ruiz",
  "ana.ruiz@example.com",
  "Simulated identity of Ana Ruiz",
  "Simulated identity of Bo Chen",
]);

const SIGN_IN_DESCRIPTORS: readonly (CloudSignInDescriptor | null)[] = Object.freeze([
  { method: "simulated", displayName: "Simulated sign-in" },
  { method: "provider", displayName: "AWS IAM Identity Center" },
  { method: "provider", displayName: "Microsoft Entra ID" },
  null,
]);

const T0 = Date.UTC(2026, 10, 28, 9, 0, 0);

/** The time after which a Cloud_Identity of the `expired` plan has expired. */
const EXPIRY_SPAN_MS = 1_000;

// ---------------------------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------------------------

/** What the vault holds for one Cloud_Connection at the end of a scenario. */
type ConnectionPlan = "none" | "connected" | "expired" | "disconnected" | "reconnected";

interface ConnectionScenario {
  readonly name: string;
  readonly signIn: CloudSignInDescriptor | null;
  readonly plan: ConnectionPlan;
  readonly identityName: string;
}

interface Scenario {
  readonly role: Role;
  readonly displayName: string;
  readonly groups: readonly string[];
  readonly limits: SessionLimits;
  readonly connections: readonly ConnectionScenario[];
  /** `null`: no stored settings; otherwise stored settings with or without smuggled extras. */
  readonly settings: null | { readonly smuggle: boolean; readonly layers: Record<string, boolean> };
  /** Whether the Session and the statuses carry smuggled extra properties. */
  readonly smuggle: boolean;
}

const arbConnectionScenario: fc.Arbitrary<ConnectionScenario> = fc.record({
  name: fc.constantFrom(...CONNECTION_NAMES),
  signIn: fc.constantFrom(...SIGN_IN_DESCRIPTORS),
  plan: fc.constantFrom<ConnectionPlan>(
    "none",
    "connected",
    "expired",
    "disconnected",
    "reconnected",
  ),
  identityName: fc.constantFrom(...IDENTITY_NAMES),
});

const arbScenario: fc.Arbitrary<Scenario> = fc.record({
  role: arbRole,
  displayName: fc.constantFrom(...DISPLAY_NAMES),
  groups: fc.subarray([...GROUP_MARKERS]),
  limits: arbSessionLimits,
  connections: fc.array(arbConnectionScenario, { maxLength: 5 }),
  settings: fc.option(
    fc.record({
      smuggle: fc.boolean(),
      layers: fc.dictionary(fc.constantFrom("compute", "network", "generic"), fc.boolean()),
    }),
    { nil: null },
  ),
  smuggle: fc.boolean(),
});

/** Everything that one scenario built, and the values that must not reach a client. */
interface Built {
  readonly session: Session;
  readonly vault: CloudIdentityVault;
  readonly infos: readonly VaultConnectionInfo[];
  /** The status the vault must report per Cloud_Connection: the state and the provider's name. */
  readonly expected: ReadonlyMap<
    ConnectionId,
    { readonly state: CloudIdentityStatus["state"]; readonly identityName?: string }
  >;
  readonly storedSettings: RackwalkSettings | null;
  readonly forbidden: readonly string[];
  readonly scenario: Scenario;
}

/** The revealed value of a Cloud_Identity's credentials: known secrets, the User, the groups. */
function credentialValue(index: number, groups: readonly string[], displayName: string) {
  return {
    accessKeyId: `ASIArwKnownAccessKeyId${index}X`,
    secretAccessKey: `${KNOWN_SECRETS.awsSecretAccessKey}-${index}`,
    sessionToken: `${KNOWN_SECRETS.awsSessionToken}-${index}`,
    accessToken: `${KNOWN_SECRETS.azureAccessToken}-${index}`,
    refreshToken: `rwKnownSecret-refresh-token-${index}-Vn5c`,
    user: { displayName },
    groups: [...groups],
  };
}

/** Every string inside a JSON value. */
function stringsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsOf);
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(stringsOf);
  return [];
}

async function build(scenario: Scenario): Promise<Built> {
  const time = new FakeTime(T0);
  const store = new SessionStore({
    limits: scenario.limits,
    clock: time,
    timers: time,
    audit: { write: async () => ({ ok: true, id: "audit-entry" as AuditEntryId }) },
    cloudIdentities: { endSession: async () => {} },
    sockets: { closeAll: () => {} },
  });
  const idTokenText = `${KNOWN_SECRETS.idToken}.${scenario.role}`;
  const { cookieValue, session } = store.start({
    identity: {
      issuer: "https://login.example.com/realms/ops",
      subject: "8d1f",
      displayName: scenario.displayName,
    },
    groups: scenario.groups,
    role: scenario.role,
    idToken: new SecretText(idTokenText),
    ip: "10.2.0.17",
    now: time.now(),
  });

  const infos: VaultConnectionInfo[] = scenario.connections.map((connection, index) => ({
    connectionId: `conn-${index}` as ConnectionId,
    connectionName: connection.name,
    signIn: connection.signIn,
  }));
  const vault = new CloudIdentityVault({
    clock: time,
    timers: time,
    connections: () => infos,
    flowFor: () => undefined,
  });

  const revealed: string[] = [];
  let issued = 0;
  const credentials = () => {
    const value = credentialValue(issued++, scenario.groups, scenario.displayName);
    revealed.push(...stringsOf(value).filter((text) => text !== scenario.displayName));
    return new CloudCredentials(value);
  };
  const connect = (connectionId: ConnectionId, identityName: string, expires: boolean) =>
    vault.connect(
      session.key,
      session.userId,
      connectionId,
      {
        kind: "connected",
        identityName,
        credentials: credentials(),
        renewable: false,
        ...(expires ? { expiresAt: time.now() + EXPIRY_SPAN_MS } : {}),
      },
      time.now(),
    );

  const expected = new Map<
    ConnectionId,
    { state: CloudIdentityStatus["state"]; identityName?: string }
  >();
  for (const [index, connection] of scenario.connections.entries()) {
    const info = infos[index];
    if (info === undefined) throw new Error("missing connection info");
    const id = info.connectionId;
    switch (connection.plan) {
      case "none":
        expected.set(id, { state: "none" });
        break;
      case "connected":
        connect(id, connection.identityName, false);
        expected.set(id, { state: "connected", identityName: connection.identityName });
        break;
      case "expired":
        connect(id, connection.identityName, true);
        expected.set(id, { state: "expired", identityName: connection.identityName });
        break;
      case "disconnected":
        connect(id, connection.identityName, false);
        await vault.disconnect(session.key, id);
        expected.set(id, { state: "none" });
        break;
      case "reconnected":
        connect(id, "rwStale-identity-name-before-reconnect", true);
        connect(id, connection.identityName, false);
        expected.set(id, { state: "connected", identityName: connection.identityName });
        break;
    }
  }
  // Expire every Cloud_Identity of the `expired` plan on the fake clock (Req 3.8).
  time.advance(EXPIRY_SPAN_MS + 1);

  let storedSettings: RackwalkSettings | null = null;
  if (scenario.settings !== null) {
    storedSettings = { ...DEFAULT_SETTINGS, viewLayersOn: { ...scenario.settings.layers } };
    if (scenario.settings.smuggle) {
      storedSettings = Object.assign(storedSettings, {
        apiToken: KNOWN_SECRETS.awsSessionToken,
        secretRef: SMUGGLED_SECRET_REFERENCES[0],
        credentials: credentials(),
      });
    }
  }

  const forbidden = [
    ...KNOWN_SECRET_VALUES,
    ...SMUGGLED_SECRET_REFERENCE_NAMES,
    "secretRef",
    REDACTED,
    "rwStale-identity-name-before-reconnect",
    idTokenText,
    cookieValue,
    session.key,
    ...scenario.groups,
    ...revealed,
  ];

  return {
    session: scenario.smuggle ? smuggledSession(session, cookieValue, idTokenText) : session,
    vault,
    infos,
    expected,
    storedSettings,
    forbidden,
    scenario,
  };
}

/** The Session with extra properties that a caller who spread records would add. */
function smuggledSession(session: Session, cookieValue: string, idTokenText: string): Session {
  return Object.assign({}, session, {
    cookieValue,
    sessionKey: session.key,
    idTokenText,
    groupsCopy: [...session.groups],
    credentials: new CloudCredentials({ secret: KNOWN_SECRETS.awsSecretAccessKey }),
    secretRef: SMUGGLED_SECRET_REFERENCES[1],
    clientSecret: KNOWN_SECRETS.oidcClientSecret,
    pkceVerifier: KNOWN_SECRETS.pkceVerifier,
  });
}

/** A status with extra properties: credentials, tokens, and Secret_References. */
function smuggledStatus(status: CloudIdentityStatus): CloudIdentityStatus {
  const signIn =
    status.signIn === null
      ? null
      : Object.assign({}, status.signIn, {
          clientSecret: KNOWN_SECRETS.cloudSignInSecret,
          secretRef: SMUGGLED_SECRET_REFERENCES[0],
        });
  return Object.assign({}, status, {
    signIn,
    credentials: new CloudCredentials({ token: KNOWN_SECRETS.azureAccessToken }),
    accessToken: KNOWN_SECRETS.azureAccessToken,
    secretRef: SMUGGLED_SECRET_REFERENCES[1],
    ...(status.state === "none" ? { identityName: KNOWN_SECRETS.awsSessionToken } : {}),
  });
}

function statusesFor(built: Built): CloudIdentityStatus[] {
  const statuses = built.vault.status(built.session.key);
  return built.scenario.smuggle ? statuses.map(smuggledStatus) : statuses;
}

// ---------------------------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------------------------

const SESSION_INFO_KEYS = [
  "cloudIdentities",
  "permittedActions",
  "role",
  "sessionIdleTimeout",
  "sessionTag",
  "settings",
  "user",
];
const STATUS_KEYS = new Set(["connectionId", "connectionName", "signIn", "state", "identityName"]);
const SETTINGS_KEYS = Object.keys(DEFAULT_SETTINGS).sort();

function isScalar(value: unknown): boolean {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

/** The forbidden fragments that `text` holds; empty where it holds none. */
function leaksIn(text: string, forbidden: readonly string[]): string[] {
  return forbidden.filter((fragment) => fragment.length > 0 && text.includes(fragment));
}

function checkStatus(status: unknown, built: Built, index: number): void {
  expect(typeof status === "object" && status !== null).toBe(true);
  const record = status as Record<string, unknown>;
  for (const key of Object.keys(record)) expect(STATUS_KEYS.has(key)).toBe(true);
  for (const [key, value] of Object.entries(record)) {
    if (key !== "signIn") expect(isScalar(value)).toBe(true);
  }

  const info = built.infos[index];
  const expected = info === undefined ? undefined : built.expected.get(info.connectionId);
  expect(info).toBeDefined();
  expect(expected).toBeDefined();
  if (info === undefined || expected === undefined) return;
  expect(record.connectionId).toBe(info.connectionId);
  expect(record.connectionName).toBe(info.connectionName);

  // The Cloud_Sign_In descriptor: `null`, or exactly its two declared scalar fields.
  if (info.signIn === null) {
    expect(record.signIn).toBeNull();
  } else {
    expect(record.signIn).toStrictEqual({
      method: info.signIn.method,
      displayName: info.signIn.displayName,
    });
  }

  // At most the Cloud_Identity name that the provider reported (Req 3.9).
  expect(record.state).toBe(expected.state);
  if (expected.identityName === undefined) {
    expect("identityName" in record).toBe(false);
  } else {
    expect(record.identityName).toBe(expected.identityName);
  }
}

function checkSessionInfo(text: string, built: Built): void {
  expect(leaksIn(text, built.forbidden)).toStrictEqual([]);

  const info = JSON.parse(text) as Record<string, unknown>;
  expect(Object.keys(info).sort()).toStrictEqual(SESSION_INFO_KEYS);
  expect(info.user).toStrictEqual({ displayName: built.session.identity.displayName });
  expect(info.role).toBe(built.session.role);
  expect(info.permittedActions).toStrictEqual(permittedActions(built.session.role));
  expect(info.sessionIdleTimeout).toBe(built.scenario.limits.idleTimeout);
  expect(info.sessionTag).toBe(built.session.tag);

  const statuses = info.cloudIdentities;
  expect(Array.isArray(statuses)).toBe(true);
  if (!Array.isArray(statuses)) return;
  expect(statuses).toHaveLength(built.infos.length);
  for (const [index, status] of statuses.entries()) checkStatus(status, built, index);

  if (built.storedSettings === null) {
    expect(info.settings).toBeNull();
  } else {
    const settings = info.settings as Record<string, unknown>;
    expect(Object.keys(settings).sort()).toStrictEqual(SETTINGS_KEYS);
    expect(settings.viewLayersOn).toStrictEqual(built.storedSettings.viewLayersOn);
    for (const [key, value] of Object.entries(settings)) {
      if (key !== "viewLayersOn") expect(isScalar(value)).toBe(true);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// The route under test
// ---------------------------------------------------------------------------------------------

/** The scenario that the next `GET /api/session` answers from. */
let current: Built | undefined;
let app: FastifyInstance;

function currentBuilt(): Built {
  if (current === undefined) throw new Error("no scenario");
  return current;
}

beforeAll(async () => {
  app = Fastify({ logger: false });
  app.decorateRequest("session", undefined);
  app.addHook("onRequest", async (request) => {
    request.session = currentBuilt().session;
  });
  const storage: Pick<Storage, "loadSettings" | "saveSettings"> = {
    loadSettings: () => {
      const settings = currentBuilt().storedSettings;
      return settings === null ? { found: false } : { found: true, settings };
    },
    saveSettings: () => {},
  };
  registerSessionRoutes(app, {
    sessions: {
      recordActivity: () => true,
      get limits() {
        return currentBuilt().scenario.limits;
      },
    },
    cloudIdentities: { status: () => statusesFor(currentBuilt()) },
    storage,
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

// ---------------------------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------------------------

describe("Feature: access-and-audit, Property 11: Cloud_Identity status and SessionInfo carry no credential", () => {
  it("buildSessionInfo copies only the declared fields and leaks no credential, group, token, or Session key", async () => {
    await fc.assert(
      fc.asyncProperty(arbScenario, async (scenario) => {
        const built = await build(scenario);
        const info: SessionInfo = buildSessionInfo(built.session, {
          cloudIdentities: statusesFor(built),
          settings: built.storedSettings,
          sessionIdleTimeout: scenario.limits.idleTimeout,
        });
        checkSessionInfo(JSON.stringify(info), built);
      }),
      { numRuns: 200 },
    );
  });

  it("GET /api/session sends only the declared fields and no credential, group, token, or Session key", async () => {
    await fc.assert(
      fc.asyncProperty(arbScenario, async (scenario) => {
        current = await build(scenario);
        const response = await app.inject({ method: "GET", url: ACCESS_ROUTES.session });
        expect(response.statusCode).toBe(200);
        checkSessionInfo(response.body, current);
      }),
      { numRuns: 100 },
    );
  });

  it("generates every Cloud_Identity state, smuggled extras, groups, and stored settings", async () => {
    const samples = fc.sample(arbScenario, { numRuns: 300, seed: 11_011 });
    const states = new Set<string>();
    let smuggled = 0;
    let withGroups = 0;
    let withSettings = 0;
    for (const scenario of samples) {
      const built = await build(scenario);
      for (const status of built.vault.status(built.session.key)) states.add(status.state);
      if (scenario.smuggle) smuggled += 1;
      if (scenario.groups.length > 0) withGroups += 1;
      if (scenario.settings !== null) withSettings += 1;
    }
    expect([...states].sort()).toStrictEqual(["connected", "expired", "none"]);
    expect(smuggled).toBeGreaterThan(50);
    expect(withGroups).toBeGreaterThan(50);
    expect(withSettings).toBeGreaterThan(50);
  });
});
