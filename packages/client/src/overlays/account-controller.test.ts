import type { CloudIdentityStatus, ConnectionId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  CLOUD_SIGN_IN_CLIENT_TEXTS,
  type DisconnectFetch,
  POPUP_CLOSED_GRACE_MS,
  POPUP_POLL_INTERVAL_MS,
  type PopupTimers,
  type SessionMessage,
} from "../access/cloud-sign-in.js";
import { BackendHttpError, type SentResponse } from "../transport/backend-client.js";
import { createAccountController, signOutTarget } from "./account-controller.js";

const BASE = "https://rackwalk.example.com";
const LAB = "lab" as ConnectionId;
const PROD = "prod" as ConnectionId;
const SIGN_IN = { method: "simulated", displayName: "Simulated sign-in" } as const;

function status(
  connectionId: ConnectionId,
  state: CloudIdentityStatus["state"],
  identityName?: string,
): CloudIdentityStatus {
  return {
    connectionId,
    connectionName: connectionId,
    signIn: SIGN_IN,
    state,
    ...(identityName === undefined ? {} : { identityName }),
  };
}

/** Fake timers advanced by hand. */
function fakeTimers() {
  let now = 0;
  let next = 1;
  const tasks = new Map<number, { at: number; every?: number; run: () => void }>();
  const timers: PopupTimers = {
    setInterval: (run, ms) => {
      const id = next++;
      tasks.set(id, { at: now + ms, every: ms, run });
      return id;
    },
    clearInterval: (handle) => tasks.delete(handle as number),
    setTimeout: (run, ms) => {
      const id = next++;
      tasks.set(id, { at: now + ms, run });
      return id;
    },
    clearTimeout: (handle) => tasks.delete(handle as number),
  };
  function advance(ms: number): void {
    const end = now + ms;
    for (;;) {
      const due = [...tasks.entries()]
        .filter(([, task]) => task.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (due === undefined) break;
      const [id, task] = due;
      now = task.at;
      if (task.every === undefined) tasks.delete(id);
      else task.at += task.every;
      task.run();
    }
    now = end;
  }
  return { timers, advance };
}

function setup(
  options: {
    popup?: { closed: boolean } | null;
    fetch?: DisconnectFetch;
    post?: () => Promise<SentResponse>;
  } = {},
) {
  const listeners = new Set<(message: SessionMessage) => void>();
  const clock = fakeTimers();
  const announced: string[] = [];
  const navigated: string[] = [];
  let sessionEnded = 0;
  const popup = options.popup === undefined ? { closed: false } : options.popup;
  const account = createAccountController({
    session: {
      user: { displayName: "Ana Ruiz" },
      role: "Member",
      cloudIdentities: [status(LAB, "none"), status(PROD, "connected", "Ana")],
    },
    messages: {
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    baseUrl: BASE,
    open: () => popup,
    timers: clock.timers,
    fetch: options.fetch ?? (async () => ({ ok: true, status: 204 })),
    backend: {
      post:
        options.post ?? (async () => ({ status: 200, body: { redirectTo: "/auth/signed-out" } })),
    },
    navigate: (url) => navigated.push(url),
    announce: (text) => announced.push(text),
    onSessionEnded: () => {
      sessionEnded += 1;
    },
  });
  const emit = (message: SessionMessage) => {
    for (const listener of [...listeners]) listener(message);
  };
  return {
    account,
    clock,
    emit,
    announced,
    navigated,
    listeners,
    sessionEnded: () => sessionEnded,
  };
}

describe("createAccountController (Req 3.1, 3.9, 3.11)", () => {
  it("connects through the popup and speaks the new status once", () => {
    const { account, emit, announced } = setup();
    account.startSignIn(LAB);
    expect(account.attempts.value.get(LAB)?.pending).toBe(true);

    emit({ type: "cloud-sign-in-result", connectionId: LAB, outcome: "connected" });
    emit({
      type: "cloud-identities",
      identities: [
        status(LAB, "connected", "Simulated identity of Ana Ruiz"),
        status(PROD, "none"),
      ],
    });
    expect(account.attempts.value.get(LAB)?.pending).toBe(false);
    expect(account.identities.value[0]?.identityName).toBe("Simulated identity of Ana Ruiz");
    expect(announced).toEqual([
      "Cloud identity connected for lab as Simulated identity of Ana Ruiz. Cloud identity disconnected for prod.",
    ]);
  });

  it("shows and speaks the provider's reason once, leaving the other rows unchanged", () => {
    const { account, emit, announced } = setup();
    account.startSignIn(LAB);
    emit({ type: "cloud-sign-in-result", connectionId: LAB, outcome: "failed", reason: "Denied." });
    expect(account.attempts.value.get(LAB)).toEqual({
      pending: false,
      disconnecting: false,
      failure: "Denied.",
    });
    expect(account.identities.value[1]?.state).toBe("connected");
    expect(announced).toEqual(["lab: The cloud sign-in failed: Denied."]);
  });

  it("reports a closed popup after the grace period and a blocked popup with its link", () => {
    const closed = setup({ popup: { closed: true } });
    closed.account.startSignIn(LAB);
    closed.clock.advance(POPUP_POLL_INTERVAL_MS + POPUP_CLOSED_GRACE_MS);
    expect(closed.account.attempts.value.get(LAB)?.failure).toBe(
      CLOUD_SIGN_IN_CLIENT_TEXTS.windowClosed,
    );

    const blocked = setup({ popup: null });
    blocked.account.startSignIn(LAB);
    expect(blocked.account.attempts.value.get(LAB)).toEqual({
      pending: false,
      disconnecting: false,
      blockedStartUrl: `${BASE}/auth/cloud/lab/start`,
    });
    expect(blocked.announced).toHaveLength(1);
  });

  it("disconnects, reports a failed disconnect, and passes a 401 on as an ended Session", async () => {
    const ok = setup();
    await ok.account.disconnect(PROD);
    expect(ok.account.attempts.value.get(PROD)?.disconnecting).toBe(false);

    const failed = setup({ fetch: async () => ({ ok: false, status: 500 }) });
    await failed.account.disconnect(PROD);
    expect(failed.account.attempts.value.get(PROD)?.disconnectError).toBe(
      CLOUD_SIGN_IN_CLIENT_TEXTS.disconnectFailed,
    );

    const ended = setup({ fetch: async () => ({ ok: false, status: 401 }) });
    await ended.account.disconnect(PROD);
    expect(ended.sessionEnded()).toBe(1);
  });

  it("dispose ends the message subscription", () => {
    const { account, listeners } = setup();
    account.startSignIn(LAB);
    account.dispose();
    expect(listeners.size).toBe(0);
  });
});

describe("signOut (Req 1.8)", () => {
  it("posts the sign-out and leaves for the returned redirectTo", async () => {
    const { account, navigated } = setup({
      post: async () => ({ status: 200, body: { redirectTo: "https://idp.example/logout?x=1" } }),
    });
    await account.signOut();
    expect(navigated).toEqual(["https://idp.example/logout?x=1"]);
  });

  it("marks a failed sign-out and stays idle on a 401", async () => {
    const failed = setup({ post: async () => Promise.reject(new Error("offline")) });
    await failed.account.signOut();
    expect(failed.account.signOutState.value).toBe("failed");
    expect(failed.navigated).toEqual([]);

    const ended = setup({
      post: async () => Promise.reject(new BackendHttpError(401, "/auth/sign-out")),
    });
    await ended.account.signOut();
    expect(ended.account.signOutState.value).toBe("idle");
  });

  it("falls back to the signed-out page for a missing or non-http redirect", () => {
    expect(signOutTarget({}, BASE)).toBe(`${BASE}/auth/signed-out`);
    expect(signOutTarget({ redirectTo: "javascript:alert(1)" }, BASE)).toBe(
      `${BASE}/auth/signed-out`,
    );
    expect(signOutTarget({ redirectTo: "/auth/signed-out" }, BASE)).toBe(`${BASE}/auth/signed-out`);
  });
});
