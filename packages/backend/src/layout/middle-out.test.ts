// Unit tests of the Middle_Out_Order (hall-polish Req 24.1; task 24.2).
import { describe, expect, it } from "vitest";
import { middleOutOrder } from "./middle-out.js";

// Independent restatement of the glossary definition: the possible first Rack_Slots s run from
// 1 to N − h + 1; repeatedly take the remaining s whose run middle, s + (h − 1) / 2, lies nearest
// the Rack middle, (N + 1) / 2, taking the higher s between two at the same distance. The
// distances are multiples of 1/2, so the floating-point comparison is exact.
function glossaryOrder(n: number, h: number): number[] {
  const remaining: number[] = [];
  for (let s = 1; s <= n - h + 1; s++) remaining.push(s);
  const rackMiddle = (n + 1) / 2;
  const distance = (s: number): number => Math.abs(s + (h - 1) / 2 - rackMiddle);
  const order: number[] = [];
  while (remaining.length > 0) {
    let best = 0;
    for (let i = 1; i < remaining.length; i++) {
      const candidate = remaining[i] as number;
      const current = remaining[best] as number;
      const dc = distance(candidate);
      const db = distance(current);
      if (dc < db || (dc === db && candidate > current)) best = i;
    }
    order.push(...remaining.splice(best, 1));
  }
  return order;
}

describe("middleOutOrder", () => {
  it("starts at the Rack middle, higher run first on a tie (N = 40, h = 1)", () => {
    const order = middleOutOrder(40, 1);
    expect(order.slice(0, 5)).toEqual([21, 20, 22, 19, 23]);
    expect([...order].sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
  });

  it("matches the glossary definition for every N from 1 to 48 and h from 1 to 4", () => {
    for (let n = 1; n <= 48; n++) {
      for (let h = 1; h <= 4; h++) {
        expect(middleOutOrder(n, h), `N = ${n}, h = ${h}`).toEqual(glossaryOrder(n, h));
      }
    }
  });
});
