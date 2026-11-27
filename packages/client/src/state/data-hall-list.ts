// The Data_Hall list that the Hall_Selector shows (hall-view design.md, Data Models,
// "DataHallListState"; Requirement 6, criterion 10), built from the Data_Hall list response and
// advanced by the `data-hall-list` parts of State_Sync updates.
//
// Both functions are pure: each returns a new state and changes neither its input nor the state it
// was given. Summaries and declarations are shared between states, because no step mutates one; a
// changed summary replaces the old one whole. The list is small (one entry per Region of each
// Cloud_Connection), so copying its map per part costs little. The order in which the
// Hall_Selector lists the Data_Halls is the view's concern; the map's order carries no meaning.
import type {
  DataHallId,
  DataHallListPart,
  DataHallListResponse,
  DataHallSummary,
  ExtensionDeclarationPublic,
} from "@rackwalk/contract";

/** The Data_Hall list of the client and the public declarations of the enabled Extensions. */
export interface DataHallListState {
  dataHalls: Map<DataHallId, DataHallSummary>;
  declarations: ExtensionDeclarationPublic[];
}

/**
 * The list state of a Data_Hall list response. A Data_Hall listed twice counts once, as its last
 * listing gives it.
 */
export function fromDataHallListResponse(response: DataHallListResponse): DataHallListState {
  const dataHalls = new Map<DataHallId, DataHallSummary>();
  for (const summary of response.dataHalls) {
    dataHalls.set(summary.id, summary);
  }
  return { dataHalls, declarations: [...response.extensions] };
}

/**
 * The list state after one `data-hall-list` part (Req 6.10): its removed Data_Halls leave the
 * list, and its added and changed summaries add or replace the entry with the same identifier, in
 * that order. A changed summary of a Data_Hall that the list does not hold is added, so that a part
 * applied again, or replayed onto a list that already holds its changes, leaves the list as the
 * backend has it. Removing an absent Data_Hall does nothing.
 */
export function applyDataHallListPart(
  state: DataHallListState,
  part: DataHallListPart,
): DataHallListState {
  const dataHalls = new Map(state.dataHalls);
  for (const id of part.removed) {
    dataHalls.delete(id);
  }
  for (const summary of part.added) {
    dataHalls.set(summary.id, summary);
  }
  for (const summary of part.changed) {
    dataHalls.set(summary.id, summary);
  }
  return { dataHalls, declarations: [...state.declarations] };
}
