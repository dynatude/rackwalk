// Example-based tests of the search panel model (hall-view tasks.md, task 11.3; design choice 24;
// Requirement 2, criteria 6, 11, and 12).
import {
  type ComponentKey,
  type ComponentSearchRecord,
  type DataHallId,
  type EntityKey,
  type EntitySearchRecord,
  encodeSearchCursor,
  type KindName,
  type ProviderId,
  type SearchCursor,
  type SearchResponse,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  EMPTY_SEARCH_PANEL,
  labelResults,
  moreAvailable,
  nextCursorParameter,
  receivePage,
  requestFailed,
  requestMore,
  type SearchPanelState,
  type SearchRequest,
  startSearch,
} from "./search-panel.js";

const hallA = "c1:region-a" as DataHallId;

function host(n: number): EntitySearchRecord {
  return {
    category: "entity",
    key: `c1:host-${n}` as EntityKey,
    kind: "Host" as KindName,
    name: `web-${n}`,
    providerId: `host-${n}` as ProviderId,
    dataHall: hallA,
    searchFields: {},
  };
}

function port(entity: number, entityName = `web-${entity}`, n = entity): ComponentSearchRecord {
  return {
    category: "component",
    key: `c1:port-${n}` as ComponentKey,
    kind: "Port" as KindName,
    name: "eth0",
    providerId: `port-${n}` as ProviderId,
    dataHall: hallA,
    searchFields: {},
    entityKey: `c1:host-${entity}` as EntityKey,
    entityName,
    panelFace: "rear",
  };
}

function cursorAfter(n: number): SearchCursor {
  return {
    equalsTerm: false,
    inCurrentDataHall: true,
    name: `web-${n}`,
    providerId: `host-${n}`,
    key: `c1:host-${n}` as EntityKey,
  };
}

function page(from: number, count: number, total: number, more: boolean): SearchResponse {
  const results = Array.from({ length: count }, (_, i) => host(from + i));
  return more ? { results, total, nextCursor: cursorAfter(from + count - 1) } : { results, total };
}

function pendingOf(state: SearchPanelState): SearchRequest {
  if (state.pending === undefined) {
    throw new Error("no pending request");
  }
  return state.pending;
}

describe("startSearch", () => {
  it("records the first request with the term and the current Data_Hall", () => {
    const state = startSearch("web", hallA);
    expect(state.pending).toEqual({ term: "web", dataHall: hallA });
    expect(state.results).toEqual([]);
    expect(moreAvailable(state)).toBe(false);
  });

  it("leaves the Data_Hall out while none is open", () => {
    expect(startSearch("web", undefined).pending).toEqual({ term: "web" });
  });

  it("gives the empty panel for a blank term", () => {
    expect(startSearch("  ", hallA)).toBe(EMPTY_SEARCH_PANEL);
  });
});

describe("paging", () => {
  it("shows the total and offers more while fewer results are shown (Req 2.12)", () => {
    const started = startSearch("web", hallA);
    const first = receivePage(started, pendingOf(started), page(0, 100, 150, true));
    expect(first.results).toHaveLength(100);
    expect(first.total).toBe(150);
    expect(first.pending).toBeUndefined();
    expect(moreAvailable(first)).toBe(true);
    expect(nextCursorParameter(first)).toBe(encodeSearchCursor(cursorAfter(99)));
  });

  it("requests the next page with the encoded cursor and appends it (Req 2.11)", () => {
    const started = startSearch("web", hallA);
    const first = receivePage(started, pendingOf(started), page(0, 100, 150, true));
    const asking = requestMore(first);
    expect(asking.pending).toEqual({
      term: "web",
      dataHall: hallA,
      cursor: encodeSearchCursor(cursorAfter(99)),
    });
    expect(requestMore(asking)).toBe(asking);
    const second = receivePage(asking, pendingOf(asking), page(100, 50, 150, false));
    expect(second.results.map((r) => r.name)).toEqual(
      Array.from({ length: 150 }, (_, i) => `web-${i}`),
    );
    expect(second.nextCursor).toBeUndefined();
    expect(moreAvailable(second)).toBe(false);
    expect(requestMore(second)).toBe(second);
  });

  it("hides the control when the last page gives no cursor, even below the total (Req 2.12)", () => {
    const started = startSearch("web", hallA);
    const first = receivePage(started, pendingOf(started), page(0, 100, 150, false));
    expect(first.results).toHaveLength(100);
    expect(first.total).toBe(150);
    expect(moreAvailable(first)).toBe(false);
    expect(requestMore(first)).toBe(first);
  });

  it("hides the control at the total even when the page gives a cursor (Req 2.12)", () => {
    const started = startSearch("web", hallA);
    const first = receivePage(started, pendingOf(started), page(0, 100, 100, true));
    expect(moreAvailable(first)).toBe(false);
    expect(requestMore(first)).toBe(first);
  });

  it("ignores a late page for an older term", () => {
    const old = startSearch("we", hallA);
    const oldRequest = pendingOf(old);
    const current = startSearch("web", hallA);
    expect(receivePage(current, oldRequest, page(0, 3, 3, false))).toBe(current);
  });

  it("ignores a second answer to a request already answered", () => {
    const started = startSearch("web", hallA);
    const request = pendingOf(started);
    const first = receivePage(started, request, page(0, 100, 150, true));
    expect(receivePage(first, request, page(0, 100, 150, true))).toBe(first);
  });

  it("drops a failed request so the User can request again", () => {
    const started = startSearch("web", hallA);
    const first = receivePage(started, pendingOf(started), page(0, 100, 150, true));
    const asking = requestMore(first);
    const failed = requestFailed(asking, pendingOf(asking));
    expect(failed.pending).toBeUndefined();
    expect(requestMore(failed).pending).toEqual(asking.pending);
  });
});

describe("labelResults", () => {
  it("labels each result with its kind and a Component with its entity's name (Req 2.6)", () => {
    const started = startSearch("eth", hallA);
    // host-1 is in no shown result and in no open Data_Hall; its record carries the name.
    const state = receivePage(started, pendingOf(started), {
      results: [port(1, "db-1"), port(2), host(2)],
      total: 3,
    });
    const entries = labelResults(state);
    expect(entries.map(({ kind, name, entityName }) => ({ kind, name, entityName }))).toEqual([
      { kind: "Port", name: "eth0", entityName: "db-1" },
      { kind: "Port", name: "eth0", entityName: "web-2" },
      { kind: "Host", name: "web-2", entityName: undefined },
    ]);
    expect("entityName" in (entries[2] ?? {})).toBe(false);
  });

  it("labels each page's Components with the name that the page gives, after a rename", () => {
    const started = startSearch("eth", hallA);
    const first = receivePage(started, pendingOf(started), {
      results: [port(1, "db-1", 1)],
      total: 2,
      nextCursor: cursorAfter(1),
    });
    const asking = requestMore(first);
    const second = receivePage(asking, pendingOf(asking), {
      results: [port(1, "db-1-renamed", 2)],
      total: 2,
    });
    expect(labelResults(second).map(({ entityName }) => entityName)).toEqual([
      "db-1",
      "db-1-renamed",
    ]);
  });
});
