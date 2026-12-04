import type { ConnectionId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import type { SessionKey, UserId } from "../auth/session-store.js";
import {
  EMPTY_READER_STATE,
  isNoReader,
  type ReaderCandidate,
  type ReaderEvent,
  type ReaderState,
  readerOf,
  readerReduce,
  selectReader,
} from "./reading-identities.js";

const CONN = "quick-aws" as ConnectionId;
const OTHER_CONN = "quick-azure" as ConnectionId;
const A = "session-a" as SessionKey;
const B = "session-b" as SessionKey;
const C = "session-c" as SessionKey;
const USER = JSON.stringify(["https://login.example.com", "8d1f"]) as UserId;

function candidate(key: SessionKey, connectedAt: number, qualifies = true): ReaderCandidate {
  return { key, userId: USER, identityName: `id-${key}`, connectedAt, qualifies };
}

function connect(
  key: SessionKey,
  connectedAt: number,
  qualifies = true,
  connectionId: ConnectionId = CONN,
): ReaderEvent {
  return {
    kind: "connect",
    connectionId,
    key,
    userId: USER,
    identityName: `id-${key}`,
    connectedAt,
    qualifies,
  };
}

function fold(events: readonly ReaderEvent[]): ReaderState {
  return events.reduce(readerReduce, EMPTY_READER_STATE);
}

describe("selectReader", () => {
  it("keeps the current reader while it qualifies", () => {
    expect(selectReader(B, [candidate(A, 1), candidate(B, 2)])).toBe(B);
  });

  it("picks the one connected first, ties broken by Session key", () => {
    expect(selectReader(undefined, [candidate(C, 5), candidate(B, 3), candidate(A, 3)])).toBe(A);
    expect(selectReader(C, [candidate(B, 2), candidate(A, 4)])).toBe(B);
  });

  it("answers none where none qualifies", () => {
    expect(selectReader(A, [])).toBeUndefined();
  });
});

describe("readerReduce", () => {
  it("starts in No_Reader and takes the first Qualifying_Cloud_Identity", () => {
    expect(isNoReader(EMPTY_READER_STATE, CONN)).toBe(true);
    const state = fold([connect(A, 10, false), connect(B, 20)]);
    expect(readerOf(state, CONN)?.key).toBe(B);
  });

  it("keeps the reader when an earlier-connected Cloud_Identity starts qualifying", () => {
    const state = fold([
      connect(A, 10, false),
      connect(B, 20),
      { kind: "renew", connectionId: CONN, key: A, qualifies: true },
    ]);
    expect(readerOf(state, CONN)?.key).toBe(B);
  });

  it("hands over to the one connected first when the reader disconnects", () => {
    const state = fold([
      connect(A, 10),
      connect(C, 30),
      connect(B, 20),
      { kind: "disconnect", connectionId: CONN, key: A },
    ]);
    expect(readerOf(state, CONN)?.key).toBe(B);
  });

  it("hands over when the reader expires or stops qualifying at renewal", () => {
    const expired = fold([
      connect(A, 10),
      connect(B, 20),
      { kind: "expire", connectionId: CONN, key: A },
    ]);
    expect(readerOf(expired, CONN)?.key).toBe(B);
    const refused = fold([
      connect(A, 10),
      connect(B, 20),
      { kind: "renew", connectionId: CONN, key: A, qualifies: false },
    ]);
    expect(readerOf(refused, CONN)?.key).toBe(B);
  });

  it("ends a Session on every Cloud_Connection and enters No_Reader where none is left", () => {
    const state = fold([
      connect(A, 10),
      connect(A, 10, true, OTHER_CONN),
      connect(B, 20, false),
      { kind: "end-session", key: A },
    ]);
    expect(isNoReader(state, CONN)).toBe(true);
    expect(state.has(OTHER_CONN)).toBe(false);
    expect(state.get(CONN)?.candidates.has(B)).toBe(true);
  });

  it("ignores events for unknown pairs", () => {
    const state = fold([connect(A, 10)]);
    expect(readerReduce(state, { kind: "disconnect", connectionId: CONN, key: B })).toBe(state);
    expect(
      readerReduce(state, { kind: "renew", connectionId: OTHER_CONN, key: A, qualifies: false }),
    ).toBe(state);
  });
});
