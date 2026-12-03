// The Operation flow of the Rackwalk_Client (vm-operations tasks.md, task 9.12; Requirement 4,
// criteria 3 and 4; Requirement 5, criteria 1, 11, 22, and 23; Requirement 6, criterion 5).
// `bootstrap.ts` creates one controller and hands it to the shell; the panels, the details, the
// Confirmation_Dialog, and the Notification_Center read its signals and call its actions.
//
// - `pick` takes an offered Operation from a panel or the details. It reads the target from the
//   hall data and routes it through `confirmation-model.ts`: a non-disruptive Operation is sent at
//   once (Req 4.6); a Disruptive_Operation opens the dialog (Req 4.1, 4.2, 4.9).
// - While the dialog is open, every hall change goes to `onStateChange` (Req 4.7). A target that
//   leaves the hall data closes the dialog and discards the request.
// - `confirm` sends the confirmed request (Req 4.3); `cancel` discards it (Req 4.4).
// - An accepted request adds the optimistic Pending entry (Req 5.1); each hall change and each
//   Operation update drops the entries that the hall data now carries or that have ended. A
//   rejected or failed request becomes a notice of the Notification_Center; a 401 ends the
//   Session.
// - `connectionChanged` reads the Session's Operations on the first connection and on each
//   reconnect (Req 5.23); the `operation-update` messages of the socket go to the OperationsStore
//   (Req 5.22).
// - `openTargets` asks for the Operation_Permissions of the targets that a panel or the details
//   show (Req 6.5); a change of the Cloud_Identities asks again for every open view.
import { computed, effect, type ReadonlySignal, signal } from "@preact/signals";
import {
  COMPUTE_KINDS,
  type ConnectionId,
  type EntityKey,
  type KindName,
  type OperationName,
  type OperationPublic,
  type OperationRequestBody,
} from "@rackwalk/contract";
import type { AppStore } from "../app/store.js";
import type { OperationPick } from "../panels/OperationControls.js";
import { authenticationFailedConnections, type OperationContext } from "../panels/panel-model.js";
import type { OperationTargetKey } from "../state/displayed-state.js";
import type { BackendClient, TransportLogger } from "../transport/backend-client.js";
import {
  acknowledgeStateChange,
  type ConfirmationDialogState,
  cancelConfirmation,
  confirmOperation,
  onStateChange,
  requestOperation as routeOperation,
  typeTargetName,
} from "./confirmation-model.js";
import {
  confirmationTargetOf,
  findOperationDecl,
  hostVmPowerStates,
  targetKindOf,
} from "./confirmation-target.js";
import { requestNoticeText } from "./notification-center-model.js";
import {
  addPendingOverlay,
  EMPTY_PENDING_OVERLAY,
  listSessionOperations,
  type OperationsApiDeps,
  type PendingOverlay,
  reconcilePendingOverlay,
  requestPermissions,
  requestOperation as sendOperation,
} from "./operations-api.js";
import { isTerminal, OperationsStore, operationLabel } from "./operations-store.js";
import {
  createPermissionsStore,
  type PermissionTimers,
  type PermissionView,
} from "./permissions.js";

/** The open Confirmation_Dialog with its declaration and the control that opened it. */
export interface OpenDialog {
  readonly state: ConfirmationDialogState;
  readonly decl: OperationPublic;
  /** The control to return focus to when the dialog closes. */
  readonly invoker: HTMLElement | null;
}

/** A request that the Rackwalk_Backend did not accept, shown in the Notification_Center. */
export interface RequestNotice {
  readonly id: string;
  readonly text: string;
}

/** The text announced when the dialog's target leaves the hall data. */
export const TARGET_GONE_TEXT =
  "The target of the Operation is no longer in the data hall, so the request was discarded.";

export interface OperationsControllerDeps {
  store: AppStore;
  /** The Session's Cloud_Identity statuses (`AccountController.identities`). */
  identities: ReadonlySignal<OperationContext["identities"]>;
  backend: Pick<BackendClient, "onOperationUpdate">;
  api: OperationsApiDeps;
  announce(text: string): void;
  /** An Operation route answered 401. */
  onSessionEnded(): void;
  logger: TransportLogger;
  timers?: PermissionTimers;
  /** The clock of `permissionDeterminedAt`, epoch milliseconds. Default `Date.now`. */
  now?: () => number;
}

export interface OperationsController {
  readonly operationsStore: OperationsStore;
  /** What the panels and the details read to offer Operations; null without a Data_Hall. */
  readonly context: ReadonlySignal<OperationContext | null>;
  readonly dialog: ReadonlySignal<OpenDialog | null>;
  readonly notices: ReadonlySignal<readonly RequestNotice[]>;
  pick(pick: OperationPick): void;
  /**
   * When the known Operation_Permission of the target was determined, or undefined while it is
   * not, for the Power_Button (hall-polish Req 36.3 to 36.5).
   */
  permissionDeterminedAt(target: OperationTargetKey, operation: OperationName): number | undefined;
  typeName(text: string): void;
  acknowledge(): void;
  confirm(): void;
  cancel(): void;
  dismissNotice(id: string): void;
  /** Asks for the permissions of the targets now and every 5 minutes; returns the close. */
  openTargets(targets: readonly OperationTargetKey[]): () => void;
  /** The State_Sync connection status; reads the Session's Operations on each (re)connect. */
  connectionChanged(connected: boolean): void;
  dispose(): void;
}

export function createOperationsController(deps: OperationsControllerDeps): OperationsController {
  const { store, api } = deps;
  const operationsStore = new OperationsStore();
  const pending = signal<PendingOverlay>(EMPTY_PENDING_OVERLAY);
  const dialog = signal<OpenDialog | null>(null);
  const notices = signal<readonly RequestNotice[]>([]);
  const permissionVersion = signal(0);
  let noticeCount = 0;
  let connected = false;
  let disposed = false;

  const addNotice = (text: string): void => {
    noticeCount += 1;
    notices.value = [...notices.peek(), { id: `request:${noticeCount}`, text }];
    deps.announce(text);
  };

  const connectedIdentity = (connectionId: ConnectionId): boolean =>
    deps.identities
      .peek()
      .some((status) => status.connectionId === connectionId && status.state === "connected");

  const permissions = createPermissionsStore({
    fetchPermissions: async (body) => {
      const result = await requestPermissions(body, api);
      if (result.kind === "ok") return { permissions: result.permissions };
      if (result.kind === "session-ended") deps.onSessionEnded();
      throw new Error(result.kind === "failed" ? result.reason : "The Session has ended.");
    },
    hasCloudIdentity: () => {
      const state = store.displayed.peek();
      return state !== null && connectedIdentity(state.layout.connectionId);
    },
    onError: (error) =>
      deps.logger.warn("The Operation_Permissions could not be read.", {
        reason: error instanceof Error ? error.message : String(error),
      }),
    ...(deps.timers === undefined ? {} : { timers: deps.timers }),
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
  const unpermissions = permissions.subscribe(() => {
    permissionVersion.value = permissionVersion.peek() + 1;
  });
  const views = new Set<PermissionView>();

  const context = computed<OperationContext | null>(() => {
    void permissionVersion.value;
    if (store.displayed.value === null) return null;
    return {
      identities: deps.identities.value,
      permission: (target, operation) => permissions.permission(target, operation),
      authenticationFailed: authenticationFailedConnections(operationsStore.state.value.operations),
      pending: pending.value,
    };
  });

  const submit = async (body: OperationRequestBody, decl: OperationPublic, name: string) => {
    const result = await sendOperation(body, decl, api);
    if (disposed) return;
    switch (result.kind) {
      case "accepted":
        pending.value = addPendingOverlay(pending.peek(), result.pending);
        deps.announce(`${operationLabel(body.operation)} on ${name} submitted.`);
        return;
      case "rejected":
        addNotice(requestNoticeText(body.operation, name, result.rejection.message));
        return;
      case "session-ended":
        deps.onSessionEnded();
        return;
      case "failed":
        addNotice(requestNoticeText(body.operation, name, result.reason));
        return;
    }
  };

  const powerStatesFor = (target: OperationTargetKey, kind: KindName) => {
    const state = store.displayed.peek();
    return state !== null && kind === COMPUTE_KINDS.host
      ? hostVmPowerStates(state, target as EntityKey)
      : undefined;
  };

  const closeDialog = (): void => {
    dialog.value = null;
  };

  const disposers: (() => void)[] = [
    // The open dialog follows the hall data (Req 4.7).
    effect(() => {
      void store.hallVersion.value;
      const open = dialog.peek();
      const state = store.displayed.value;
      if (open === null) return;
      const target =
        state === null
          ? undefined
          : confirmationTargetOf(state, store.dataHallList.peek(), open.state.targetKey);
      if (target === undefined) {
        closeDialog();
        deps.announce(TARGET_GONE_TEXT);
        return;
      }
      const next = onStateChange(
        open.state,
        open.decl,
        target,
        powerStatesFor(open.state.targetKey, open.state.targetKind),
      );
      dialog.value = { ...open, state: next };
    }),
    // The Pending overlay keeps only the Operations that the hall data does not carry yet.
    effect(() => {
      void store.hallVersion.value;
      const state = store.displayed.value;
      const ops = operationsStore.state.value.operations;
      const next = reconcilePendingOverlay(pending.peek(), {
        carried: state === null ? [] : state.operations.keys(),
        ended: ops.filter((op) => isTerminal(op.status)).map((op) => op.id),
      });
      if (next !== pending.peek()) pending.value = next;
    }),
    // A connected or disconnected Cloud_Identity changes the permissions of every open view.
    (() => {
      let first = true;
      return effect(() => {
        void deps.identities.value;
        if (first) {
          first = false;
          return;
        }
        for (const view of views) view.refresh();
      });
    })(),
    deps.backend.onOperationUpdate((message) => operationsStore.takeUpdate(message)),
    unpermissions,
  ];

  const reload = async (): Promise<void> => {
    const result = await listSessionOperations(api);
    if (disposed) return;
    if (result.kind === "ok") operationsStore.load(result.operations);
    else if (result.kind === "session-ended") deps.onSessionEnded();
    else deps.logger.warn("The Session's Operations could not be read.", { reason: result.reason });
  };

  return {
    operationsStore,
    context,
    dialog,
    notices,
    pick: ({ target, operation, invoker }) => {
      const state = store.displayed.peek();
      if (state === null) return;
      const kind = targetKindOf(state, target);
      const decl =
        kind === undefined
          ? undefined
          : findOperationDecl(store.declarations.peek(), kind, operation);
      const info = confirmationTargetOf(state, store.dataHallList.peek(), target);
      if (kind === undefined || decl === undefined || info === undefined) return;
      const route = routeOperation(decl, info, powerStatesFor(target, kind) ?? []);
      if (route.action === "send") {
        void submit(route.request, decl, info.name);
        return;
      }
      dialog.value = { state: route.dialog, decl, invoker };
    },
    permissionDeterminedAt: (target, operation) => permissions.determinedAt(target, operation),
    typeName: (text) => {
      const open = dialog.peek();
      if (open !== null) dialog.value = { ...open, state: typeTargetName(open.state, text) };
    },
    acknowledge: () => {
      const open = dialog.peek();
      if (open !== null) dialog.value = { ...open, state: acknowledgeStateChange(open.state) };
    },
    confirm: () => {
      const open = dialog.peek();
      if (open === null) return;
      const outcome = confirmOperation(open.state);
      if (outcome === undefined) return;
      closeDialog();
      if (outcome.action === "send") void submit(outcome.request, open.decl, open.state.targetName);
    },
    cancel: () => {
      const open = dialog.peek();
      if (open === null) return;
      cancelConfirmation(open.state);
      closeDialog();
    },
    dismissNotice: (id) => {
      notices.value = notices.peek().filter((notice) => notice.id !== id);
    },
    openTargets: (targets) => {
      const view = permissions.open(targets);
      views.add(view);
      return () => {
        views.delete(view);
        view.close();
      };
    },
    connectionChanged: (now) => {
      if (now && !connected) void reload();
      connected = now;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (const dispose of disposers) dispose();
      views.clear();
      permissions.dispose();
    },
  };
}
