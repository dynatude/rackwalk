// The Operation_Permissions that the Rackwalk_Client shows (vm-operations design.md, client
// "operations/permissions.ts"; Requirement 6, criterion 5).
//
// A panel that enters Interactive_Mode, or details that open, call `open` with the targets shown
// there. `open` asks the Rackwalk_Backend for their Operation_Permissions at once and again every
// 5 minutes until the returned view is closed. Targets for whose Cloud_Connection the Session holds
// no Cloud_Identity are left out through the `hasCloudIdentity` filter, and a view with no target
// left asks nothing. A request carries at most 200 targets (the route's limit); more targets are
// split over several requests.
//
// Each response replaces what is known about its targets: the Operations it lists for a target
// take the returned Operation_Permission, and the Operations it does not list for that target are
// forgotten. A response that arrives after a newer request for the same target was sent is
// ignored for that target, so an old answer never overwrites a newer one. A failed request keeps
// what was known. Listeners hear of every change.
//
// The fetch function and the timers are injected, so tests use fake timers and no network.
import type {
  ComponentKey,
  EntityKey,
  OperationName,
  OperationPermission,
  PermissionsRequestBody,
  PermissionsResponse,
} from "@rackwalk/contract";

export type PermissionTarget = EntityKey | ComponentKey;

/** The time between two requests for the targets of a view that stays open. */
export const PERMISSION_REFRESH_MS = 5 * 60 * 1000;

/** The most targets that one `POST /api/operations/permissions` request carries. */
export const MAX_PERMISSION_TARGETS = 200;

export interface PermissionTimers {
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface PermissionsDeps {
  /** Sends one permission request; resolves with the response or rejects on failure. */
  fetchPermissions(body: PermissionsRequestBody): Promise<PermissionsResponse>;
  /** Whether the Session holds a Cloud_Identity for the target's Cloud_Connection. Default: yes. */
  hasCloudIdentity?: (target: PermissionTarget) => boolean;
  /** Default: the global `setInterval` and `clearInterval`, looked up at each call. */
  timers?: PermissionTimers;
  /** Default `PERMISSION_REFRESH_MS`. */
  refreshMs?: number;
  /** Called when a request fails. Default: nothing. */
  onError?: (error: unknown) => void;
  /** The clock of `determinedAt`, epoch milliseconds. Default `Date.now`. */
  now?: () => number;
}

/** One open panel or details view. */
export interface PermissionView {
  /** Asks again now for the view's targets, for example after a Cloud_Identity is connected. */
  refresh(): void;
  /** Stops the 5-minute requests for this view. Known permissions stay. Idempotent. */
  close(): void;
}

export interface PermissionsStore {
  /** Starts asking for the permissions of `targets`: now and every 5 minutes until closed. */
  open(targets: readonly PermissionTarget[]): PermissionView;
  /** The current Operation_Permission, or `undefined` while it is not determined. */
  permission(target: PermissionTarget, operation: OperationName): OperationPermission | undefined;
  /**
   * When the current Operation_Permission was determined (the arrival of the response that gave
   * it), epoch milliseconds, or `undefined` while it is not determined. The Power_Button acts only
   * on a permission determined within the last 5 minutes (hall-polish Req 36.3 to 36.5).
   */
  determinedAt(target: PermissionTarget, operation: OperationName): number | undefined;
  /** Registers a listener for changes of any permission; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /** Closes every view, forgets every permission, and ignores responses still on the way. */
  dispose(): void;
}

const globalTimers: PermissionTimers = {
  setInterval: (callback, ms) => globalThis.setInterval(callback, ms),
  clearInterval: (handle) =>
    globalThis.clearInterval(handle as ReturnType<typeof globalThis.setInterval>),
};

export function createPermissionsStore(deps: PermissionsDeps): PermissionsStore {
  const timers = deps.timers ?? globalTimers;
  const refreshMs = deps.refreshMs ?? PERMISSION_REFRESH_MS;
  const hasCloudIdentity = deps.hasCloudIdentity ?? (() => true);
  const now = deps.now ?? Date.now;

  /** Per target: Operation to permission. */
  const known = new Map<PermissionTarget, Map<OperationName, OperationPermission>>();
  /** Per target: when the response that gave its known permissions arrived. */
  const determined = new Map<PermissionTarget, number>();
  /** Per target: the number of the latest request that carried it. */
  const latestRequest = new Map<PermissionTarget, number>();
  const listeners = new Set<() => void>();
  const openViews = new Set<() => void>();
  let requestCount = 0;
  let disposed = false;

  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const apply = (
    requestNo: number,
    targets: readonly PermissionTarget[],
    response: PermissionsResponse,
  ): void => {
    if (disposed) return;
    const current = new Set(targets.filter((target) => latestRequest.get(target) === requestNo));
    if (current.size === 0) return;
    const next = new Map<PermissionTarget, Map<OperationName, OperationPermission>>();
    for (const target of current) next.set(target, new Map());
    for (const entry of response.permissions) {
      next.get(entry.target)?.set(entry.operation, entry.permission);
    }
    let changed = false;
    const at = now();
    for (const [target, operations] of next) {
      if (!sameOperations(known.get(target), operations)) changed = true;
      if (operations.size === 0) {
        known.delete(target);
        determined.delete(target);
      } else {
        known.set(target, operations);
        determined.set(target, at);
      }
    }
    if (changed) notify();
  };

  const request = (targets: readonly PermissionTarget[]): void => {
    if (disposed) return;
    const wanted = [...new Set(targets)].filter(hasCloudIdentity);
    for (let start = 0; start < wanted.length; start += MAX_PERMISSION_TARGETS) {
      const chunk = wanted.slice(start, start + MAX_PERMISSION_TARGETS);
      requestCount += 1;
      const requestNo = requestCount;
      for (const target of chunk) latestRequest.set(target, requestNo);
      let pending: Promise<PermissionsResponse>;
      try {
        pending = deps.fetchPermissions({ targets: chunk });
      } catch (error) {
        deps.onError?.(error);
        continue;
      }
      pending.then(
        (response) => apply(requestNo, chunk, response),
        (error: unknown) => {
          if (!disposed) deps.onError?.(error);
        },
      );
    }
  };

  return {
    open(targets) {
      const viewTargets = [...targets];
      let handle: unknown;
      let closed = false;
      const close = (): void => {
        if (closed) return;
        closed = true;
        timers.clearInterval(handle);
        openViews.delete(close);
      };
      if (!disposed) {
        request(viewTargets);
        handle = timers.setInterval(() => request(viewTargets), refreshMs);
        openViews.add(close);
      } else {
        closed = true;
      }
      return {
        refresh: () => {
          if (!closed) request(viewTargets);
        },
        close,
      };
    },
    permission(target, operation) {
      return known.get(target)?.get(operation);
    },
    determinedAt(target, operation) {
      return known.get(target)?.has(operation) === true ? determined.get(target) : undefined;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      if (disposed) return;
      for (const close of [...openViews]) close();
      disposed = true;
      const hadAny = known.size > 0;
      known.clear();
      determined.clear();
      latestRequest.clear();
      if (hadAny) notify();
      listeners.clear();
    },
  };
}

function sameOperations(
  a: ReadonlyMap<OperationName, OperationPermission> | undefined,
  b: ReadonlyMap<OperationName, OperationPermission>,
): boolean {
  if (a === undefined) return b.size === 0;
  if (a.size !== b.size) return false;
  for (const [operation, permission] of b) if (a.get(operation) !== permission) return false;
  return true;
}
