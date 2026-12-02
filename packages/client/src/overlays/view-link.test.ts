// The View_Link codec (hall-polish design choice 19; Req 18.1, 18.2, 18.7, 18.8, 18.9).
import type { DataHallId, ItemKey } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { RETURN_TO_MAX_LENGTH } from "../access/sign-in-redirect.js";
import {
  decodeViewLink,
  encodeViewLink,
  VIEW_LINK_PARAMETERS,
  type ViewLinkState,
  viewLinkQueryBudget,
} from "./view-link.js";

const HALL = "sim-1:eu-west" as DataHallId;
const KEY = "sim-1:vm-0042" as ItemKey;
const STATE: ViewLinkState = {
  dataHall: HALL,
  pose: { position: { x: 12.346, y: 1.6, z: -3.004 }, heading: Math.PI / 2, pitch: -0.25 },
  selection: KEY,
};

describe("encodeViewLink", () => {
  it("writes the Data_Hall, the pose in centimetres and tenths of a degree, and the selection", () => {
    const params = encodeViewLink(new URLSearchParams(), STATE, RETURN_TO_MAX_LENGTH);
    expect(params.get("dataHall")).toBe(HALL);
    expect(params.get("pos")).toBe("1235,160,-300");
    expect(params.get("heading")).toBe("900");
    expect(params.get("pitch")).toBe("-143");
    expect(params.get("select")).toBe(KEY);
    expect(Object.values(VIEW_LINK_PARAMETERS)).not.toContain("bench");
  });

  it("keeps every other parameter, including bench, and replaces earlier View_Link parameters", () => {
    const current = new URLSearchParams("bench=lines&hall=x&pos=1,2,3&select=old&a=1&a=2");
    const params = encodeViewLink(current, { dataHall: HALL, pose: STATE.pose }, 4096);
    expect(params.getAll("bench")).toEqual(["lines"]);
    expect(params.get("hall")).toBe("x");
    expect(params.getAll("a")).toEqual(["1", "2"]);
    expect(params.getAll("pos")).toEqual(["1235,160,-300"]);
    expect(params.has("select")).toBe(false);
    expect(current.get("select")).toBe("old");
  });

  it("leaves out the selection key where the query would pass the length limit", () => {
    const longKey = "k".repeat(RETURN_TO_MAX_LENGTH) as ItemKey;
    const budget = viewLinkQueryBudget("/");
    const params = encodeViewLink(new URLSearchParams(), { ...STATE, selection: longKey }, budget);
    expect(params.has("select")).toBe(false);
    expect(params.get("dataHall")).toBe(HALL);

    const without = encodeViewLink(
      new URLSearchParams(),
      { dataHall: HALL, pose: STATE.pose },
      budget,
    );
    const room = budget - `?${without}`.length - "&select=".length;
    const fits = encodeViewLink(
      new URLSearchParams(),
      { ...STATE, selection: "k".repeat(room) as ItemKey },
      budget,
    );
    expect(`/?${fits}`.length).toBe(RETURN_TO_MAX_LENGTH);
    expect(fits.has("select")).toBe(true);
    const over = encodeViewLink(
      new URLSearchParams(),
      { ...STATE, selection: "k".repeat(room + 1) as ItemKey },
      budget,
    );
    expect(over.has("select")).toBe(false);
  });
});

describe("decodeViewLink", () => {
  it("reads back what encodeViewLink wrote", () => {
    const { state, ignored } = decodeViewLink(
      new URLSearchParams(encodeViewLink(new URLSearchParams("bench"), STATE, 2048).toString()),
    );
    expect(ignored).toEqual([]);
    expect(state.dataHall).toBe(HALL);
    expect(state.selection).toBe(KEY);
    expect(state.pose?.position.x).toBeCloseTo(12.35, 9);
    expect(state.pose?.position.z).toBeCloseTo(-3, 9);
    expect(Math.abs((state.pose?.heading ?? 0) - STATE.pose.heading)).toBeLessThan(
      0.1 * (Math.PI / 180),
    );
    expect(Math.abs((state.pose?.pitch ?? 0) - STATE.pose.pitch)).toBeLessThan(
      0.1 * (Math.PI / 180),
    );
  });

  it("returns nothing for a query without View_Link parameters", () => {
    expect(decodeViewLink(new URLSearchParams("bench&hall=x"))).toEqual({ state: {}, ignored: [] });
  });

  it("names each malformed parameter and applies the others", () => {
    const { state, ignored } = decodeViewLink(
      new URLSearchParams("dataHall=&pos=1,2&heading=9.5&pitch=abc&select="),
    );
    expect(ignored).toEqual(["dataHall", "pos", "heading", "pitch", "select"]);
    expect(state).toEqual({});

    const partial = decodeViewLink(
      new URLSearchParams(`dataHall=${HALL}&pos=100,160,-50&heading=x`),
    );
    expect(partial.ignored).toEqual(["heading"]);
    expect(partial.state.dataHall).toBe(HALL);
    expect(partial.state.pose).toEqual({
      position: { x: 1, y: 1.6, z: -0.5 },
      heading: 0,
      pitch: 0,
    });
  });

  it("rejects numbers that are not whole or too long", () => {
    for (const pos of ["1,2,3,4", "1,,3", "1e3,0,0", " 1,0,0", "1234567890,0,0"]) {
      expect(decodeViewLink(new URLSearchParams({ pos })).ignored).toEqual(["pos"]);
    }
  });
});
