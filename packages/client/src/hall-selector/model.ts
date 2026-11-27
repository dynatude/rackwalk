// The Hall_Selector model (hall-view Requirement 1, criterion 7; Requirement 6, criterion 10;
// design.md, Property 4): every Data_Hall of the client's Data_Hall list, grouped under its
// Cloud_Connection.
//
// Grouping is by Cloud_Connection identifier, never by name, so two Cloud_Connections that share a
// name stay two groups. The model is rebuilt from the list state after each `data-hall-list` part,
// so an added or removed Data_Hall and a renamed Cloud_Connection show at the next State_Sync
// update (Req 6.10).
//
// The order is deterministic and independent of the list's map order:
// - groups by Cloud_Connection name, then by Cloud_Connection identifier;
// - Data_Halls within a group by Region name, then by Data_Hall identifier.
// Text is compared by UTF-16 code unit, not by locale, so the order is the same in every browser.
//
// A group's name is the `connectionName` of its first Data_Hall in that order. The summaries of
// one Cloud_Connection carry the same name once a rename has reached all of them; taking the first
// keeps the name deterministic while they differ.
//
// Pure: no I/O, no DOM, and the input is not changed.
import type { ConnectionId, DataHallId, DataHallSummary, HealthState } from "@rackwalk/contract";
import type { DataHallListState } from "../state/data-hall-list.js";

/** One Data_Hall entry of the Hall_Selector. */
export interface HallSelectorEntry {
  id: DataHallId;
  regionName: string;
  health: HealthState;
}

/** The Data_Halls of one Cloud_Connection in the Hall_Selector. */
export interface HallSelectorGroup {
  connectionId: ConnectionId;
  connectionName: string;
  dataHalls: HallSelectorEntry[];
}

/**
 * Groups every Data_Hall of `list` under its Cloud_Connection, by Cloud_Connection identifier, in
 * the order documented at the top of this module. Each Data_Hall appears exactly once.
 */
export function groupDataHalls(list: Pick<DataHallListState, "dataHalls">): HallSelectorGroup[] {
  const sorted = [...list.dataHalls.values()].sort(compareSummaries);
  const groups = new Map<ConnectionId, HallSelectorGroup>();
  for (const summary of sorted) {
    let group = groups.get(summary.connectionId);
    if (group === undefined) {
      group = {
        connectionId: summary.connectionId,
        connectionName: summary.connectionName,
        dataHalls: [],
      };
      groups.set(summary.connectionId, group);
    }
    group.dataHalls.push({
      id: summary.id,
      regionName: summary.regionName,
      health: summary.health,
    });
  }
  return [...groups.values()].sort(compareGroups);
}

function compareSummaries(a: DataHallSummary, b: DataHallSummary): number {
  return compareText(a.regionName, b.regionName) || compareText(a.id, b.id);
}

function compareGroups(a: HallSelectorGroup, b: HallSelectorGroup): number {
  return (
    compareText(a.connectionName, b.connectionName) || compareText(a.connectionId, b.connectionId)
  );
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
