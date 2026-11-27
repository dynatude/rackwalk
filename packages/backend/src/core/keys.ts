// Key derivation (design.md, Data Models, "Keys and identity"; Req 2.7). Pure functions, no I/O.
//
// Every key of a Host, VM, Extension entity, Component, or Link is `${connectionId}:${providerId}`,
// and every DataHallId is `${connectionId}:${regionName}`. Inside the Cloud_Connection identifier,
// `%` becomes `%25` and `:` becomes `%3A`, so the encoded identifier holds no `:` and the first
// unencoded `:` separates the two parts. The encoding is one-to-one, so two different pairs never
// give the same key or the same DataHallId. The provider identifier and the Region name stay
// unencoded, because a provider identifier may contain `:`, as AWS ARNs do.
//
// Row and Rack identifiers derive from the Data_Hall and the position at which the Row or Rack was
// created. The Layout_Mapper derives an identifier only when it creates a Row or Rack and keeps the
// identifier from the Previous_Layout afterwards, so identifiers stay stable in stored Layouts even
// when positions change later.
import type {
  ComponentKey,
  ConnectionId,
  DataHallId,
  EntityKey,
  LinkKey,
  ProviderId,
  RackId,
  RowId,
} from "@rackwalk/contract";

/** Percent-encodes `%` as `%25` and `:` as `%3A`, in one pass, so no `%` is encoded twice. */
function encodeConnectionId(connectionId: ConnectionId): string {
  return connectionId.replace(/[%:]/g, (char) => (char === "%" ? "%25" : "%3A"));
}

function joinWithConnection(connectionId: ConnectionId, second: string): string {
  return `${encodeConnectionId(connectionId)}:${second}`;
}

/** The key of a Host, VM, or Extension entity of one Cloud_Connection (Req 2.7). */
export function entityKey(connectionId: ConnectionId, providerId: ProviderId): EntityKey {
  return joinWithConnection(connectionId, providerId) as EntityKey;
}

/** The key of a Component of one Cloud_Connection, formed as an EntityKey is (Req 2.7). */
export function componentKey(connectionId: ConnectionId, providerId: ProviderId): ComponentKey {
  return joinWithConnection(connectionId, providerId) as ComponentKey;
}

/** The key of a Link of one Cloud_Connection, formed as an EntityKey is (Req 2.7). */
export function linkKey(connectionId: ConnectionId, providerId: ProviderId): LinkKey {
  return joinWithConnection(connectionId, providerId) as LinkKey;
}

/** The identifier of the Data_Hall of one Region of one Cloud_Connection. */
export function dataHallId(connectionId: ConnectionId, regionName: string): DataHallId {
  return joinWithConnection(connectionId, regionName) as DataHallId;
}

/**
 * Checks that a creation position is a whole number from 1, as Row and Rack positions are, so that
 * its decimal form is canonical and two different positions never give the same identifier.
 */
function checkPosition(what: string, position: number): void {
  if (!Number.isSafeInteger(position) || position < 1) {
    throw new RangeError(`${what} position must be a whole number from 1, got ${position}`);
  }
}

/**
 * The identifier of a Row, from its Data_Hall and the position at which the Row was created:
 * `${dataHall}/row-${position}`. The last segment holds no `/`, so the identifier names one
 * Data_Hall and one position even when the Region name holds `/`.
 */
export function rowId(dataHall: DataHallId, position: number): RowId {
  checkPosition("Row", position);
  return `${dataHall}/row-${position}` as RowId;
}

/**
 * The identifier of a Rack, from its Row's identifier, which names the Data_Hall and the Row's
 * creation position, and the position at which the Rack was created within the Row:
 * `${row}/rack-${position}`. A RackId never equals a RowId, because the last segments differ.
 */
export function rackId(row: RowId, position: number): RackId {
  checkPosition("Rack", position);
  return `${row}/rack-${position}` as RackId;
}
