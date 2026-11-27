// Unit tests of the update sink fan-out (`fan-out.ts`).
import type { ConnectionId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { worldOf } from "../../test/support/sync-hall.js";
import { fanOut } from "./fan-out.js";
import type { StateSyncEmission } from "./state-sync.js";

const EMISSION: StateSyncEmission = {
  step: "full-refresh",
  update: { connectionId: "conn-1" as ConnectionId, parts: [] },
  state: worldOf(),
};

describe("fanOut", () => {
  it("hands each emission to every sink in order", () => {
    const calls: string[] = [];
    const sink = fanOut(
      (emission) => calls.push(`a:${emission.step}`),
      (emission) => calls.push(`b:${emission.step}`),
    );
    sink(EMISSION);
    expect(calls).toEqual(["a:full-refresh", "b:full-refresh"]);
  });

  it("runs the later sinks when one throws, then throws the first error", () => {
    const calls: string[] = [];
    const first = new Error("first");
    const sink = fanOut(
      () => {
        throw first;
      },
      () => {
        calls.push("b");
        throw new Error("second");
      },
      () => calls.push("c"),
    );
    expect(() => sink(EMISSION)).toThrow(first);
    expect(calls).toEqual(["b", "c"]);
  });
});
