// The search panel (hall-view tasks.md, task 14.4; design choice 24; Requirement 2, criteria 6, 7,
// 9, 11, and 12).
//
// The panel state lives in the store (`searchPanel`) and changes only through the pure reducer of
// `search/search-panel.ts`: submitting the form starts a search ordered by the current Data_Hall,
// the more-results control requests the next page while fewer results are shown than the count of
// all matches (Req 2.11, 2.12), and each answer goes through `receivePage`, which drops a late
// page of an older term. The backend orders and pages the search; this component only sends the
// pending request through `backend.search` and hands back the answer.
//
// Each result is a button labelled with its name, its kind, and, for a Component, the name of its
// entity, which the Component's record carries (Req 2.6). Selecting one routes it with `routeSearchResult` (design choice 23) and hands
// the route to `onRoute`, which opens the Data_Hall, moves the camera, and selects, or shows the
// details panel (Req 2.7, 2.9, 5.25).
import type { SearchRecord } from "@rackwalk/contract";
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import type { AppStore } from "../app/store.js";
import { routeSearchResult, type SearchRoute } from "../search/route-result.js";
import {
  labelResults,
  moreAvailable,
  receivePage,
  requestFailed,
  requestMore,
  type SearchPanelState,
  startSearch,
} from "../search/search-panel.js";
import type { BackendClient, SearchRequest } from "../transport/backend-client.js";
import {
  BUTTON_STYLE,
  ERROR_STYLE,
  LIST_STYLE,
  MUTED_STYLE,
  OVERLAY_CLASS,
  PANEL_STYLE,
  ROW_BUTTON_STYLE,
  textStyle,
  VISUALLY_HIDDEN,
} from "./styles.js";

export interface SearchPanelProps {
  store: AppStore;
  backend: Pick<BackendClient, "search">;
  /** Carries out the route of a selected result (design choice 23). */
  onRoute: (route: SearchRoute, record: SearchRecord) => void;
}

const HEADING_ID = "rw-search-heading";
const INPUT_ID = "rw-search-input";

/** The search panel; see the file header. */
export function SearchPanel({ store, backend, onRoute }: SearchPanelProps): JSX.Element {
  const [draft, setDraft] = useState("");
  const [failed, setFailed] = useState(false);
  const panel = store.searchPanel.value;

  const send = (state: SearchPanelState): void => {
    const pending = state.pending;
    if (pending === undefined) return;
    // The panel encodes the cursor for its own bookkeeping; the backend client takes it decoded.
    const cursor = pending.cursor === undefined ? undefined : state.nextCursor;
    const request: SearchRequest = {
      term: pending.term,
      ...(pending.dataHall === undefined ? {} : { currentDataHall: pending.dataHall }),
      ...(cursor === undefined ? {} : { cursor }),
    };
    backend.search(request).then(
      (response) => store.setSearchPanel(receivePage(store.searchPanel.peek(), pending, response)),
      () => {
        const before = store.searchPanel.peek();
        const after = requestFailed(before, pending);
        if (after !== before) {
          store.setSearchPanel(after);
          setFailed(true);
        }
      },
    );
  };

  const submit = (event: Event): void => {
    event.preventDefault();
    setFailed(false);
    const next = startSearch(draft, store.currentDataHall.peek() ?? undefined);
    store.setSearchPanel(next);
    send(next);
  };

  const more = (): void => {
    setFailed(false);
    const before = store.searchPanel.peek();
    const next = requestMore(before);
    if (next === before) return;
    store.setSearchPanel(next);
    send(next);
  };

  const choose = (record: SearchRecord): void => {
    const route = routeSearchResult(
      record,
      store.declarations.peek(),
      store.currentDataHall.peek() ?? undefined,
    );
    onRoute(route, record);
  };

  const entries = labelResults(panel);
  const searching = panel.pending !== undefined;

  const status =
    panel.term === ""
      ? ""
      : !panel.loaded
        ? searching
          ? `Searching for “${panel.term}”…`
          : ""
        : panel.total === 0
          ? `No matches for “${panel.term}”.`
          : `Showing ${entries.length} of ${panel.total} matches for “${panel.term}”.`;

  // The pinned search is one line in the top bar (hall-polish task 22.11; Req 11.5): the heading
  // names the panel for screen readers, the field's label names it for everyone, and the live
  // status takes no space while it is empty.
  return (
    <section class={OVERLAY_CLASS} style={PANEL_STYLE} aria-labelledby={HEADING_ID}>
      <h2 id={HEADING_ID} style={VISUALLY_HIDDEN}>
        Search
      </h2>
      <search>
        <form onSubmit={submit} style={{ display: "flex", gap: "6px" }}>
          <label for={INPUT_ID} style={textStyle("panel-text")}>
            Name, identifier, or address
          </label>
          <input
            id={INPUT_ID}
            type="search"
            value={draft}
            onInput={(event) => setDraft(event.currentTarget.value)}
            style={{ ...textStyle("control-text"), font: "inherit", minWidth: 0, flex: "1 1 auto" }}
          />
          <button type="submit" style={BUTTON_STYLE}>
            Search
          </button>
        </form>
      </search>
      <p style={status === "" ? { ...MUTED_STYLE, margin: 0 } : MUTED_STYLE} aria-live="polite">
        {status}
      </p>
      {failed ? <p style={ERROR_STYLE}>The search failed. Try again.</p> : null}
      {entries.length > 0 ? (
        <ul style={LIST_STYLE}>
          {entries.map((entry) => (
            <li key={entry.record.key}>
              <button type="button" style={ROW_BUTTON_STYLE} onClick={() => choose(entry.record)}>
                <span>
                  {entry.name}
                  {entry.entityName === undefined ? "" : ` on ${entry.entityName}`}
                </span>
                <span style={textStyle("control-text")}>{entry.kind}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {moreAvailable(panel) ? (
        <button type="button" style={BUTTON_STYLE} disabled={searching} onClick={more}>
          {searching ? "Loading more results…" : "Show more results"}
        </button>
      ) : null}
    </section>
  );
}
