// Audit ordering on a started backend (access-and-audit tasks.md, task 9.8; Req 4.4, 4.6).
//
// The whole backend runs in-process through `createBackend` over plain HTTP, with a slow
// MemoryAuditOutput whose appends each wait a few milliseconds, so many writes are queued at once.
// Many Users sign in, fail to sign in, make requests that the Permission_Matrix denies, make
// permitted requests, and sign out, all concurrently over real HTTP; the backend then stops, which
// ends the Sessions that are still open (design choice 20).
//
// Every request whose audited event happens is answered only after its Audit_Entry was written
// (the gate, the sign-in routes, and the SessionStore each await the write), so when one request
// was answered before another was sent, its event happened first. The test records, for each
// operation, a logical send and answer time, and checks that the output holds:
// - one JSON line per audited event and nothing else, each terminated by `\n` with no other line
//   break, each a record `"record": "rackwalk-audit"`;
// - every entry identifier a UUID v4, all different (Req 4.4);
// - the lines in the order in which the events happened: for every two operations of which the
//   first was answered before the second was sent, the first's line comes first (Req 4.6), and the
//   timestamps never go back;
// - every field of Req 4.4 present, and no Session cookie value, ID token, or client secret.
//
// The fake Identity_Provider of `test/support/` signs every callback in as the User it was last
// told to, which serializes sign-ins. This test extends it so that the authorization code names the
// User, which lets the sign-ins run concurrently.
import type { ConnectionId, Role } from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import { SESSION_COOKIE_NAME } from "../src/auth/gate.js";
import type { CompleteSignInInput, SignInCompletion } from "../src/auth/identity-provider.js";
import { SIGN_IN_COOKIE_NAME } from "../src/auth/sign-in-routes.js";
import { type Backend, createBackend } from "../src/backend.js";
import { startupFaultReport } from "../src/config/validate-config.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
import { TEST_ACCESS_ENV, withAccessAndAudit } from "./support/access-config.js";
import { FakeIdentityProvider, type FakeUser } from "./support/fake-identity-provider.js";
import { fakeAdapterRuntime } from "./support/fake-runtime.js";
import { MemoryAuditOutput } from "./support/memory-audit-output.js";
import { expectedOriginOf, newTestUser } from "./support/signed-in-backend.js";

/** The fake clock's time at startup: 2026-11-28T09:00:00Z. */
const START = Date.UTC(2026, 10, 28, 9, 0, 0);
const LAB = "lab" as ConnectionId;

/** A route that only Administrators may use, as administration's routes will declare. */
const MANAGE_ROUTE = "/api/test/manage/:item";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const CONFIG = withAccessAndAudit({
  cloudConnections: [
    {
      id: LAB,
      name: "Lab",
      adapterType: "simulated",
      simulated: {
        seed: 9_808,
        regionCount: 1,
        availabilityZonesPerRegion: 1,
        hostsPerAvailabilityZone: 1,
        vmsPerAvailabilityZone: 2,
      },
    },
  ],
});

/** A MemoryAuditOutput whose appends take a few milliseconds of real time each. */
class SlowAuditOutput extends MemoryAuditOutput {
  #calls = 0;

  override async append(line: string): Promise<void> {
    this.#calls += 1;
    await new Promise((resolve) => setTimeout(resolve, this.#calls % 3));
    return super.append(line);
  }
}

/**
 * The fake Identity_Provider with one authorization code per User, so concurrent callbacks sign
 * in different Users; a code registered as failing answers a failed sign-in with that identity.
 */
class PerCodeIdentityProvider extends FakeIdentityProvider {
  readonly #byCode = new Map<string, { user: FakeUser; fail: boolean }>();

  /** The authorization code of `user`. */
  codeFor(user: FakeUser, fail: boolean): string {
    const code = `code-${user.subject}`;
    this.#byCode.set(code, { user, fail });
    return code;
  }

  override async completeSignIn(input: CompleteSignInInput): Promise<SignInCompletion> {
    const code = input.callbackUrl.searchParams.get("code");
    const entry = code === null ? undefined : this.#byCode.get(code);
    if (entry === undefined) {
      return { outcome: "failed", reason: "The test Identity_Provider knows no such code." };
    }
    if (entry.fail) {
      return {
        outcome: "failed",
        reason: `The test Identity_Provider refused ${entry.user.subject}.`,
        identity: FakeIdentityProvider.identityOf(entry.user),
      };
    }
    // The base class reads the User synchronously, so no other callback runs in between.
    this.signInAs(entry.user);
    return super.completeSignIn(input);
  }
}

/** One audited operation with its logical send and answer times. */
interface Operation {
  /** The key of the Audit_Entry that the operation writes (`keyOf`). */
  readonly key: string;
  readonly sent: number;
  readonly answered: number;
}

/** The fields of an Audit_Entry line that the checks read. */
interface Line {
  readonly record: string;
  readonly id: string;
  readonly eventType: string;
  readonly user: { identity: { issuer: string; subject: string } | "unknown" };
  readonly role: Role | null;
  readonly timestamp: string;
  readonly clientIp: string | null;
  readonly action: string;
  readonly target?: { type: string; path?: string; params?: Record<string, string> };
  readonly outcome: string;
  readonly reason?: string;
}

/** The key of an entry: the event type, the User's subject, and the denied item, if any. */
function keyOf(line: Line): string {
  const subject = line.user.identity === "unknown" ? "unknown" : line.user.identity.subject;
  const item = line.eventType === "authorization-error" ? `|${line.target?.params?.item}` : "";
  return `${line.eventType}|${subject}${item}`;
}

/** The value of the cookie `name` among the `set-cookie` headers of a response. */
function setCookieValue(response: Response, name: string): string | undefined {
  for (const header of response.headers.getSetCookie()) {
    const [pair = ""] = header.split(";");
    const at = pair.indexOf("=");
    if (at > 0 && pair.slice(0, at).trim() === name && pair.slice(at + 1).trim() !== "") {
      return pair.slice(at + 1).trim();
    }
  }
  return undefined;
}

const backends: Backend[] = [];

afterEach(async () => {
  for (const backend of backends.splice(0)) {
    await backend.stop();
  }
});

describe("audit ordering on a started backend (Req 4.4, 4.6)", () => {
  it("writes concurrent sign-ins, sign-outs, and denied requests in event order, one line each", async () => {
    const { time, ticker } = fakeAdapterRuntime(START);
    const identityProvider = new PerCodeIdentityProvider();
    const auditOutput = new SlowAuditOutput();
    const result = await createBackend(CONFIG, EXTENSION_MODULES, time, {
      plainHttpForTests: true,
      identityProvider,
      auditOutput,
      sqlitePath: ":memory:",
      timers: time,
      ticker,
      env: {},
      listen: { host: "127.0.0.1", port: 0 },
      onProblem: () => {},
    });
    if (!result.ok) {
      throw new Error(startupFaultReport(result.faults));
    }
    const { backend } = result;
    backends.push(backend);

    let handlerRuns = 0;
    backend.server.get(
      MANAGE_ROUTE,
      { config: { access: { kind: "action", action: "manage-cloud-connections" } } },
      async () => {
        handlerRuns += 1;
        return { ok: true };
      },
    );
    const { url } = await backend.start();
    const origin = expectedOriginOf(backend);

    let tick = 0;
    const operations: Operation[] = [];
    const cookieValues: string[] = [];
    const subjects = new Set<string>();

    /** Runs `request`, records its times under `key`, and returns its result. */
    async function audited<T>(key: string, request: () => Promise<T>): Promise<T> {
      tick += 1;
      const sent = tick;
      const value = await request();
      tick += 1;
      operations.push({ key, sent, answered: tick });
      return value;
    }

    /** Signs `user` in through the sign-in routes; returns the Session cookie, or none on a failure. */
    async function signIn(user: FakeUser, fail = false): Promise<string | undefined> {
      subjects.add(user.subject);
      const key = `${fail ? "sign-in-failed" : "sign-in"}|${user.subject}`;
      return audited(key, async () => {
        const start = await fetch(`${url}/auth/sign-in?returnTo=%2F`, { redirect: "manual" });
        expect(start.status).toBe(302);
        const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
        const signInCookie = setCookieValue(start, SIGN_IN_COOKIE_NAME);
        expect(signInCookie).toBe(state);
        const query = new URLSearchParams({ code: identityProvider.codeFor(user, fail), state });
        const callback = await fetch(`${url}/auth/callback?${query}`, {
          redirect: "manual",
          headers: { cookie: `${SIGN_IN_COOKIE_NAME}=${signInCookie}` },
        });
        await callback.arrayBuffer();
        const cookieValue = setCookieValue(callback, SESSION_COOKIE_NAME);
        if (fail) {
          expect(callback.status).toBe(403);
          expect(cookieValue).toBeUndefined();
          return undefined;
        }
        expect(callback.status).toBe(303);
        expect(cookieValue).toBeDefined();
        cookieValues.push(cookieValue as string);
        return cookieValue;
      });
    }

    /** A request to the Administrator-only route; a Member's is denied and audited. */
    async function manage(user: FakeUser, role: Role, cookieValue: string, item: string) {
      const request = async () => {
        const response = await fetch(`${url}/api/test/manage/${item}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${cookieValue}` },
        });
        await response.arrayBuffer();
        return response.status;
      };
      if (role === "Member") {
        expect(await audited(`authorization-error|${user.subject}|${item}`, request)).toBe(403);
      } else {
        expect(await request()).toBe(200);
      }
    }

    async function signOut(user: FakeUser, cookieValue: string): Promise<void> {
      const status = await audited(`sign-out|${user.subject}`, async () => {
        const response = await fetch(`${url}/auth/sign-out`, {
          method: "POST",
          headers: { cookie: `${SESSION_COOKIE_NAME}=${cookieValue}`, origin },
        });
        await response.arrayBuffer();
        return response.status;
      });
      expect(status).toBe(200);
    }

    interface Signed {
      readonly user: FakeUser;
      readonly role: Role;
      readonly cookieValue: string;
    }
    const roles: Role[] = [
      ...Array.from({ length: 12 }, (): Role => "Member"),
      ...Array.from({ length: 6 }, (): Role => "Administrator"),
    ];

    // Wave 1: every User signs in at once, and some sign-ins fail.
    const wave1 = await Promise.all([
      ...roles.map(async (role): Promise<Signed> => {
        const user = newTestUser(role);
        return { user, role, cookieValue: (await signIn(user)) as string };
      }),
      ...Array.from({ length: 4 }, async () => {
        await signIn(newTestUser("Member"), true);
        return undefined;
      }),
    ]);
    const signedIn = wave1.filter((value): value is Signed => value !== undefined);
    time.advance(1_000);

    // Wave 2: each User's requests and sign-out run in sequence, all Users at once, together
    // with new sign-ins that are followed at once by denied requests, and more failed sign-ins.
    const stillSignedIn: Signed[] = [];
    await Promise.all([
      ...signedIn.map(async (signed, index) => {
        const { user, role, cookieValue } = signed;
        await Promise.all(
          ["a", "b", "c"].map((suffix) => manage(user, role, cookieValue, `${index}-${suffix}`)),
        );
        if (index % 2 === 0) {
          await signOut(user, cookieValue);
        } else {
          stillSignedIn.push(signed);
        }
      }),
      ...Array.from({ length: 8 }, async (_, index) => {
        const user = newTestUser("Member");
        const cookieValue = (await signIn(user)) as string;
        await manage(user, "Member", cookieValue, `new-${index}-a`);
        await manage(user, "Member", cookieValue, `new-${index}-b`);
        stillSignedIn.push({ user, role: "Member", cookieValue });
      }),
      ...Array.from({ length: 4 }, () => signIn(newTestUser("Administrator"), true)),
    ]);
    time.advance(1_000);

    // Stopping ends every Session still open, after every operation above was answered.
    tick += 1;
    const stopSent = tick;
    await backend.stop();
    tick += 1;
    for (const { user } of stillSignedIn) {
      operations.push({ key: `session-end|${user.subject}`, sent: stopSent, answered: tick });
    }

    // Only the Administrators' requests reached the handler.
    expect(handlerRuns).toBe(signedIn.filter(({ role }) => role === "Administrator").length * 3);

    // One line per audited event, each one JSON record of the Audit_Log.
    const lines = auditOutput.lines;
    expect(auditOutput.attempts).toBe(lines.length);
    expect(lines.length).toBe(operations.length);
    const parsed = lines.map((line): Line => {
      expect(line.endsWith("\n")).toBe(true);
      expect(line.slice(0, -1)).not.toMatch(/[\r\n\u2028\u2029]/);
      return JSON.parse(line) as Line;
    });
    for (const entry of parsed) {
      expect(entry.record).toBe("rackwalk-audit");
      expect(entry.id).toMatch(UUID_V4);
      expect(entry.clientIp).toBe("127.0.0.1");
      expect(new Date(entry.timestamp).toISOString()).toBe(entry.timestamp);
      expect(typeof entry.action).toBe("string");
      expect(typeof entry.outcome).toBe("string");
      if (entry.eventType === "authorization-error") {
        expect(entry).toMatchObject({
          role: "Member",
          action: "manage-cloud-connections",
          outcome: "Rejected",
          target: { type: "route", path: MANAGE_ROUTE },
          reason: "The Role Member is not permitted to manage Cloud_Connections.",
        });
      }
      if (entry.eventType === "sign-in-failed") {
        expect(entry.outcome).toBe("Failed");
        expect(entry.reason).toMatch(/^The test Identity_Provider refused /);
      }
    }
    expect(new Set(parsed.map(({ id }) => id)).size).toBe(parsed.length);

    // Exactly the expected events, each once.
    const keys = parsed.map(keyOf);
    expect([...keys].sort()).toStrictEqual(operations.map(({ key }) => key).sort());
    expect(new Set(keys).size).toBe(keys.length);

    // The lines follow the order of the events.
    const position = new Map(keys.map((key, index) => [key, index]));
    const outOfOrder: string[] = [];
    for (const first of operations) {
      for (const second of operations) {
        if (first.answered < second.sent) {
          const a = position.get(first.key) as number;
          const b = position.get(second.key) as number;
          if (a >= b) outOfOrder.push(`${first.key} after ${second.key}`);
        }
      }
    }
    expect(outOfOrder).toStrictEqual([]);
    const times = parsed.map(({ timestamp }) => Date.parse(timestamp));
    expect(times).toStrictEqual([...times].sort((a, b) => a - b));
    expect(times[0]).toBe(START);
    expect(times.at(-1)).toBe(START + 2_000);

    // No secret in any line.
    const output = lines.join("");
    for (const value of [...cookieValues, ...Object.values(TEST_ACCESS_ENV)]) {
      expect(output).not.toContain(value);
    }
    expect(output).not.toContain("fake-id-token-");
    expect(subjects.size).toBe(roles.length + 4 + 8 + 4);
  });
});
