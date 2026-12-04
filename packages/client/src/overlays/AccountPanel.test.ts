// @vitest-environment happy-dom
// DOM tests of the AccountPanel and the Cloud_Sign_In popup (access-and-audit tasks.md, task
// 11.11; Req 1.8, 3.1, 3.10, 3.11): one row per Cloud_Identity state with its control, the popup at
// the start route, the pushed `cloud-sign-in-result` and `cloud-identities` messages, the provider's
// reason of a failed Cloud_Sign_In, the fixed message of a closed popup after 2 seconds, the link of
// a blocked popup, the disconnect, the sign-out, status changes in the Screen_Reader_Live_Region,
// keyboard focus kept on a row's control while its action changes, and an axe check.
//
// The panel runs on the real `createAccountController` with injected fakes for the browser
// functions (`window.open`, the timers, `fetch`, `navigate`) and for the State_Sync socket's session
// messages. `announce` feeds the real `LiveRegion`, mounted beside the panel as the shell does.
import { signal } from "@preact/signals";
import type { CloudIdentityStatus, ConnectionId } from "@rackwalk/contract";
import { Fragment, h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import {
  axeViolations,
  buttonByText,
  cleanUpOverlays,
  describeViolations,
  mount,
  query,
  textOf,
  update,
  updateAsync,
} from "../../test/support/overlay-dom.js";
import { type Announcement, LiveRegion, nextAnnouncement } from "../a11y/LiveRegion.js";
import {
  CLOUD_SIGN_IN_CLIENT_TEXTS,
  type DisconnectResponseLike,
  POPUP_CLOSED_GRACE_MS,
  POPUP_POLL_INTERVAL_MS,
  type PopupTimers,
  type SessionMessage,
} from "../access/cloud-sign-in.js";
import type { SentResponse } from "../transport/backend-client.js";
import { AccountPanel } from "./AccountPanel.js";
import {
  type AccountController,
  type AccountFetch,
  createAccountController,
} from "./account-controller.js";
import { ACCOUNT_PANEL_TEXTS } from "./account-panel-model.js";

const BASE = "https://rackwalk.example.com";
const LAB = "lab" as ConnectionId;
const PROD = "prod" as ConnectionId;
const EDGE = "edge" as ConnectionId;
const STATIC = "static" as ConnectionId;
const SIGN_IN = { method: "simulated", displayName: "Simulated sign-in" } as const;
const CONNECT = "Connect with Simulated sign-in";

function status(
  connectionId: ConnectionId,
  connectionName: string,
  state: CloudIdentityStatus["state"],
  identityName?: string,
  signIn: CloudIdentityStatus["signIn"] = SIGN_IN,
): CloudIdentityStatus {
  return {
    connectionId,
    connectionName,
    signIn,
    state,
    ...(identityName === undefined ? {} : { identityName }),
  };
}

/** One Cloud_Connection in each Cloud_Identity state, and one without a Cloud_Sign_In. */
function initialIdentities(): CloudIdentityStatus[] {
  return [
    status(LAB, "Lab", "none"),
    status(PROD, "Production", "connected", "Ana at prod"),
    status(EDGE, "Edge", "expired", "Ana at edge"),
    status(STATIC, "Static", "none", undefined, null),
  ];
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

/** One request of the fake `fetch`; a choice post also records its body and Accept header. */
interface Fetched {
  url: string;
  method: string;
  body?: string;
  accept?: string | undefined;
}

interface Setup {
  account: AccountController;
  root: HTMLElement;
  /** Delivers a session message of the State_Sync socket and flushes the renders. */
  emit(message: SessionMessage): void;
  advance(ms: number): void;
  opened: { url: string; target: string }[];
  fetches: Fetched[];
  posts: string[];
  navigated: string[];
  /** The fake popup window; `null` makes the browser block it. */
  popup: { closed: boolean } | null;
}

const controllers: AccountController[] = [];

afterEach(() => {
  for (const account of controllers.splice(0)) account.dispose();
  cleanUpOverlays();
});

function setup(
  options: {
    popup?: { closed: boolean } | null;
    fetch?: (url: string) => Promise<DisconnectResponseLike>;
  } = {},
): Setup {
  const listeners = new Set<(message: SessionMessage) => void>();
  const clock = fakeTimers();
  const opened: { url: string; target: string }[] = [];
  const fetches: Fetched[] = [];
  const posts: string[] = [];
  const navigated: string[] = [];
  const popup = options.popup === undefined ? { closed: false } : options.popup;
  const announcement = signal<Announcement | null>(null);
  const fetchFn: AccountFetch = (url, init) => {
    fetches.push({
      url,
      method: init.method,
      ...("body" in init ? { body: init.body, accept: init.headers.Accept } : {}),
    });
    return options.fetch?.(url) ?? Promise.resolve({ ok: true, status: 204 });
  };
  const account = createAccountController({
    session: {
      user: { displayName: "Ana Ruiz" },
      role: "Member",
      cloudIdentities: initialIdentities(),
    },
    messages: {
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    baseUrl: BASE,
    open: (url, target) => {
      opened.push({ url, target });
      return popup;
    },
    timers: clock.timers,
    fetch: fetchFn,
    backend: {
      post: async (path): Promise<SentResponse> => {
        posts.push(path);
        return { status: 200, body: { redirectTo: "https://idp.example/logout?client_id=rw" } };
      },
    },
    navigate: (url) => navigated.push(url),
    announce: (text) => {
      announcement.value = nextAnnouncement(announcement.peek(), text);
    },
    onSessionEnded: () => {},
  });
  controllers.push(account);
  const root = mount(
    h(
      Fragment,
      null,
      h(AccountPanel, { account }),
      h(() => h(LiveRegion, { announcement: announcement.value }), null),
    ),
  );
  return {
    account,
    root,
    emit: (message) =>
      update(() => {
        for (const listener of [...listeners]) listener(message);
      }),
    advance: (ms) => update(() => clock.advance(ms)),
    opened,
    fetches,
    posts,
    navigated,
    popup,
  };
}

/** The list item of the Cloud_Connection named `name`. */
function row(root: HTMLElement, name: string): HTMLLIElement {
  const item = [...root.querySelectorAll<HTMLLIElement>("li")].find(
    (li) => textOf(li.querySelector("p") ?? li) === name,
  );
  if (item === undefined) throw new Error(`no row ${name}`);
  return item;
}

/** The texts of a row's paragraphs after its name. */
function rowTexts(root: HTMLElement, name: string): string[] {
  return [...row(root, name).querySelectorAll("p")].slice(1).map(textOf);
}

function rowButton(root: HTMLElement, name: string): HTMLButtonElement | null {
  return row(root, name).querySelector("button");
}

function liveText(root: HTMLElement): string {
  return textOf(query(root, '[role="status"]'));
}

describe("AccountPanel rows (Req 3.1, 3.10)", () => {
  it("shows the User, the Role, sign-out, and one row with its control per Cloud_Identity state", async () => {
    const { root } = setup();
    expect(textOf(query(root, "h2"))).toBe(ACCOUNT_PANEL_TEXTS.heading);
    expect(textOf(root)).toContain("Signed in as Ana Ruiz.");
    expect(textOf(root)).toContain("Role: Member.");
    expect(buttonByText(root, ACCOUNT_PANEL_TEXTS.signOut)).toBeDefined();

    expect(rowTexts(root, "Lab")).toEqual(["Not connected."]);
    expect(textOf(rowButton(root, "Lab") ?? root)).toBe(CONNECT);

    expect(rowTexts(root, "Production")).toEqual(["Connected as Ana at prod."]);
    expect(textOf(rowButton(root, "Production") ?? root)).toBe(ACCOUNT_PANEL_TEXTS.disconnect);

    expect(rowTexts(root, "Edge")).toEqual([
      "Ana at edge has expired. You must sign in at the provider again.",
    ]);
    expect(textOf(rowButton(root, "Edge") ?? root)).toBe(ACCOUNT_PANEL_TEXTS.reconnect);

    expect(rowTexts(root, "Static")).toEqual([ACCOUNT_PANEL_TEXTS.noSignIn]);
    expect(rowButton(root, "Static")).toBeNull();

    // Each row control names its Cloud_Connection for assistive technology.
    const control = rowButton(root, "Lab");
    const describedBy = control?.getAttribute("aria-describedby") ?? "";
    expect(textOf(query(root, `#${describedBy}`))).toBe("Lab");

    expect(describeViolations(await axeViolations(root))).toEqual([]);
  });
});

describe("Cloud_Sign_In from the AccountPanel (Req 3.1, 3.10, 3.11)", () => {
  it("opens the popup at the start route and shows the pushed Cloud_Identity, keeping focus", () => {
    const { root, emit, opened } = setup();
    const control = rowButton(root, "Lab");
    if (control === null) throw new Error("no Lab control");
    control.focus();
    update(() => control.click());
    expect(opened).toEqual([
      { url: `${BASE}/auth/cloud/lab/start`, target: "rackwalk-cloud-sign-in-lab" },
    ]);
    expect(rowTexts(root, "Lab")).toEqual(["Not connected.", ACCOUNT_PANEL_TEXTS.pending]);

    emit({ type: "cloud-sign-in-result", connectionId: LAB, outcome: "connected" });
    const connected = initialIdentities();
    connected[0] = status(LAB, "Lab", "connected", "Simulated identity of Ana Ruiz");
    emit({ type: "cloud-identities", identities: connected });

    expect(rowTexts(root, "Lab")).toEqual(["Connected as Simulated identity of Ana Ruiz."]);
    expect(rowButton(root, "Lab")).toBe(control);
    expect(textOf(control)).toBe(ACCOUNT_PANEL_TEXTS.disconnect);
    expect(document.activeElement).toBe(control);
    expect(liveText(root)).toBe(
      "Cloud identity connected for Lab as Simulated identity of Ana Ruiz.",
    );
  });

  it("shows the provider's reason of a failed sign-in and leaves the other rows unchanged", async () => {
    const { root, emit } = setup();
    const before = ["Production", "Edge", "Static"].map((name) => rowTexts(root, name));
    update(() => rowButton(root, "Lab")?.click());
    emit({
      type: "cloud-sign-in-result",
      connectionId: LAB,
      outcome: "failed",
      reason: "The user denied the consent request.",
    });

    expect(rowTexts(root, "Lab")).toEqual([
      "Not connected.",
      "The cloud sign-in failed: The user denied the consent request.",
    ]);
    expect(textOf(rowButton(root, "Lab") ?? root)).toBe(CONNECT);
    expect(["Production", "Edge", "Static"].map((name) => rowTexts(root, name))).toEqual(before);
    expect(liveText(root)).toBe(
      "Lab: The cloud sign-in failed: The user denied the consent request.",
    );
    expect(describeViolations(await axeViolations(root))).toEqual([]);
  });

  it("shows the fixed message 2 seconds after the popup closed without a result", () => {
    const { root, advance, popup } = setup();
    update(() => rowButton(root, "Edge")?.click());
    if (popup === null) throw new Error("no popup");
    popup.closed = true;

    advance(POPUP_POLL_INTERVAL_MS);
    advance(POPUP_CLOSED_GRACE_MS - 1);
    expect(rowTexts(root, "Edge")).toContain(ACCOUNT_PANEL_TEXTS.pending);
    expect(textOf(root)).not.toContain(CLOUD_SIGN_IN_CLIENT_TEXTS.windowClosed);

    advance(1);
    expect(rowTexts(root, "Edge")).toEqual([
      "Ana at edge has expired. You must sign in at the provider again.",
      `The cloud sign-in failed: ${CLOUD_SIGN_IN_CLIENT_TEXTS.windowClosed}`,
    ]);
    expect(liveText(root)).toBe(
      `Edge: The cloud sign-in failed: ${CLOUD_SIGN_IN_CLIENT_TEXTS.windowClosed}`,
    );
  });

  it("offers a link that opens the start route in a new tab when the popup is blocked", async () => {
    const { root } = setup({ popup: null });
    update(() => rowButton(root, "Lab")?.click());

    const link = query<HTMLAnchorElement>(row(root, "Lab"), "a");
    expect(link.getAttribute("href")).toBe(`${BASE}/auth/cloud/lab/start`);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(textOf(link)).toBe(ACCOUNT_PANEL_TEXTS.openInNewTab);
    expect(textOf(row(root, "Lab"))).toContain(ACCOUNT_PANEL_TEXTS.blocked);
    expect(liveText(root)).toContain(ACCOUNT_PANEL_TEXTS.blocked);
    expect(describeViolations(await axeViolations(root))).toEqual([]);
  });
});

describe("Cloud_Sign_In progress in the AccountPanel (keyless-connections Req 2.2, 2.4)", () => {
  it("shows the user code while the approval waits and clears it on the result", async () => {
    const { root, emit, popup } = setup();
    update(() => rowButton(root, "Lab")?.click());
    emit({
      type: "cloud-sign-in-progress",
      connectionId: LAB,
      stage: "approve",
      userCode: "ABCD-EFGH",
      expiresAt: 600_000,
    });

    expect(rowTexts(root, "Lab")).toEqual([
      "Not connected.",
      CLOUD_SIGN_IN_CLIENT_TEXTS.approvalWaiting,
      "Code: ABCD-EFGH",
      "Approve only where AWS shows the code ABCD-EFGH.",
    ]);
    expect(liveText(root)).toContain("ABCD-EFGH");
    // A severed popup handle reads as closed; the code stays.
    if (popup !== null) popup.closed = true;
    expect(describeViolations(await axeViolations(root))).toEqual([]);

    emit({ type: "cloud-sign-in-result", connectionId: LAB, outcome: "connected" });
    expect(rowTexts(root, "Lab")).toEqual(["Not connected."]);
  });

  it("shows the choice of role and posts the chosen one as JSON-answered form", async () => {
    const { root, emit, fetches } = setup();
    update(() => rowButton(root, "Lab")?.click());
    emit({
      type: "cloud-sign-in-progress",
      connectionId: LAB,
      stage: "choose",
      pendingId: "pending-1",
      choices: [
        { id: "111122223333/Reader", label: "Production (111122223333) Reader" },
        { id: "444455556666/Reader", label: "Staging (444455556666) Reader" },
      ],
    });

    expect(textOf(row(root, "Lab"))).toContain(ACCOUNT_PANEL_TEXTS.chooseHeading);
    expect(textOf(row(root, "Lab"))).not.toContain(ACCOUNT_PANEL_TEXTS.pending);
    expect(describeViolations(await axeViolations(root))).toEqual([]);

    await updateAsync(async () => {
      buttonByText(row(root, "Lab"), "Staging (444455556666) Reader").click();
    });
    expect(fetches).toEqual([
      {
        url: `${BASE}/auth/cloud/choose`,
        method: "POST",
        body: "pendingId=pending-1&choice=444455556666%2FReader",
        accept: "application/json",
      },
    ]);
    expect(textOf(row(root, "Lab"))).toContain(ACCOUNT_PANEL_TEXTS.choosing);

    emit({ type: "cloud-sign-in-result", connectionId: LAB, outcome: "connected" });
    expect(textOf(row(root, "Lab"))).not.toContain(ACCOUNT_PANEL_TEXTS.chooseHeading);
  });
});

describe("Disconnect and sign-out (Req 1.8, 3.1)", () => {
  it("disconnects through the route and shows the pushed status, keeping focus on the control", async () => {
    let answer: ((response: DisconnectResponseLike) => void) | undefined;
    const { root, emit, fetches } = setup({
      fetch: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    const control = rowButton(root, "Production");
    if (control === null) throw new Error("no Production control");
    control.focus();
    update(() => control.click());
    expect(fetches).toEqual([{ url: `${BASE}/api/cloud-identities/prod`, method: "DELETE" }]);
    expect(rowTexts(root, "Production")).toEqual([
      "Connected as Ana at prod.",
      ACCOUNT_PANEL_TEXTS.disconnecting,
    ]);
    expect(control.getAttribute("aria-disabled")).toBe("true");

    await updateAsync(async () => {
      answer?.({ ok: true, status: 204 });
    });
    const disconnected = initialIdentities();
    disconnected[1] = status(PROD, "Production", "none");
    emit({ type: "cloud-identities", identities: disconnected });

    expect(rowTexts(root, "Production")).toEqual(["Not connected."]);
    expect(rowButton(root, "Production")).toBe(control);
    expect(textOf(control)).toBe(CONNECT);
    expect(control.getAttribute("aria-disabled")).toBe("false");
    expect(document.activeElement).toBe(control);
    expect(liveText(root)).toBe("Cloud identity disconnected for Production.");
  });

  it("posts the sign-out and leaves for the returned redirectTo", async () => {
    const { root, posts, navigated } = setup();
    await updateAsync(async () => {
      buttonByText(root, ACCOUNT_PANEL_TEXTS.signOut).click();
    });
    expect(posts).toEqual(["/auth/sign-out"]);
    expect(navigated).toEqual(["https://idp.example/logout?client_id=rw"]);
  });
});
