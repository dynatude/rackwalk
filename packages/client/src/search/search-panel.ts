// The search panel model (hall-view design.md, "Search display (client)"; design choice 24;
// Requirement 2, criteria 6, 11, and 12).
//
// The backend orders and pages the search. The panel holds the term, the current Data_Hall that
// the search orders by, the results shown so far, the count of all matches (`total`), and the
// keyset cursor of the next page. It is a pure reducer: each transition returns a new state and
// changes none of its inputs; a transition that changes nothing returns the state it was given, so
// the shell can tell "unchanged" by identity.
//
// - `startSearch` begins a new term and clears the results. It records the request to send in
//   `pending`; a term that is empty after trimming starts no search.
// - `requestMore` records the request for the next page, with the encoded cursor, while more
//   results are available: fewer shown than the total and a cursor to continue from (Req 2.11,
//   2.12).
// - `receivePage` appends a page only when it answers the pending request: same term, same
//   current Data_Hall, and same cursor. A late page for an older term, or a second answer to a
//   request already answered, is ignored, so pages of different terms never mix.
// - `requestFailed` drops the pending request, so the User can request again.
//
// The Data_Hall of a search stays the one it started with, also for its later pages, because the
// cursor's `inCurrentDataHall` refers to that Data_Hall.
//
// Each result is labelled with its kind (Host, VM, an Extension entity kind, or the Component_Kind)
// and, for a Component, the name of the entity that it belongs to (Req 2.6), which the Component
// record carries (`entityName`), so a Component in a Data_Hall that is not open is labelled too.
//
// Pure: no I/O, no DOM, and the inputs are not changed.
import {
  type DataHallId,
  encodeSearchCursor,
  type KindName,
  type SearchCursor,
  type SearchRecord,
  type SearchResponse,
} from "@rackwalk/contract";

/** One request of the search route: the term, the current Data_Hall, and the encoded cursor. */
export interface SearchRequest {
  readonly term: string;
  /** The current Data_Hall, whose matches come first (Req 2.10); absent while none is open. */
  readonly dataHall?: DataHallId;
  /** The encoded cursor (`encodeSearchCursor`) of the page to continue; absent for the first page. */
  readonly cursor?: string;
}

export interface SearchPanelState {
  /** The term of the current search; empty while there is none. */
  readonly term: string;
  /** The current Data_Hall at the start of the search, which every page of it is ordered by. */
  readonly dataHall?: DataHallId;
  /** The results shown so far, in the order of the pages. */
  readonly results: readonly SearchRecord[];
  /** The count of all matches of the term, as the latest page gives it. */
  readonly total: number;
  /** The cursor of the next page; absent when no page follows. */
  readonly nextCursor?: SearchCursor;
  /** Whether the first page of the term has arrived. */
  readonly loaded: boolean;
  /** The request whose page the panel waits for; absent while it waits for none. */
  readonly pending?: SearchRequest;
}

/** One result as the panel lists it (Req 2.6). */
export interface SearchResultEntry {
  readonly record: SearchRecord;
  /** The result's kind: Host, VM, an Extension entity kind, or the Component_Kind. */
  readonly kind: KindName;
  readonly name: string;
  /** For a Component, the name of the entity that it belongs to; absent for an entity. */
  readonly entityName?: string;
}

/** The panel without a search. */
export const EMPTY_SEARCH_PANEL: SearchPanelState = Object.freeze({
  term: "",
  results: Object.freeze([]) as readonly SearchRecord[],
  total: 0,
  loaded: false,
});

/**
 * Starts a search for `term`, ordered with `currentDataHall` first, and clears the results. The
 * request to send is in `pending`. A term that is empty after trimming gives the empty panel.
 */
export function startSearch(
  term: string,
  currentDataHall: DataHallId | undefined,
): SearchPanelState {
  if (term.trim() === "") {
    return EMPTY_SEARCH_PANEL;
  }
  const pending: SearchRequest =
    currentDataHall === undefined ? { term } : { term, dataHall: currentDataHall };
  return {
    term,
    ...(currentDataHall === undefined ? {} : { dataHall: currentDataHall }),
    results: [],
    total: 0,
    loaded: false,
    pending,
  };
}

/**
 * Whether the more-results control is offered: fewer results are shown than the count of all
 * matches, and the latest page gave a cursor to continue from (Req 2.12). Without a cursor no
 * further page can be requested, so all matches that can be shown are shown and the control goes.
 */
export function moreAvailable(state: SearchPanelState): boolean {
  return state.loaded && state.nextCursor !== undefined && state.results.length < state.total;
}

/** The encoded cursor for the next page's request, or undefined when no page follows. */
export function nextCursorParameter(state: SearchPanelState): string | undefined {
  return state.nextCursor === undefined ? undefined : encodeSearchCursor(state.nextCursor);
}

/**
 * Records the request for the next page (Req 2.11). It changes nothing while no more results are
 * available (which includes a latest page without a cursor) or while a request is pending.
 */
export function requestMore(state: SearchPanelState): SearchPanelState {
  const cursor = nextCursorParameter(state);
  if (!moreAvailable(state) || state.pending !== undefined || cursor === undefined) {
    return state;
  }
  const pending: SearchRequest =
    state.dataHall === undefined
      ? { term: state.term, cursor }
      : { term: state.term, dataHall: state.dataHall, cursor };
  return { ...state, pending };
}

function sameRequest(a: SearchRequest, b: SearchRequest): boolean {
  return a.term === b.term && a.dataHall === b.dataHall && a.cursor === b.cursor;
}

/**
 * Appends the page that answers `request`, and takes its total and next cursor. A page that does
 * not answer the pending request, such as a late page for an older term, changes nothing.
 */
export function receivePage(
  state: SearchPanelState,
  request: SearchRequest,
  response: SearchResponse,
): SearchPanelState {
  if (state.pending === undefined || !sameRequest(state.pending, request)) {
    return state;
  }
  const { pending: _answered, nextCursor: _previous, ...rest } = state;
  return {
    ...rest,
    results: [...state.results, ...response.results],
    total: response.total,
    ...(response.nextCursor === undefined ? {} : { nextCursor: response.nextCursor }),
    loaded: true,
  };
}

/** Drops the pending request when it is `request`, so the User can request again. */
export function requestFailed(state: SearchPanelState, request: SearchRequest): SearchPanelState {
  if (state.pending === undefined || !sameRequest(state.pending, request)) {
    return state;
  }
  const { pending: _failed, ...rest } = state;
  return rest;
}

/**
 * The shown results, each labelled with its kind and, for a Component, the name of its entity as
 * the record carries it (Req 2.6).
 */
export function labelResults(state: SearchPanelState): SearchResultEntry[] {
  return state.results.map((record) =>
    record.category === "entity"
      ? { record, kind: record.kind, name: record.name }
      : { record, kind: record.kind, name: record.name, entityName: record.entityName },
  );
}
