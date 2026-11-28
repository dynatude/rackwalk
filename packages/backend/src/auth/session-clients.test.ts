// Unit tests of SessionClients (access-and-audit tasks.md, task 7.4; design choice 5; Req 1.13).
import {
  CLOUD_IDENTITIES_MESSAGE_TYPE,
  type CloudIdentitiesMessage,
  SESSION_ENDED_CLOSE_CODE,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { FakeTime } from "../../test/support/fake-runtime.js";
import type { HubClient } from "../sync/hub.js";
import {
  DEFAULT_SESSION_CLOSE_GRACE_PERIOD_MS,
  SESSION_ENDED_CLOSE_REASON,
  SessionClients,
  type SessionSocket,
} from "./session-clients.js";
import type { SessionKey } from "./session-store.js";

const KEY_A = "session-a" as SessionKey;
const KEY_B = "session-b" as SessionKey;

/** A socket that records what is done to it, in one shared log of calls. */
class FakeSocket implements SessionSocket {
  readyState = 1;
  readonly bufferedAmount = 0;
  readonly sent: string[] = [];
  closedWith: [number, string] | undefined;
  terminated = false;
  #onClose: (() => void) | undefined;
  readonly name: string;
  readonly calls: string[];
  constructor(name: string, calls: string[]) {
    this.name = name;
    this.calls = calls;
  }
  send(message: string): void {
    this.sent.push(message);
  }
  close(code: number, reason: string): void {
    this.calls.push(`close ${this.name}`);
    this.closedWith = [code, reason];
    this.readyState = 2;
  }
  terminate(): void {
    this.terminated = true;
    this.finishClose();
  }
  once(_event: "close", listener: () => void): this {
    this.#onClose = listener;
    return this;
  }
  /** The close handshake completes. */
  finishClose(): void {
    this.readyState = 3;
    const listener = this.#onClose;
    this.#onClose = undefined;
    listener?.();
  }
}

function setup() {
  const calls: string[] = [];
  const time = new FakeTime(0);
  const hub = {
    unregister(client: HubClient) {
      calls.push(`unregister ${(client as FakeSocket).name}`);
    },
  };
  const clients = new SessionClients({ hub, timers: time });
  return { calls, time, clients, socket: (name: string) => new FakeSocket(name, calls) };
}

const MESSAGE: CloudIdentitiesMessage = { type: CLOUD_IDENTITIES_MESSAGE_TYPE, identities: [] };

describe("SessionClients", () => {
  it("unregisters each socket of the Session from the hub before closing it with 4401", () => {
    const { calls, clients, socket } = setup();
    const first = socket("first");
    const second = socket("second");
    const other = socket("other");
    clients.add(KEY_A, first);
    clients.add(KEY_A, second);
    clients.add(KEY_B, other);

    clients.closeAll(KEY_A);

    expect(calls).toEqual(["unregister first", "close first", "unregister second", "close second"]);
    expect(first.closedWith).toEqual([SESSION_ENDED_CLOSE_CODE, SESSION_ENDED_CLOSE_REASON]);
    expect(clients.socketCount(KEY_A)).toBe(0);
    expect(clients.socketCount(KEY_B)).toBe(1);
    expect(other.closedWith).toBeUndefined();
  });

  it("terminates a socket that has not completed the close handshake after the grace period", () => {
    const { time, clients, socket } = setup();
    const slow = socket("slow");
    const prompt = socket("prompt");
    clients.add(KEY_A, slow);
    clients.add(KEY_A, prompt);
    clients.closeAll(KEY_A);
    prompt.finishClose();

    time.advance(DEFAULT_SESSION_CLOSE_GRACE_PERIOD_MS - 1);
    expect(slow.terminated).toBe(false);
    time.advance(1);
    expect(slow.terminated).toBe(true);
    expect(prompt.terminated).toBe(false);
    expect(time.pendingTimers()).toBe(0);
  });

  it("sends a session message, serialized, to the open sockets of its Session only", () => {
    const { clients, socket } = setup();
    const mine = socket("mine");
    const closing = socket("closing");
    const theirs = socket("theirs");
    closing.readyState = 2;
    clients.add(KEY_A, mine);
    clients.add(KEY_A, closing);
    clients.add(KEY_B, theirs);

    clients.send(KEY_A, MESSAGE);

    expect(mine.sent).toEqual([JSON.stringify(MESSAGE)]);
    expect(closing.sent).toEqual([]);
    expect(theirs.sent).toEqual([]);
  });

  it("keeps sending to the other sockets when one send throws", () => {
    const { clients, socket } = setup();
    const failing = socket("failing");
    failing.send = () => {
      throw new Error("broken");
    };
    const working = socket("working");
    clients.add(KEY_A, failing);
    clients.add(KEY_A, working);
    expect(() => clients.send(KEY_A, MESSAGE)).not.toThrow();
    expect(working.sent).toHaveLength(1);
  });

  it("forgets a removed socket, and does nothing for an unknown Session", () => {
    const { calls, clients, socket } = setup();
    const first = socket("first");
    clients.add(KEY_A, first);
    clients.remove(KEY_A, first);
    clients.remove(KEY_B, first);
    expect(clients.socketCount(KEY_A)).toBe(0);
    clients.closeAll(KEY_A);
    clients.send(KEY_B, MESSAGE);
    expect(calls).toEqual([]);
    expect(first.closedWith).toBeUndefined();
  });

  it("rejects a negative grace period", () => {
    expect(() => new SessionClients({ hub: { unregister() {} }, closeGracePeriodMs: -1 })).toThrow(
      RangeError,
    );
  });
});
