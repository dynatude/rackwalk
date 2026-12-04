// Unit tests of the pending Cloud_Sign_In store (access-and-audit tasks.md, task 5.9; design
// choice 10; Req 3.2, 3.11): a pending sign-in expires after 10 minutes, the oldest is dropped
// beyond 1,000, and a lookup from another Session finds nothing.
import type { ConnectionId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { FakeTime } from "../../../test/support/fake-runtime.js";
import type { SessionKey } from "../session-store.js";
import {
  MAX_PENDING_CLOUD_SIGN_INS,
  PENDING_CLOUD_SIGN_IN_TTL_MS,
  PendingCloudSignInStore,
} from "./flow.js";

const SESSION_A = "session-a" as SessionKey;
const SESSION_B = "session-b" as SessionKey;
const CONNECTION = "sim-1" as ConnectionId;

function store(start = 1_000): { pending: PendingCloudSignInStore; time: FakeTime } {
  const time = new FakeTime(start);
  return { pending: new PendingCloudSignInStore({ clock: time }), time };
}

describe("PendingCloudSignInStore", () => {
  it("uses the limits of design choice 10", () => {
    expect(PENDING_CLOUD_SIGN_IN_TTL_MS).toBe(10 * 60_000);
    expect(MAX_PENDING_CLOUD_SIGN_INS).toBe(1_000);
  });

  it("opens a pending sign-in with an unguessable identifier for its Session and Cloud_Connection", () => {
    const { pending } = store();
    const first = pending.open(SESSION_A, CONNECTION);
    const second = pending.open(SESSION_A, CONNECTION);
    expect(first).toMatchObject({
      sessionKey: SESSION_A,
      connectionId: CONNECTION,
      flowState: undefined,
      createdAt: 1_000,
    });
    // 32 random bytes, base64url-encoded.
    expect(first.id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.id).not.toBe(second.id);
    expect(pending.size).toBe(2);
  });

  it("expires a pending sign-in 10 minutes after it started, even after an update", () => {
    const { pending, time } = store();
    const opened = pending.open(SESSION_A, CONNECTION);
    time.advance(PENDING_CLOUD_SIGN_IN_TTL_MS - 1_000);
    expect(pending.update(SESSION_A, opened.id, { step: "choose" })).toBe(true);
    time.advance(999);
    expect(pending.find(SESSION_A, opened.id)?.flowState).toEqual({ step: "choose" });
    time.advance(1);
    expect(pending.find(SESSION_A, opened.id)).toBeUndefined();
    expect(pending.take(SESSION_A, opened.id)).toBeUndefined();
    expect(pending.size).toBe(0);
  });

  it("drops the oldest pending sign-in when a 1,001st is opened", () => {
    const { pending, time } = store();
    const ids: string[] = [];
    for (let index = 0; index < MAX_PENDING_CLOUD_SIGN_INS; index += 1) {
      ids.push(pending.open(SESSION_A, CONNECTION).id);
      time.advance(1);
    }
    expect(pending.size).toBe(MAX_PENDING_CLOUD_SIGN_INS);
    const newest = pending.open(SESSION_A, CONNECTION);
    expect(pending.size).toBe(MAX_PENDING_CLOUD_SIGN_INS);
    expect(pending.find(SESSION_A, ids[0] as string)).toBeUndefined();
    expect(pending.find(SESSION_A, ids[1] as string)).toBeDefined();
    expect(pending.find(SESSION_A, newest.id)).toBeDefined();
  });

  it("finds nothing for a lookup from another Session and leaves the owner's pending sign-in", () => {
    const { pending } = store();
    const opened = pending.open(SESSION_A, CONNECTION);
    expect(pending.find(SESSION_B, opened.id)).toBeUndefined();
    expect(pending.update(SESSION_B, opened.id, { forged: true })).toBe(false);
    expect(pending.take(SESSION_B, opened.id)).toBeUndefined();
    expect(pending.find(SESSION_A, opened.id)?.flowState).toBeUndefined();
  });

  it("takes a pending sign-in once", () => {
    const { pending } = store();
    const opened = pending.open(SESSION_A, CONNECTION);
    expect(pending.take(SESSION_A, opened.id)?.id).toBe(opened.id);
    expect(pending.take(SESSION_A, opened.id)).toBeUndefined();
  });

  it("names its target, a Cloud_Connection or a ConnectionDraft, and the client IP where given", () => {
    const { pending } = store();
    const ofConnection = pending.open(SESSION_A, CONNECTION);
    expect(ofConnection.target).toEqual({ kind: "connection", connectionId: CONNECTION });
    expect(ofConnection).not.toHaveProperty("clientIp");
    const ofDraft = pending.open(SESSION_A, CONNECTION, {
      draftId: "draft-1",
      clientIp: "10.0.0.7",
    });
    expect(ofDraft).toMatchObject({
      connectionId: CONNECTION,
      target: { kind: "draft", draftId: "draft-1" },
      clientIp: "10.0.0.7",
    });
  });

  it("keeps the device step with the flow state and drops it after any other step", () => {
    const { pending, time } = store();
    const opened = pending.open(SESSION_A, CONNECTION);
    const device = { userCode: "ABCD-EFGH", intervalMs: 5_000, expiresAt: 1_000 + 600_000 };
    expect(pending.update(SESSION_A, opened.id, { code: "d" }, device)).toBe(true);
    expect(pending.find(SESSION_A, opened.id)).toMatchObject({ flowState: { code: "d" }, device });
    time.advance(1_000);
    expect(pending.update(SESSION_A, opened.id, { step: "choose" })).toBe(true);
    const after = pending.find(SESSION_A, opened.id);
    expect(after?.flowState).toEqual({ step: "choose" });
    expect(after).not.toHaveProperty("device");
    expect(after?.createdAt).toBe(1_000);
  });

  it("drops every pending sign-in of an ended Session and no other", () => {
    const { pending } = store();
    const ofA = pending.open(SESSION_A, CONNECTION);
    const ofB = pending.open(SESSION_B, CONNECTION);
    pending.endSession(SESSION_A);
    expect(pending.find(SESSION_A, ofA.id)).toBeUndefined();
    expect(pending.find(SESSION_B, ofB.id)).toBeDefined();
  });
});
