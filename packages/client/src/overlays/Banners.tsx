// The banners of the Hall_View (hall-view tasks.md, task 14.4; design choice 19; Requirement 6,
// criteria 4, 5, and 8; Requirement 7, criteria 1 to 3):
// - the Disconnected_Banner while the State_Sync socket is not connected (Req 6.5);
// - the Stale_Indicator of the current Data_Hall's Cloud_Connection, with the time of its last
//   successful refresh, while the last successful refresh is older than the Staleness_Threshold
//   (Req 6.4, 6.8);
// - the refresh notice with the time of the last successful refresh while read requests to that
//   Cloud_Connection are failing, or before its first refresh (Req 7.1);
// - the Unavailable_Banner naming the Cloud_Connection while it is marked Unavailable (Req 7.2, 7.3).
//
// The store evaluates the banner model again on each received status and on its one-second timer
// against the estimated server time, so each banner appears and clears without further work here.
// Every Data_Hall of a Cloud_Connection shows that Cloud_Connection's banners; the Data_Hall shown
// is the current one, so the banners are those of its Cloud_Connection.
// - in the No_Reader state of a Quick_Connect Cloud_Connection, the Stale_Indicator with "Nobody
//   who can read this account is connected." beside the time of the last refresh (or "awaiting
//   first refresh"), and a "Connect" control that starts its Cloud_Sign_In (keyless-connections
//   design choice 8, criterion 2.12). No_Reader never shows the Unavailable_Banner.
import type { ConnectionId } from "@rackwalk/contract";
import type { CSSProperties, JSX } from "preact";
import type { AppStore } from "../app/store.js";
import {
  bannersOf,
  type ConnectionBanners,
  type LastRefresh,
  lastRefreshText,
  NO_READER_CONNECT_LABEL,
  NO_READER_TEXT,
} from "../status/banners.js";
import {
  BUTTON_STYLE,
  ERROR_BANNER_STYLE,
  NOTICE_STYLE,
  OVERLAY_CLASS,
  WARNING_BANNER_STYLE,
} from "./styles.js";

export interface BannersProps {
  store: AppStore;
  /** Formats an epoch-millisecond time; defaults to the browser's local date and time. */
  formatTime?: (epochMs: number) => string;
  /**
   * Starts the Cloud_Sign_In of the Cloud_Connection, `AccountController.startSignIn`, for the
   * "Connect" control beside the `no-reader` reason (keyless-connections design choice 8).
   */
  onConnect?: (connectionId: ConnectionId) => void;
}

/** The id of the `no-reader` text, which the "Connect" control references. */
const NO_READER_TEXT_ID = "rw-banner-no-reader";

function defaultFormatTime(epochMs: number): string {
  return new Date(epochMs).toLocaleString();
}

/**
 * While a banner shows, the banners take the free width of their line in the top bar and wrap
 * their text there, so the search field stays on the first line beside them and the pinned
 * controls below keep their room at 1366×768 (hall-polish task 22.11; Requirement 11, criterion 5).
 * Narrower than 240 px, they take a line of their own.
 */
const SHOWN_STYLE: CSSProperties = { flex: "1 1 0", minWidth: "min(240px, 100%)" };

/** The banners; see the file header. */
export function Banners({
  store,
  formatTime = defaultFormatTime,
  onConnect,
}: BannersProps): JSX.Element {
  const connected = store.connected.value;
  const model = store.bannerModel.value;
  const current = store.currentDataHall.value;
  const summary = current === null ? undefined : store.dataHallList.value?.dataHalls.get(current);
  const banners: ConnectionBanners =
    summary === undefined ? {} : bannersOf(model, summary.connectionId);
  const stale = banners.staleIndicator;
  const refreshed = (lastRefresh: LastRefresh): string =>
    `Last successful refresh: ${lastRefreshText(lastRefresh, formatTime)}.`;
  const shown =
    !connected ||
    banners.unavailableBanner !== undefined ||
    banners.staleIndicator !== undefined ||
    banners.refreshNotice !== undefined;

  return (
    <div class={OVERLAY_CLASS} style={shown ? SHOWN_STYLE : undefined}>
      <div role="alert">
        {connected ? null : (
          <p style={ERROR_BANNER_STYLE}>
            The connection to the Rackwalk backend is lost. The data shown may be out of date.
          </p>
        )}
        {banners.unavailableBanner === undefined ? null : (
          <p style={ERROR_BANNER_STYLE}>{banners.unavailableBanner.text}</p>
        )}
      </div>
      <div role="status">
        {stale === undefined ? null : stale.reason === "no-reader" ? (
          <p id={NO_READER_TEXT_ID} style={WARNING_BANNER_STYLE}>
            {`${stale.connectionName}: ${NO_READER_TEXT} `}
            {refreshed(stale.lastRefresh)}
          </p>
        ) : (
          <p style={WARNING_BANNER_STYLE}>
            {`The data of ${stale.connectionName} is stale. `}
            {refreshed(stale.lastRefresh)}
          </p>
        )}
        {banners.refreshNotice === undefined ? null : (
          <p style={NOTICE_STYLE}>
            {banners.refreshNotice.readRequestsFailing
              ? `Reading from ${banners.refreshNotice.connectionName} is failing; the last known data is shown. `
              : `Waiting for the first refresh of ${banners.refreshNotice.connectionName}. `}
            {refreshed(banners.refreshNotice.lastRefresh)}
          </p>
        )}
      </div>
      {/* Outside the live region, so the control is not part of what is spoken. */}
      {stale?.reason !== "no-reader" || onConnect === undefined ? null : (
        <button
          type="button"
          style={BUTTON_STYLE}
          aria-describedby={NO_READER_TEXT_ID}
          onClick={() => onConnect(stale.connectionId)}
        >
          {NO_READER_CONNECT_LABEL}
        </button>
      )}
    </div>
  );
}
