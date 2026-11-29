// A whole backend behind the access gate, with Users signed in through the real sign-in routes
// (access-and-audit tasks.md, task 9.2). The backend-level tests and the benchmarks use it, so the
// hall-model and hall-view checks keep running against a backend whose every route needs a
// Session.
//
// `createSignedInBackend(config, modules, clock, options)` runs `createBackend` with the test
// options that no Backend_Configuration can set: `plainHttpForTests`, a FakeIdentityProvider in
// place of the OpenIdClient (so the client secret is not resolved and `env` may be empty), and a
// MemoryAuditOutput in place of the configured audit output. The configuration gets the test
// `access` and `audit` sections where it gives none of its own (`withAccessAndAudit`). A startup
// fault throws with the secret-free `startupFaultReport`; a test of startup faults calls
// `createBackend` itself. A `listen.port` of 0 becomes a free port that `fetch` accepts
// (`fetchable-port.ts`), because the system can pick a port that `fetch` refuses.
//
// `signIn(role)` on the started backend signs a new User in as a browser would, through the gate:
// `GET /auth/sign-in`, which answers a 302 to the fake issuer and sets the sign-in cookie, then
// `GET /auth/callback` with the fake code, the `state` of that redirect, and the sign-in cookie,
// which answers a 303 and sets the Session cookie. The User's groups are the group that
// `TEST_ACCESS_CONFIG.roleGroups` maps to the Role, so the backend's own Role assignment gives
// the Role. It returns the `cookie` header and the `Origin` header that the access gate expects of
// state-changing requests and State_Sync upgrades (design choice 4): the origin of
// `server.publicUrl`, or `PLAIN_HTTP_TEST_PUBLIC_URL` where the configuration names none.
//
// The FakeIdentityProvider answers every callback with the User it was last told to sign in, so
// the sign-ins of one provider run one after the other.
import type { ExtensionModule, Role } from "@rackwalk/contract";
import type { Clock } from "../../src/adapters/runtime.js";
import { SESSION_COOKIE_NAME } from "../../src/auth/gate.js";
import type { UserIdentity } from "../../src/auth/session-store.js";
import { SIGN_IN_COOKIE_NAME } from "../../src/auth/sign-in-routes.js";
import {
  type Backend,
  type BackendAddress,
  type CreateBackendOptions,
  createBackend,
  PLAIN_HTTP_TEST_PUBLIC_URL,
} from "../../src/backend.js";
import { startupFaultReport } from "../../src/config/validate-config.js";
import { TEST_ACCESS_CONFIG, withAccessAndAudit } from "./access-config.js";
import { callbackQuery, FakeIdentityProvider, type FakeUser } from "./fake-identity-provider.js";
import { fetchablePort } from "./fetchable-port.js";
import { MemoryAuditOutput } from "./memory-audit-output.js";

/** The options of `createBackend` that the helper sets itself. */
type OwnOptions = "plainHttpForTests" | "identityProvider" | "auditOutput";

export type SignedInBackendOptions = Omit<CreateBackendOptions, OwnOptions>;

/** A User signed in through the sign-in routes. */
export interface SignedInUser {
  readonly role: Role;
  readonly identity: UserIdentity;
  /** The Session cookie value itself, for a browser context's cookie jar. */
  readonly cookieValue: string;
  /** The `cookie` header value, `__Host-rackwalk-session=<value>`. */
  readonly cookie: string;
  /** The origin that the access gate expects in the `Origin` header. */
  readonly origin: string;
  /** The `cookie` and `origin` headers, for a request or a `ws` socket. */
  readonly headers: { readonly cookie: string; readonly origin: string };
}

export interface SignInOptions {
  /** The User that the fake Identity_Provider signs in; a new User of the Role by default. */
  readonly user?: FakeUser;
}

export interface SignedInBackend {
  readonly backend: Backend;
  readonly identityProvider: FakeIdentityProvider;
  /** The opened audit output of the backend, which records every Audit_Entry line. */
  readonly auditOutput: MemoryAuditOutput;
  /** The origin that the access gate expects in the `Origin` header. */
  readonly origin: string;
  /** Starts the backend (`backend.start()`, which a second call shares). */
  start(): Promise<BackendAddress>;
  /** Signs a User of `role` in through the sign-in routes; the backend must listen. */
  signIn(role: Role, options?: SignInOptions): Promise<SignedInUser>;
}

/** The target of a sign-in: the base URL of the routes and the origin the gate expects. */
export interface SignInTarget {
  readonly url: string;
  readonly origin: string;
}

/** The origin that the access gate of `backend` expects (design choice 4). */
export function expectedOriginOf(backend: Backend): string {
  return new URL(backend.config.parsed.server.publicUrl ?? PLAIN_HTTP_TEST_PUBLIC_URL).origin;
}

/**
 * Creates the backend with the fake Identity_Provider and the in-memory audit output, without
 * starting it (file header). Throws on a startup fault.
 */
export async function createSignedInBackend(
  config: unknown,
  modules: readonly ExtensionModule[],
  clock: Clock,
  options: SignedInBackendOptions = {},
): Promise<SignedInBackend> {
  const identityProvider = new FakeIdentityProvider();
  const auditOutput = new MemoryAuditOutput();
  // Port 0 becomes a free port that `fetch` accepts (`fetchable-port.ts`).
  const listen =
    options.listen?.port === 0
      ? { ...options.listen, port: await fetchablePort(options.listen.host ?? "127.0.0.1") }
      : options.listen;
  const result = await createBackend(withAccessAndAudit(config), modules, clock, {
    ...options,
    ...(listen === undefined ? {} : { listen }),
    plainHttpForTests: true,
    identityProvider,
    auditOutput,
  });
  if (!result.ok) {
    throw new Error(`expected the backend to start:\n${startupFaultReport(result.faults)}`);
  }
  const { backend } = result;
  const origin = expectedOriginOf(backend);
  return {
    backend,
    identityProvider,
    auditOutput,
    origin,
    start: () => backend.start(),
    async signIn(role, signInOptions = {}) {
      if (!backend.server.server.listening) {
        throw new Error("start the backend before signing in");
      }
      // The backend listens, so `start` resolves with its address at once.
      const { url } = await backend.start();
      return signIn({ url, origin }, identityProvider, role, signInOptions);
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Signing in
// ---------------------------------------------------------------------------------------------

let userCounter = 0;

/** A new User whose groups map to `role` in `TEST_ACCESS_CONFIG.roleGroups`. */
export function newTestUser(role: Role): FakeUser {
  userCounter += 1;
  const [group] = TEST_ACCESS_CONFIG.roleGroups[role];
  return {
    subject: `${role.toLowerCase()}-${userCounter}`,
    displayName: `Test ${role} ${userCounter}`,
    groups: [group],
  };
}

/** The sign-ins in flight per provider, so that each runs after the one before it. */
const queues = new WeakMap<FakeIdentityProvider, Promise<unknown>>();

/** The value of the cookie `name` among the `set-cookie` headers of a response. */
function setCookieValue(response: Response, name: string): string | undefined {
  for (const header of response.headers.getSetCookie()) {
    const [pair] = header.split(";");
    const at = pair?.indexOf("=") ?? -1;
    if (pair !== undefined && at > 0 && pair.slice(0, at).trim() === name) {
      const value = pair.slice(at + 1).trim();
      if (value.length > 0) return value;
    }
  }
  return undefined;
}

async function expectStatus(response: Response, status: number, step: string): Promise<void> {
  if (response.status !== status) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `${step} answered ${response.status}, expected ${status}: ${body.slice(0, 500)}`,
    );
  }
}

async function signInNow(
  target: SignInTarget,
  identityProvider: FakeIdentityProvider,
  role: Role,
  user: FakeUser,
): Promise<SignedInUser> {
  identityProvider.signInAs(user);
  const start = await fetch(`${target.url}/auth/sign-in?returnTo=%2F`, { redirect: "manual" });
  await expectStatus(start, 302, "GET /auth/sign-in");
  const location = start.headers.get("location");
  const state = setCookieValue(start, SIGN_IN_COOKIE_NAME);
  if (location === null || state === undefined) {
    throw new Error("GET /auth/sign-in set no redirect or no sign-in cookie");
  }

  const callback = await fetch(`${target.url}/auth/callback?${callbackQuery(location)}`, {
    redirect: "manual",
    headers: { cookie: `${SIGN_IN_COOKIE_NAME}=${state}` },
  });
  await expectStatus(callback, 303, "GET /auth/callback");
  const cookieValue = setCookieValue(callback, SESSION_COOKIE_NAME);
  if (cookieValue === undefined) {
    throw new Error("GET /auth/callback set no Session cookie");
  }
  const cookie = `${SESSION_COOKIE_NAME}=${cookieValue}`;
  return {
    role,
    identity: FakeIdentityProvider.identityOf(user),
    cookieValue,
    cookie,
    origin: target.origin,
    headers: { cookie, origin: target.origin },
  };
}

/**
 * Signs a User of `role` in at the backend of `target` through the sign-in routes and the fake
 * Identity_Provider that the backend uses (file header).
 */
export function signIn(
  target: SignInTarget,
  identityProvider: FakeIdentityProvider,
  role: Role,
  options: SignInOptions = {},
): Promise<SignedInUser> {
  const user = options.user ?? newTestUser(role);
  const before = queues.get(identityProvider) ?? Promise.resolve();
  const next = before
    .catch(() => undefined)
    .then(() => signInNow(target, identityProvider, role, user));
  queues.set(identityProvider, next);
  return next;
}
