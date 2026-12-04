// The banner model: which Cloud_Connections show a Stale_Indicator, a last-refresh notice, or an
// Unavailable_Banner (hall-view design.md, design choice 19 and "Backend-status faults";
// Requirement 6, criteria 4 and 8; Requirement 7, criteria 1 to 3).
//
// The client shows what the Cloud_Connection_Status reports and nothing more. The statuses come
// from where the client holds them: the Layout and state of the open Data_Hall carries the status
// of its Cloud_Connection, and its `connection-status` changes keep it current, so the caller
// passes every status it holds by Cloud_Connection (`statusesOf` builds the map from the displayed
// state). The Data_Hall list carries no statuses; it gives the name of each Cloud_Connection and
// its Data_Halls, on every one of which the indicators and banners of the Cloud_Connection show
// (Req 6.4, 6.8, 7.2, 7.3).
//
// `bannerModel` is pure and is evaluated again on each received status and on the one-second
// timer against the estimated server time, so the Stale_Indicator appears and clears with time.
import type { CloudConnectionStatus, ConnectionId, DataHallId } from "@rackwalk/contract";
import type { DataHallListState } from "../state/data-hall-list.js";
import type { DisplayedState } from "../state/displayed-state.js";
import { isStale } from "./staleness.js";

/** The text shown in place of a time before the first successful refresh (design choice 19). */
export const AWAITING_FIRST_REFRESH = "awaiting first refresh";

/** The time of the last successful refresh, or none before the first one. */
export type LastRefresh = { kind: "at"; time: number } | { kind: "awaiting-first-refresh" };

/** What every indicator and banner names: the Cloud_Connection and its Data_Halls. */
export interface ConnectionRef {
  connectionId: ConnectionId;
  /** The Cloud_Connection's name from the Data_Hall list, or its identifier when none lists it. */
  connectionName: string;
  /** The Data_Halls of the Cloud_Connection in the Data_Hall list, in identifier order. */
  dataHalls: DataHallId[];
}

/** Why a Stale_Indicator shows when it is not only the age of the data (design choice 8). */
export type StaleReason = "no-reader";

/**
 * The text of the `no-reader` reason, which the Stale_Indicator and the AccountPanel show
 * (keyless-connections design choice 8, criterion 2.12).
 */
export const NO_READER_TEXT = "Nobody who can read this account is connected.";

/** The label of the control beside the `no-reader` reason that starts the Cloud_Sign_In. */
export const NO_READER_CONNECT_LABEL = "Connect";

/** The Stale_Indicator of one Cloud_Connection, with the time of its last successful refresh. */
export interface StaleIndicator extends ConnectionRef {
  lastRefresh: LastRefresh;
  /**
   * Present only for a Quick_Connect Cloud_Connection in the No_Reader state: nobody who can read
   * the account is connected (keyless-connections design choice 8, criterion 2.12). Absent for
   * every other status, so their model stays as it was.
   */
  reason?: StaleReason;
}

/**
 * The last-refresh notice of a Cloud_Connection that is not stale but whose read requests are
 * failing (Req 7.1), or that has had no successful refresh yet ("awaiting first refresh").
 */
export interface RefreshNotice extends ConnectionRef {
  lastRefresh: LastRefresh;
  readRequestsFailing: boolean;
}

/** The Unavailable_Banner of one Cloud_Connection marked Unavailable, naming it (Req 7.2). */
export interface UnavailableBanner extends ConnectionRef {
  text: string;
}

/** The indicators and banners of every Cloud_Connection whose status the client holds. */
export interface BannerModel {
  staleIndicators: StaleIndicator[];
  refreshNotices: RefreshNotice[];
  unavailableBanners: UnavailableBanner[];
}

/** The indicators and banners that one Cloud_Connection's Data_Halls show. */
export interface ConnectionBanners {
  staleIndicator?: StaleIndicator;
  refreshNotice?: RefreshNotice;
  unavailableBanner?: UnavailableBanner;
}

/** The statuses that the displayed state holds: its Cloud_Connection's, or none without one. */
export function statusesOf(
  state: DisplayedState | undefined,
): Map<ConnectionId, CloudConnectionStatus> {
  return state === undefined
    ? new Map()
    : new Map([[state.layout.connectionId, state.connectionStatus]]);
}

/** The last refresh of a status. */
export function lastRefreshOf(status: CloudConnectionStatus): LastRefresh {
  return status.lastSuccessfulRefresh === null
    ? { kind: "awaiting-first-refresh" }
    : { kind: "at", time: status.lastSuccessfulRefresh };
}

/** The text of a last refresh: the formatted time, or "awaiting first refresh". */
export function lastRefreshText(
  lastRefresh: LastRefresh,
  formatTime: (epochMs: number) => string,
): string {
  return lastRefresh.kind === "at" ? formatTime(lastRefresh.time) : AWAITING_FIRST_REFRESH;
}

/** The text of the Unavailable_Banner of the named Cloud_Connection. */
export function unavailableText(connectionName: string): string {
  return `The cloud connection ${connectionName} is unavailable.`;
}

/**
 * The indicators and banners at the estimated server time `serverNow`, each list in order of
 * Cloud_Connection name and then identifier:
 * - a Stale_Indicator for each Cloud_Connection for which `isStale` holds (Req 6.4, 6.8), or whose
 *   status carries `noReader`, then with `reason: "no-reader"` (keyless-connections Req 2.12);
 * - a refresh notice for each other Cloud_Connection whose read requests are failing or that has
 *   had no successful refresh yet (Req 7.1; design choice 19);
 * - an Unavailable_Banner for each Cloud_Connection marked Unavailable (Req 7.2, 7.3).
 */
export function bannerModel(
  list: DataHallListState,
  statuses: ReadonlyMap<ConnectionId, CloudConnectionStatus>,
  serverNow: number,
): BannerModel {
  const model: BannerModel = { staleIndicators: [], refreshNotices: [], unavailableBanners: [] };
  const refs = [...statuses.keys()].map((id) => connectionRef(list, id)).sort(compareRefs);
  for (const ref of refs) {
    const status = statuses.get(ref.connectionId);
    if (status === undefined) {
      continue;
    }
    const lastRefresh = lastRefreshOf(status);
    if (status.noReader === true) {
      // Shown at once, because the reason is known; never the Unavailable_Banner on its own
      // account (keyless-connections design choice 8).
      model.staleIndicators.push({ ...ref, lastRefresh, reason: "no-reader" });
    } else if (isStale(status, serverNow)) {
      model.staleIndicators.push({ ...ref, lastRefresh });
    } else if (status.readRequestsFailing || status.lastSuccessfulRefresh === null) {
      model.refreshNotices.push({
        ...ref,
        lastRefresh,
        readRequestsFailing: status.readRequestsFailing,
      });
    }
    if (status.unavailable) {
      model.unavailableBanners.push({ ...ref, text: unavailableText(ref.connectionName) });
    }
  }
  return model;
}

/** The indicators and banners of the model that the Data_Halls of the Cloud_Connection show. */
export function bannersOf(model: BannerModel, connectionId: ConnectionId): ConnectionBanners {
  const result: ConnectionBanners = {};
  const stale = model.staleIndicators.find((item) => item.connectionId === connectionId);
  if (stale !== undefined) {
    result.staleIndicator = stale;
  }
  const notice = model.refreshNotices.find((item) => item.connectionId === connectionId);
  if (notice !== undefined) {
    result.refreshNotice = notice;
  }
  const unavailable = model.unavailableBanners.find((item) => item.connectionId === connectionId);
  if (unavailable !== undefined) {
    result.unavailableBanner = unavailable;
  }
  return result;
}

function connectionRef(list: DataHallListState, connectionId: ConnectionId): ConnectionRef {
  let connectionName: string | undefined;
  const dataHalls: DataHallId[] = [];
  for (const summary of list.dataHalls.values()) {
    if (summary.connectionId === connectionId) {
      dataHalls.push(summary.id);
      connectionName ??= summary.connectionName;
    }
  }
  dataHalls.sort(compareText);
  return { connectionId, connectionName: connectionName ?? connectionId, dataHalls };
}

function compareRefs(a: ConnectionRef, b: ConnectionRef): number {
  return (
    compareText(a.connectionName, b.connectionName) || compareText(a.connectionId, b.connectionId)
  );
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
