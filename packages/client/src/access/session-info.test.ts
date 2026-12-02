// `fetchSessionInfo` over the real BackendClient with a fake `fetch`: the body is copied field by
// field, a 401 ends the Session, and other failures report a fixed reason (access-and-audit
// Req 1.11, 1.15, 2.5, 3.9).
import {
  ACCESS_ROUTES,
  type ConnectionId,
  DEFAULT_SETTINGS,
  type SessionInfo,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  type FakeResponse,
  fakeFetch,
  fakeWebSocketCtor,
} from "../../test/support/fake-transport.js";
import { createBackendClient, type FetchLike } from "../transport/backend-client.js";
import { fetchSessionInfo, parseSessionInfo, SESSION_INFO_TEXTS } from "./session-info.js";

const BASE = "https://rackwalk.test";

const INFO: SessionInfo = {
  user: { displayName: "Ana Ruiz" },
  role: "Member",
  permittedActions: ["view-data-halls", "use-cloud-identity"],
  cloudIdentities: [
    {
      connectionId: "sim-1" as ConnectionId,
      connectionName: "Simulated one",
      signIn: { method: "simulated", displayName: "Simulated sign-in" },
      state: "connected",
      identityName: "Simulated identity of Ana Ruiz",
    },
  ],
  settings: { ...DEFAULT_SETTINGS, walkingSpeed: 2, viewLayersOn: { network: false } },
  sessionIdleTimeout: 30 * 60_000,
  sessionTag: "tag-1",
};

function clientAnswering(respond: (url: URL) => FakeResponse) {
  const { fetch, requests } = fakeFetch(respond);
  const client = createBackendClient({
    baseUrl: BASE,
    fetch,
    WebSocket: fakeWebSocketCtor().Ctor,
    logger: { warn: () => {} },
  });
  return { client, requests };
}

describe("fetchSessionInfo", () => {
  it("fetches GET /api/session and returns the SessionInfo", async () => {
    const { client, requests } = clientAnswering(() => ({ status: 200, body: INFO }));
    const result = await fetchSessionInfo(client);
    expect(result).toEqual({ kind: "ok", info: INFO });
    expect(requests).toEqual([`${BASE}${ACCESS_ROUTES.session}`]);
  });

  it("sends the request with the same-origin credentials", async () => {
    const inits: unknown[] = [];
    const fetch: FetchLike = (_input, init) => {
      inits.push(init);
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: () => Promise.resolve(INFO),
        text: () => Promise.resolve(JSON.stringify(INFO)),
      });
    };
    const client = createBackendClient({
      baseUrl: BASE,
      fetch,
      WebSocket: fakeWebSocketCtor().Ctor,
      logger: { warn: () => {} },
    });
    await fetchSessionInfo(client);
    expect(inits).toEqual([expect.objectContaining({ method: "GET", credentials: "same-origin" })]);
  });

  it("reports session-ended on a 401 and ends the Session in the BackendClient", async () => {
    const { client } = clientAnswering(() => ({ status: 401, body: {} }));
    let ended = 0;
    client.onSessionEnded(() => {
      ended += 1;
    });
    expect(await fetchSessionInfo(client)).toEqual({ kind: "session-ended" });
    expect(ended).toBe(1);
  });

  it("reports failed with the status for another error status", async () => {
    const { client } = clientAnswering(() => ({ status: 503, body: {} }));
    expect(await fetchSessionInfo(client)).toEqual({
      kind: "failed",
      status: 503,
      reason: SESSION_INFO_TEXTS.status,
    });
  });

  it("reports failed when the backend is unreachable", async () => {
    const result = await fetchSessionInfo({
      get: () => Promise.reject(new TypeError("Failed to fetch")),
    });
    expect(result).toEqual({
      kind: "failed",
      status: null,
      reason: SESSION_INFO_TEXTS.unreachable,
    });
  });

  it("reports failed for a malformed body", async () => {
    const { client } = clientAnswering(() => ({ status: 200, body: { role: "Member" } }));
    expect(await fetchSessionInfo(client)).toEqual({
      kind: "failed",
      status: null,
      reason: SESSION_INFO_TEXTS.malformed,
    });
  });
});

describe("parseSessionInfo", () => {
  it("drops fields that the contract does not declare and unknown actions", () => {
    const parsed = parseSessionInfo({
      ...INFO,
      extra: "dropped",
      user: { displayName: "Ana Ruiz", subject: "8d1f" },
      permittedActions: ["view-data-halls", "run-everything", "view-data-halls"],
    });
    expect(parsed).toEqual({ ...INFO, permittedActions: ["view-data-halls"] });
    expect(parsed).not.toHaveProperty("extra");
    expect(parsed?.user).not.toHaveProperty("subject");
  });

  it("keeps null settings and reads stored settings field by field", () => {
    expect(parseSessionInfo({ ...INFO, settings: null })?.settings).toBeNull();
    const parsed = parseSessionInfo({ ...INFO, settings: { ...INFO.settings, walkingSpeed: 99 } });
    expect(parsed?.settings?.walkingSpeed).toBe(DEFAULT_SETTINGS.walkingSpeed);
    expect(parsed?.settings?.viewLayersOn).toEqual({ network: false });
  });

  it("reads the hall-polish settings field by field, with defaults for missing or bad ones", () => {
    const changed = {
      ...INFO.settings,
      lookSensitivity: 2,
      invertedLook: true,
      fieldOfView: 70,
      sound: true,
      colorByMode: "vm-size",
    };
    expect(parseSessionInfo({ ...INFO, settings: changed })?.settings).toEqual(changed);

    const {
      lookSensitivity: _l,
      invertedLook: _i,
      fieldOfView: _f,
      sound: _s,
      colorByMode: _c,
      ...earlier
    } = DEFAULT_SETTINGS;
    // A stored row of the earlier shape, and one with each added field out of range.
    for (const settings of [
      { ...earlier, walkingSpeed: 2 },
      {
        ...earlier,
        walkingSpeed: 2,
        lookSensitivity: 5,
        invertedLook: "yes",
        fieldOfView: 30,
        sound: 1,
        colorByMode: "rainbow",
      },
    ]) {
      expect(parseSessionInfo({ ...INFO, settings })?.settings).toMatchObject({
        walkingSpeed: 2,
        lookSensitivity: DEFAULT_SETTINGS.lookSensitivity,
        invertedLook: DEFAULT_SETTINGS.invertedLook,
        fieldOfView: DEFAULT_SETTINGS.fieldOfView,
        sound: DEFAULT_SETTINGS.sound,
        colorByMode: DEFAULT_SETTINGS.colorByMode,
      });
    }
  });

  it("rejects an unknown Role, a bad Cloud_Identity status, and a missing sessionTag", () => {
    expect(parseSessionInfo({ ...INFO, role: "Operator" })).toBeUndefined();
    expect(
      parseSessionInfo({ ...INFO, cloudIdentities: [{ connectionId: "x", state: "connected" }] }),
    ).toBeUndefined();
    expect(parseSessionInfo({ ...INFO, sessionTag: "" })).toBeUndefined();
    expect(parseSessionInfo({ ...INFO, sessionIdleTimeout: Number.NaN })).toBeUndefined();
    expect(parseSessionInfo({ ...INFO, settings: "F6" })).toBeUndefined();
    expect(parseSessionInfo(null)).toBeUndefined();
  });
});
