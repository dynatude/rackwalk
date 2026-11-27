// Hands a store the Data_Hall list, the displayed state, and the change sets in the way that the
// session controller (src/transport/hall-session.ts) builds and reports them through
// `bootstrap.ts`, for tests of the store and the overlays that run without a session. The helpers
// use the same State_Sync reducers as the session.
import type { DataHallListResponse, LayoutAndState, StateSyncUpdate } from "@rackwalk/contract";
import type { AppStore } from "../../src/app/store.js";
import { applyHallPart } from "../../src/state/apply-hall-part.js";
import { applyDataHallListPart, fromDataHallListResponse } from "../../src/state/data-hall-list.js";
import { fromLayoutAndState } from "../../src/state/displayed-state.js";

/** The session received a Data_Hall list response. */
export function receiveList(store: AppStore, response: DataHallListResponse): void {
  store.setDataHallList(fromDataHallListResponse(response));
}

/** The session loaded the Layout and state; the result of `store.setDisplayedState`. */
export function receiveHall(store: AppStore, response: LayoutAndState): boolean {
  return store.setDisplayedState(fromLayoutAndState(response));
}

/**
 * The session applied a State_Sync update: each `data-hall-list` part to the list, each `hall`
 * part of the displayed Data_Hall to the displayed state in place, and then the whole update.
 */
export function receiveUpdate(store: AppStore, update: StateSyncUpdate): void {
  for (const part of update.parts) {
    if (part.kind === "data-hall-list") {
      const list = store.dataHallList.peek();
      if (list !== null) store.setDataHallList(applyDataHallListPart(list, part));
    } else if (part.kind === "hall") {
      const state = store.displayed.peek();
      if (state !== null && state.dataHallId === part.dataHall) {
        store.applyHallChange(state, applyHallPart(state, part));
      }
    }
  }
  store.takeUpdate(update);
}
