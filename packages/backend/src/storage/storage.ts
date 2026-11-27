// The durable storage of the Rackwalk_Backend (design.md, "Durable storage (SQLite)", design
// choice 3). This spec stores the most recent Layout of each Data_Hall (Req 3.18), which the
// Rackwalk_Backend loads after a restart and hands to `createWorldState` as the Previous_Layout
// (Req 3.19). A Data_Hall without a stored Layout is absent from what `loadLayouts` returns, so the
// Layout_Mapper maps it as if the Previous_Layout were empty (Req 3.20).
//
// The interface hides the driver: `SqliteStorage` implements it over `better-sqlite3`, and a later
// implementation over `node:sqlite` can replace it without changes to the callers. Later specs add
// their tables through this interface. Nothing stored here is a credential.
import type { ConnectionId, DataHall, DataHallId, Layout } from "@rackwalk/contract";

/**
 * Why a stored row was not used as a Previous_Layout.
 * - `schema-version-mismatch`: the row was written with another schema version than this build reads.
 * - `unparsable-json`: the row's serialized Layout is not JSON.
 * - `invalid-layout`: the JSON is not a Data_Hall Layout, or names another Data_Hall or
 *   Cloud_Connection than the row does.
 */
export type StoredLayoutProblemReason =
  | "schema-version-mismatch"
  | "unparsable-json"
  | "invalid-layout";

/**
 * A stored row that `loadLayouts` did not use. The Data_Hall is mapped as if no Layout were stored
 * (Req 3.20), and the next save of its Layout replaces the row. The caller records the problem for
 * Administrators. The problem text names the Data_Hall and the reason, never stored content.
 */
export interface StoredLayoutProblem {
  kind: "stored-layout-unreadable";
  connectionId: ConnectionId;
  dataHall: DataHallId;
  reason: StoredLayoutProblemReason;
  problem: string;
}

/** What `loadLayouts` returns: every usable stored Layout and every row that was not usable. */
export interface StoredLayouts {
  /** The stored Layout of each Data_Hall, ordered by Data_Hall identifier. */
  readonly dataHalls: readonly DataHall[];
  readonly problems: readonly StoredLayoutProblem[];
}

export interface Storage {
  /** Loads the stored Layout of every Data_Hall. Never throws for the content of a row. */
  loadLayouts(): StoredLayouts;
  /** Stores the Layout of one Data_Hall, replacing the Layout stored for it before (Req 3.18). */
  saveLayout(dataHall: DataHall): void;
  /** Closes the storage. Further loads and saves throw; a second close does nothing. */
  close(): void;
}

/**
 * The stored Layout of the Data_Halls of one Cloud_Connection, as `createWorldState` takes it. A
 * Cloud_Connection with nothing stored gets a Layout without Data_Halls, the empty
 * Previous_Layout (Req 3.20).
 */
export function storedLayoutOf(stored: StoredLayouts, connectionId: ConnectionId): Layout {
  return { dataHalls: stored.dataHalls.filter((hall) => hall.connectionId === connectionId) };
}
