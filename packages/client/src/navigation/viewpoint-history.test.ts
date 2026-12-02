// hall-polish task 19.7: the Viewpoint_History is a stack of the 20 most recent poses
// (Requirement 15, criteria 11 and 12).
import { describe, expect, it } from "vitest";
import { VIEWPOINT_HISTORY_LIMIT, ViewpointHistory } from "./viewpoint-history.js";

describe("ViewpointHistory", () => {
  it("keeps the 20 most recent entries and gives them back newest first", () => {
    expect(VIEWPOINT_HISTORY_LIMIT).toBe(20);
    const history = new ViewpointHistory<number>();
    for (let i = 1; i <= 25; i++) history.record(i);
    expect(history.size).toBe(20);
    expect(history.entries()).toEqual(Array.from({ length: 20 }, (_, i) => i + 6));
    expect(history.peek()).toBe(25);
    expect(history.back()).toBe(25);
    expect(history.back()).toBe(24);
    expect(history.size).toBe(18);
  });

  it("gives nothing back when empty, and refuses a limit below 1", () => {
    const history = new ViewpointHistory<string>(2);
    expect(history.back()).toBeUndefined();
    history.record("a");
    history.clear();
    expect(history.size).toBe(0);
    expect(() => new ViewpointHistory(0)).toThrow(RangeError);
  });
});
