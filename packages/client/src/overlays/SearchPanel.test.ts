// @vitest-environment happy-dom
// DOM tests of the search panel (hall-view tasks.md, task 14.8; Requirement 2, criteria 6, 11,
// and 12): the count of all matches, the more-results control while fewer results are shown than
// that count, the request for the next page with the cursor, and an axe check of the panel.
import type {
  ComponentKey,
  EntityKey,
  KindName,
  ProviderId,
  SearchCursor,
  SearchRecord,
  SearchResponse,
} from "@rackwalk/contract";
import { h } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  axeViolations,
  buttonByText,
  cleanUpOverlays,
  describeViolations,
  HOST_A,
  LAB_HALL,
  mount,
  overlayStore,
  query,
  textOf,
  update,
  updateAsync,
} from "../../test/support/overlay-dom.js";
import type { SearchRequest } from "../transport/backend-client.js";
import { SearchPanel } from "./SearchPanel.js";

afterEach(cleanUpOverlays);

function entityRecord(key: string, name: string): SearchRecord {
  return {
    category: "entity",
    key: key as EntityKey,
    kind: "Server_Entity" as KindName,
    name,
    providerId: key as ProviderId,
    dataHall: LAB_HALL,
    searchFields: {},
  };
}

const PORT_RECORD: SearchRecord = {
  category: "component",
  key: "c1:port-a" as ComponentKey,
  entityKey: HOST_A,
  // The record's name, not the displayed state's, labels the result (Req 2.6).
  entityName: "Lab Host A",
  panelFace: "rear",
  kind: "Port" as KindName,
  name: "port-a",
  providerId: "port-a" as ProviderId,
  dataHall: LAB_HALL,
  searchFields: {},
};

const CURSOR: SearchCursor = {
  equalsTerm: false,
  inCurrentDataHall: true,
  name: "port-a",
  providerId: "port-a",
  key: PORT_RECORD.key,
};

/** A backend whose search answers each request when the test resolves it. */
function deferredBackend() {
  const answers: ((response: SearchResponse) => void)[] = [];
  const search = vi.fn(
    (_request: SearchRequest) =>
      new Promise<SearchResponse>((resolve) => {
        answers.push(resolve);
      }),
  );
  const answer = async (response: SearchResponse): Promise<void> => {
    await updateAsync(async () => {
      answers.shift()?.(response);
      await Promise.resolve();
    });
  };
  return { backend: { search }, search, answer };
}

function results(root: HTMLElement): string[][] {
  return [...root.querySelectorAll("ul li button")].map((button) =>
    [...button.querySelectorAll(":scope > span")].map(textOf),
  );
}

describe("SearchPanel (Req 2.6, 2.11, 2.12)", () => {
  it("shows the count of all matches and the more-results control until all are shown", async () => {
    const { store } = overlayStore();
    const { backend, search, answer } = deferredBackend();
    const root = mount(h(SearchPanel, { store, backend, onRoute: vi.fn() }));
    expect(describeViolations(await axeViolations(root))).toEqual([]);

    const input = query<HTMLInputElement>(root, "input[type=search]");
    expect(textOf(query(root, `label[for="${input.id}"]`))).toBe("Name, identifier, or address");
    update(() => {
      input.value = "host";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    update(() => {
      query(root, "form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(search).toHaveBeenLastCalledWith({ term: "host", currentDataHall: LAB_HALL });

    await answer({
      results: [entityRecord("c1:host-a", "host-a"), PORT_RECORD],
      total: 3,
      nextCursor: CURSOR,
    });
    expect(textOf(query(root, "p[aria-live]"))).toBe("Showing 2 of 3 matches for “host”.");
    expect(results(root)).toEqual([
      ["host-a", "Server_Entity"],
      ["port-a on Lab Host A", "Port"],
    ]);
    const more = buttonByText(root, "Show more results");
    expect(more.disabled).toBe(false);
    expect(describeViolations(await axeViolations(root))).toEqual([]);

    update(() => more.click());
    expect(search).toHaveBeenLastCalledWith({
      term: "host",
      currentDataHall: LAB_HALL,
      cursor: CURSOR,
    });
    expect(buttonByText(root, "Loading more results…").disabled).toBe(true);

    await answer({ results: [entityRecord("c1:host-b", "host-b")], total: 3 });
    expect(textOf(query(root, "p[aria-live]"))).toBe("Showing 3 of 3 matches for “host”.");
    expect(results(root)).toHaveLength(3);
    expect(
      [...root.querySelectorAll("button")].some((b) => textOf(b).includes("more results")),
    ).toBe(false);
    expect(search).toHaveBeenCalledTimes(2);
    expect(describeViolations(await axeViolations(root))).toEqual([]);
  });

  it("states that a term has no matches and offers no more-results control", async () => {
    const { store } = overlayStore();
    const { backend, answer } = deferredBackend();
    const root = mount(h(SearchPanel, { store, backend, onRoute: vi.fn() }));
    const input = query<HTMLInputElement>(root, "input[type=search]");
    update(() => {
      input.value = "nothing";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    update(() => {
      query(root, "form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await answer({ results: [], total: 0 });
    expect(textOf(query(root, "p[aria-live]"))).toBe("No matches for “nothing”.");
    expect(root.querySelector("ul")).toBeNull();
    expect(
      [...root.querySelectorAll("button")].some((b) => textOf(b).includes("more results")),
    ).toBe(false);
  });
});
