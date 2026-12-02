// Feature: hall-polish, Property 28: View_Link round-trips through the query string.
// For all Data_Halls, poses in the Walkable_Area, and selections, writing a View_Link and reading
// it back gives the same Data_Hall and selection and a pose within 1 centimetre and 0.1 degree;
// the codec keeps every other query parameter unchanged, caps the path and query at 2,048
// characters by leaving out the selection key, and writes no parameter into the page as markup.
//
// **Validates: Requirements 18.2, 18.8, 18.10, 18.11**
//
// The View_Link is written into a page address `${pathname}?${query}` with the budget of
// `viewLinkQueryBudget(pathname)`, and read back from `new URL(address).searchParams`, as the
// Rackwalk_Client reads `location.search` after the sign-in returns the User to the address.
//
// - Round trip (18.10): the decoded Data_Hall is the written one, each position coordinate is
//   within 1 cm, the heading and the pitch are within 0.1°, no parameter is reported malformed,
//   and the selection is the written key exactly when it fits.
// - Other parameters (18.2): the parameters of the query whose names are not View_Link names,
//   `bench` among them, come back in the same order with the same values, and the input query is
//   not changed. Each View_Link parameter appears once.
// - Length (18.8): the oracle builds the address with the selection key from the written
//   parameters without it; the codec keeps the key exactly when that address is at most 2,048
//   characters long, and the address is then at most 2,048 long. A second case puts the key
//   exactly at the limit and one character past it.
// - Data, not markup (18.11): `document` and `window` are replaced by traps that throw on any
//   use, so the codec touches no page, and keys that hold markup come back as the same text.
import type { ItemKey } from "@rackwalk/contract";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { arbPathname, arbQuery, arbViewLinkState } from "../../test/support/arb/view-link.js";
import {
  decodeViewLink,
  encodeViewLink,
  VIEW_LINK_PARAMETERS,
  type ViewLinkState,
  viewLinkQueryBudget,
} from "./view-link.js";

/** The longest return path that `GET /auth/sign-in?returnTo=` keeps (Req 18.8). */
const LIMIT = 2048;
const CENTIMETRE = 0.01;
const TENTH_DEGREE = (0.1 * Math.PI) / 180;
const EPS = 1e-9;
const ORIGIN = "https://rackwalk.test";
const NAMES: ReadonlySet<string> = new Set(Object.values(VIEW_LINK_PARAMETERS));
const SELECT = VIEW_LINK_PARAMETERS.selection;

/** An object whose every use throws, standing in for the page. */
function trap(name: string): object {
  const fail = (): never => {
    throw new Error(`the View_Link codec used ${name}`);
  };
  return new Proxy({}, { get: fail, set: fail, has: fail, ownKeys: fail, apply: fail });
}

/** The parameters whose names are not View_Link names, in order. */
function others(params: URLSearchParams): [string, string][] {
  return [...params].filter(([name]) => !NAMES.has(name));
}

/** The page address with the selection key `key` added to the written parameters without one. */
function addressWithSelection(pathname: string, base: URLSearchParams, key: ItemKey): string {
  return `${pathname}?${base.toString()}&${new URLSearchParams([[SELECT, key]]).toString()}`;
}

interface Outcome {
  kept: boolean;
  dropped: boolean;
  bench: boolean;
}

function check(state: ViewLinkState, query: string, pathname: string): Outcome {
  const current = new URLSearchParams(query);
  const before = current.toString();
  const budget = viewLinkQueryBudget(pathname);
  expect(budget).toBe(LIMIT - pathname.length);

  const written = encodeViewLink(current, state, budget);

  // 18.2: the input is unchanged and every other parameter comes back as it was.
  expect(current.toString()).toBe(before);
  expect(others(written)).toEqual(others(current));
  for (const name of NAMES) {
    if (name !== SELECT) expect(written.getAll(name).length, name).toBe(1);
  }
  expect(written.getAll(SELECT).length).toBeLessThanOrEqual(1);

  // 18.8: the oracle for keeping the selection key, from the written parameters without it.
  const base = new URLSearchParams(written);
  base.delete(SELECT);
  const address = `${pathname}?${written.toString()}`;
  const fits =
    state.selection !== undefined &&
    addressWithSelection(pathname, base, state.selection).length <= LIMIT;
  expect(written.has(SELECT)).toBe(fits);
  if (fits || `${pathname}?${base.toString()}`.length <= LIMIT) {
    expect(address.length).toBeLessThanOrEqual(LIMIT);
  }

  // 18.10: read back from the page address.
  const url = new URL(`${ORIGIN}${address}`);
  expect(url.pathname).toBe(pathname);
  const { state: read, ignored } = decodeViewLink(url.searchParams);
  expect(ignored).toEqual([]);
  expect(read.dataHall).toBe(state.dataHall);
  expect(read.selection).toBe(fits ? state.selection : undefined);
  const pose = read.pose;
  expect(pose).toBeDefined();
  if (pose === undefined) return { kept: fits, dropped: false, bench: false };
  for (const axis of ["x", "y", "z"] as const) {
    expect(Math.abs(pose.position[axis] - state.pose.position[axis]), axis).toBeLessThanOrEqual(
      CENTIMETRE + EPS,
    );
  }
  expect(Math.abs(pose.heading - state.pose.heading)).toBeLessThanOrEqual(TENTH_DEGREE + EPS);
  expect(Math.abs(pose.pitch - state.pose.pitch)).toBeLessThanOrEqual(TENTH_DEGREE + EPS);

  return {
    kept: fits,
    dropped: state.selection !== undefined && !fits,
    bench: current.has("bench"),
  };
}

describe("Feature: hall-polish, Property 28: View_Link round-trips through the query string", () => {
  beforeEach(() => {
    vi.stubGlobal("document", trap("document"));
    vi.stubGlobal("window", trap("window"));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads back the Data_Hall, the pose, and the selection, keeps other parameters, and caps the length", () => {
    let kept = 0;
    let dropped = 0;
    let bench = 0;
    fc.assert(
      fc.property(arbViewLinkState, arbQuery, arbPathname, (state, query, pathname) => {
        const outcome = check(state, query, pathname);
        if (outcome.kept) kept += 1;
        if (outcome.dropped) dropped += 1;
        if (outcome.bench) bench += 1;
      }),
      { numRuns: 300 },
    );
    // The runs must keep long selection keys and leave them out, with `bench` in the query.
    expect(kept).toBeGreaterThan(0);
    expect(dropped).toBeGreaterThan(0);
    expect(bench).toBeGreaterThan(0);
  });

  it("keeps a selection key that reaches the limit exactly and leaves out one a character longer", () => {
    fc.assert(
      fc.property(
        arbViewLinkState,
        arbQuery,
        arbPathname,
        fc.constantFrom(-1, 0, 1),
        (drawn, query, pathname, delta) => {
          const { selection: _unused, ...withoutSelection } = drawn;
          const current = new URLSearchParams(query);
          const budget = viewLinkQueryBudget(pathname);
          const base = encodeViewLink(current, withoutSelection, budget);
          const room = LIMIT - `${pathname}?${base.toString()}&${SELECT}=`.length;
          fc.pre(room + delta >= 1);
          const selection = "k".repeat(room + delta) as ItemKey;
          const written = encodeViewLink(current, { ...withoutSelection, selection }, budget);
          const address = `${pathname}?${written.toString()}`;
          expect(written.has(SELECT)).toBe(delta <= 0);
          expect(address.length).toBe(
            delta <= 0 ? LIMIT + delta : LIMIT - room - `&${SELECT}=`.length,
          );
          check({ ...withoutSelection, selection }, query, pathname);
        },
      ),
      { numRuns: 200 },
    );
  });
});
