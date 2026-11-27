// The Reduced_Detail_Mode offer and its active indicator (hall-view tasks.md, task 14.4; design
// choice 17; Requirement 8, criteria 4, 5, 7, and 8).
//
// The frame loop feeds `FpsMonitor`; when it fires and `ReducedDetailOffer.tryOffer()` allows the
// once-per-Session offer, the shell calls `store.markReducedDetailOffered()`. `ReducedDetailOfferPanel`
// then shows the offer until the User answers it. The answer is kept per store, so a remount of the
// overlay does not show the offer again in the same Session (Req 8.8). Only the User's choice turns
// the mode on: accepting calls `onAccept`, which stores the choice in the Rackwalk_Settings and
// tells the renderer (Req 8.5). Declining changes nothing.
//
// `ReducedDetailIndicator` states that the Reduced_Detail_Mode is active while it is (Req 8.7).
import { type Signal, signal } from "@preact/signals";
import type { JSX } from "preact";
import type { AppStore } from "../app/store.js";
import { BUTTON_STYLE, HEADING_STYLE, NOTICE_STYLE, OVERLAY_CLASS, textStyle } from "./styles.js";

const answered = new WeakMap<AppStore, Signal<boolean>>();

/** Whether the User has answered the offer of this store's Session. */
function answeredSignal(store: AppStore): Signal<boolean> {
  let flag = answered.get(store);
  if (flag === undefined) {
    flag = signal(false);
    answered.set(store, flag);
  }
  return flag;
}

export interface ReducedDetailOfferPanelProps {
  store: AppStore;
  /** Whether the Reduced_Detail_Mode is on already; the offer is not shown then. */
  active: boolean;
  /** The User turns the Reduced_Detail_Mode on. */
  onAccept: () => void;
}

const OFFER_HEADING_ID = "rw-reduced-detail-offer-heading";

/** The offer of the Reduced_Detail_Mode; renders nothing while it is not to be shown. */
export function ReducedDetailOfferPanel({
  store,
  active,
  onAccept,
}: ReducedDetailOfferPanelProps): JSX.Element | null {
  const done = answeredSignal(store);
  if (!store.reducedDetailOffered.value || done.value || active) return null;
  return (
    <section class={OVERLAY_CLASS} style={NOTICE_STYLE} aria-labelledby={OFFER_HEADING_ID}>
      <h2 id={OFFER_HEADING_ID} style={{ ...HEADING_STYLE, ...textStyle("notification-text") }}>
        The hall view is running slowly
      </h2>
      <p style={{ margin: "4px 0" }}>
        Turn on reduced detail to draw the hall with fewer details and raise the frame rate. You can
        change this later in the settings.
      </p>
      <div style={{ display: "flex", gap: "6px" }}>
        <button
          type="button"
          style={BUTTON_STYLE}
          onClick={() => {
            done.value = true;
            onAccept();
          }}
        >
          Turn on reduced detail
        </button>
        <button
          type="button"
          style={BUTTON_STYLE}
          onClick={() => {
            done.value = true;
          }}
        >
          Not now
        </button>
      </div>
    </section>
  );
}

export interface ReducedDetailIndicatorProps {
  /** Whether the Reduced_Detail_Mode is active. */
  active: boolean;
}

/** The indicator that the Reduced_Detail_Mode is active; renders nothing while it is not. */
export function ReducedDetailIndicator({
  active,
}: ReducedDetailIndicatorProps): JSX.Element | null {
  if (!active) return null;
  return (
    <p class={OVERLAY_CLASS} style={NOTICE_STYLE} role="status">
      Reduced detail is on.
    </p>
  );
}
