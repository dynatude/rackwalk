// Reader selection of Quick_Connect Cloud_Connections (keyless-connections design.md, design
// choice 7; criteria 2.11, 2.12). Pure core, no I/O, no clock, no credential.
//
// `readerReduce` folds the Cloud_Identity events of the vault (connect, renew, disconnect, expiry,
// Session end) into a ReaderState: for each Quick_Connect Cloud_Connection, the Sessions that hold
// a connected Cloud_Identity, whether each is a Qualifying_Cloud_Identity (the outcome of
// `isQualifyingCloudIdentity` in `qualifying.ts`, which the readers shell runs on connect and after
// each renewal), and the Reading_Cloud_Identity, if any.
//
// `selectReader(current, qualifying)` keeps the current reader while it qualifies and otherwise
// picks the Qualifying_Cloud_Identity connected first, ties broken by Session key, the order in
// which `CloudIdentityVault.connectedOf` lists Sessions. A Cloud_Connection without a reader is in
// the No_Reader state (criterion 2.12).
//
// The state holds Session keys and connect times only. The readers shell asks the vault for the
// reader's current credentials at each call, so nothing here is a copy of a credential.
import type { ConnectionId } from "@rackwalk/contract";
import type { SessionKey, UserId } from "../auth/session-store.js";

/** One Session that holds a connected Cloud_Identity for a Quick_Connect Cloud_Connection. */
export interface ReaderCandidate {
  readonly key: SessionKey;
  readonly userId: UserId;
  readonly identityName: string;
  /** When the Cloud_Sign_In completed, in epoch milliseconds; a renewal does not change it. */
  readonly connectedAt: number;
  /** Whether the Cloud_Identity is a Qualifying_Cloud_Identity of the Cloud_Connection (Req 2.10). */
  readonly qualifies: boolean;
}

/** The reader selection of one Quick_Connect Cloud_Connection. */
export interface ConnectionReaders {
  readonly candidates: ReadonlyMap<SessionKey, ReaderCandidate>;
  /** The Session whose Cloud_Identity is the Reading_Cloud_Identity; absent in No_Reader. */
  readonly reader?: SessionKey | undefined;
}

/** The reader selection of every Quick_Connect Cloud_Connection with a connected Cloud_Identity. */
export type ReaderState = ReadonlyMap<ConnectionId, ConnectionReaders>;

/** The empty ReaderState: every Quick_Connect Cloud_Connection is in No_Reader. */
export const EMPTY_READER_STATE: ReaderState = new Map();

/** One Cloud_Identity event that changes reader selection. */
export type ReaderEvent =
  /** A Cloud_Sign_In completed; replaces any candidate of the pair. */
  | {
      readonly kind: "connect";
      readonly connectionId: ConnectionId;
      readonly key: SessionKey;
      readonly userId: UserId;
      readonly identityName: string;
      readonly connectedAt: number;
      readonly qualifies: boolean;
    }
  /** The credentials were renewed; the qualifying check ran again (Azure). */
  | {
      readonly kind: "renew";
      readonly connectionId: ConnectionId;
      readonly key: SessionKey;
      readonly qualifies: boolean;
    }
  | { readonly kind: "disconnect"; readonly connectionId: ConnectionId; readonly key: SessionKey }
  | { readonly kind: "expire"; readonly connectionId: ConnectionId; readonly key: SessionKey }
  | { readonly kind: "end-session"; readonly key: SessionKey };

/** Connect time first, then Session key: the order of `CloudIdentityVault.connectedOf`. */
export function compareCandidates(a: ReaderCandidate, b: ReaderCandidate): number {
  if (a.connectedAt !== b.connectedAt) return a.connectedAt - b.connectedAt;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/**
 * The Reading_Cloud_Identity among the Qualifying_Cloud_Identities: the current reader while it is
 * among them, otherwise the one connected first, ties broken by Session key; none where none
 * qualifies (No_Reader).
 */
export function selectReader(
  current: SessionKey | undefined,
  qualifying: readonly ReaderCandidate[],
): SessionKey | undefined {
  if (current !== undefined && qualifying.some((candidate) => candidate.key === current)) {
    return current;
  }
  let first: ReaderCandidate | undefined;
  for (const candidate of qualifying) {
    if (first === undefined || compareCandidates(candidate, first) < 0) first = candidate;
  }
  return first?.key;
}

function settle(
  candidates: ReadonlyMap<SessionKey, ReaderCandidate>,
  current: SessionKey | undefined,
): ConnectionReaders | undefined {
  if (candidates.size === 0) return undefined;
  const qualifying = [...candidates.values()].filter((candidate) => candidate.qualifies);
  const reader = selectReader(current, qualifying);
  return reader === undefined ? { candidates } : { candidates, reader };
}

function withConnection(
  state: ReaderState,
  connectionId: ConnectionId,
  readers: ConnectionReaders | undefined,
): ReaderState {
  const next = new Map(state);
  if (readers === undefined) next.delete(connectionId);
  else next.set(connectionId, readers);
  return next;
}

function removeCandidate(
  state: ReaderState,
  connectionId: ConnectionId,
  key: SessionKey,
): ReaderState {
  const readers = state.get(connectionId);
  if (readers === undefined || !readers.candidates.has(key)) return state;
  const candidates = new Map(readers.candidates);
  candidates.delete(key);
  return withConnection(state, connectionId, settle(candidates, readers.reader));
}

/** Folds one Cloud_Identity event into the ReaderState (pure; Req 2.11, 2.12). */
export function readerReduce(state: ReaderState, event: ReaderEvent): ReaderState {
  switch (event.kind) {
    case "connect": {
      const readers = state.get(event.connectionId);
      const candidates = new Map(readers?.candidates);
      candidates.set(event.key, {
        key: event.key,
        userId: event.userId,
        identityName: event.identityName,
        connectedAt: event.connectedAt,
        qualifies: event.qualifies,
      });
      return withConnection(state, event.connectionId, settle(candidates, readers?.reader));
    }
    case "renew": {
      const readers = state.get(event.connectionId);
      const candidate = readers?.candidates.get(event.key);
      if (readers === undefined || candidate === undefined) return state;
      if (candidate.qualifies === event.qualifies) return state;
      const candidates = new Map(readers.candidates);
      candidates.set(event.key, { ...candidate, qualifies: event.qualifies });
      return withConnection(state, event.connectionId, settle(candidates, readers.reader));
    }
    case "disconnect":
    case "expire":
      return removeCandidate(state, event.connectionId, event.key);
    case "end-session": {
      let next = state;
      for (const connectionId of state.keys()) {
        next = removeCandidate(next, connectionId, event.key);
      }
      return next;
    }
  }
}

/** The Reading_Cloud_Identity of the Cloud_Connection; none in the No_Reader state. */
export function readerOf(
  state: ReaderState,
  connectionId: ConnectionId,
): ReaderCandidate | undefined {
  const readers = state.get(connectionId);
  if (readers?.reader === undefined) return undefined;
  return readers.candidates.get(readers.reader);
}

/** Whether the Cloud_Connection is in the No_Reader state (Req 2.12). */
export function isNoReader(state: ReaderState, connectionId: ConnectionId): boolean {
  return readerOf(state, connectionId) === undefined;
}
