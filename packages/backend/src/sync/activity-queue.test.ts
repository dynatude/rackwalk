// Unit tests of the latest-value activity queue (hall-polish tasks.md, task 29.5; design.md,
// "Backend data flow for measured activity"; decisions item 50, option A; Req 26.11).
import type { ActivityValues, ItemKey } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { ActivityQueue } from "./activity-queue.js";

const key = (name: string) => `c:${name}` as ItemKey;
const nothingSent = () => undefined;

function offerAll(queue: ActivityQueue, names: readonly string[], values: ActivityValues): void {
  queue.offer(new Map(names.map((name) => [key(name), values])), nothingSent);
}

describe("ActivityQueue", () => {
  it("lets a later read replace an unsent value, field by field", () => {
    const queue = new ActivityQueue();
    queue.offer(new Map([[key("a"), { cpuUtilization: 10, memoryUtilization: 40 }]]), nothingSent);
    queue.offer(new Map([[key("a"), { cpuUtilization: 20 }]]), nothingSent);
    expect(queue.pending).toBe(1);
    expect(queue.take(10)).toEqual(
      new Map([[key("a"), { cpuUtilization: 20, memoryUtilization: 40 }]]),
    );
    expect(queue.pending).toBe(0);
  });

  it("drops an item whose new value equals its last sent value", () => {
    const queue = new ActivityQueue();
    const sent = new Map<ItemKey, ActivityValues>([[key("a"), { cpuUtilization: 20 }]]);
    queue.offer(new Map([[key("a"), { cpuUtilization: 30 }]]), (k) => sent.get(k));
    expect(queue.pending).toBe(1);
    queue.offer(new Map([[key("a"), { cpuUtilization: 20 }]]), (k) => sent.get(k));
    expect(queue.pending).toBe(0);
    expect(queue.take(10).size).toBe(0);
    // An item never sent, or sent without the field, is pending.
    queue.offer(new Map([[key("b"), { trafficInBitsPerSecond: 0 }]]), (k) => sent.get(k));
    queue.offer(new Map([[key("a"), { memoryUtilization: 0 }]]), (k) => sent.get(k));
    expect(queue.pending).toBe(2);
  });

  it("takes up to max items in key order from a cursor that wraps around", () => {
    const queue = new ActivityQueue();
    offerAll(queue, ["d", "b", "e", "a", "c"], { cpuUtilization: 10 });
    expect([...queue.take(2).keys()]).toEqual([key("a"), key("b")]);

    // `a` changes again: it waits behind the cursor until the walk wraps around.
    offerAll(queue, ["a"], { cpuUtilization: 20 });
    expect([...queue.take(2).keys()]).toEqual([key("c"), key("d")]);
    expect([...queue.take(2).entries()]).toEqual([
      [key("e"), { cpuUtilization: 10 }],
      [key("a"), { cpuUtilization: 20 }],
    ]);
    expect(queue.pending).toBe(0);

    // A new key joins the order in its place.
    offerAll(queue, ["bb", "f"], { cpuUtilization: 30 });
    expect([...queue.take(5).keys()]).toEqual([key("bb"), key("f")]);
  });

  it("takes nothing for 0 and refuses a max that is not a non-negative integer", () => {
    const queue = new ActivityQueue();
    offerAll(queue, ["a"], { cpuUtilization: 10 });
    expect(queue.take(0).size).toBe(0);
    expect(queue.pending).toBe(1);
    expect(() => queue.take(-1)).toThrow(RangeError);
    expect(() => queue.take(1.5)).toThrow(RangeError);
  });
});
