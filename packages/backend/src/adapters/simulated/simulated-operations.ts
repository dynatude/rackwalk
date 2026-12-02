// The Operations of the Simulated_Adapter (vm-operations design.md, "adapters/simulated/";
// design choice 10; Req 1.1, 1.2, 6.7).
//
// Permission rule (Req 1.2). Simulated credentials carry the User's Identity_Provider groups
// (`simulatedCloudIdentityOf`). Every Operation is Permitted where the setting
// `operationPermittedGroups` is absent or empty or shares a group with those groups, and Refused
// otherwise. Credentials that are no simulated credentials get Unknown. A permission check reads
// nothing but the credentials and changes no generated data (Req 6.7).
//
// Submission (Req 1.1). A refused identity resolves `failed` with Authorization, credentials that
// are no simulated credentials `failed` with Authentication, and a target that the world does not
// report `failed` with Not_Found. Otherwise the submission resolves `accepted` at once with the
// request identifier `sim-<n>`, where `n` counts the accepted Operations of the adapter from 1.
// After the Operation_Delay, through the injected timers, one draw from Operation `n`'s own
// sub-stream of the connection's seeded `pure-rand` source, `fork("operations").fork("<n>")`,
// decides failure: the draw times 100 below the Operation_Failure_Percentage fails the Operation
// with Provider_Error. A success applies the declared `SimulatedOperationChange` to the current
// target, which the world turns into one Change_Event, then each of its `applyRelated` changes
// whose item the world reports, each as its own Change_Event (design choice 18), and resolves
// `completed`. A failed run applies none.
//
// Defaults (design choice 10): Operation_Delay 3 seconds, Operation_Failure_Percentage 0, and every
// simulated Cloud_Identity permitted.
import type {
  AdapterOperationRequest,
  AdapterOperations,
  ChangeEventValues,
  CompletionReport,
  ConnectionId,
  OpaqueCredentials,
  OperationName,
  OperationPermission,
  OperationTarget,
  ProviderId,
  RandomSource,
  SimSettings,
  SimulatedItemChange,
  SimulatedOperationChange,
  SimulatedOperationTarget,
  SubmitResult,
} from "@rackwalk/contract";
import { CloudCredentials } from "../../auth/cloud-identity/credentials.js";
import { simulatedCloudIdentityOf } from "../../auth/cloud-identity/simulated-flow.js";
import type { SimWorld } from "./generate.js";
import { createRandomSource } from "./random.js";
import { itemKey, rawItemOf, type ScheduleState } from "./schedule.js";

/** The Operation_Delay where the settings set none, in milliseconds (design choice 10). */
export const DEFAULT_OPERATION_DELAY_MS = 3_000;

/** The Operation_Failure_Percentage where the settings set none (design choice 10). */
export const DEFAULT_OPERATION_FAILURE_PERCENTAGE = 0;

/** The message of a simulated provider failure. */
export const SIMULATED_PROVIDER_ERROR = "Simulated provider error";

/** Starts the timer of the Operation_Delay. Production passes the global `setTimeout`. */
export interface SimulationTimers {
  setTimeout(callback: () => void, delay: number): void;
}

/** Timers on the global `setTimeout`. */
export const REAL_TIMERS: SimulationTimers = Object.freeze({
  setTimeout(callback: () => void, delay: number): void {
    setTimeout(callback, delay);
  },
});

/** The lists of the world that hold Operation targets: entities and Components. */
export type OperableCollection = "hosts" | "vms" | "entities" | "components";

/** Where the world holds an Operation target. */
export interface OperablePosition {
  readonly collection: OperableCollection;
  readonly index: number;
}

/**
 * The lists of the world whose items a simulated Operation can change: the Operation targets and
 * the Links, which an `applyRelated` change can name (design choice 18).
 */
export type ChangeableCollection = OperableCollection | "links";

/** Where the world holds an item that a simulated Operation can change. */
export interface ChangeablePosition {
  readonly collection: ChangeableCollection;
  readonly index: number;
}

/** The access to the world that the simulated Operations need; the adapter implements it. */
export interface SimulatedOperationWorld {
  /** The target's current state, or undefined where the world does not report the target. */
  targetOf(target: OperationTarget): SimulatedOperationTarget | undefined;
  /** Applies the change to the target and sends its Change_Event; false where the target is gone. */
  apply(target: OperationTarget, change: SimulatedItemChange): boolean;
  /**
   * Applies the change to the entity, Component, or Link with the provider identifier and sends
   * its Change_Event; false where the world does not report such an item (design choice 18).
   */
  applyTo(providerId: ProviderId, change: SimulatedItemChange): boolean;
}

export interface SimulatedOperationsOptions {
  readonly settings: Pick<
    SimSettings,
    "operationDelay" | "operationFailurePercentage" | "operationPermittedGroups"
  >;
  /** The seed of the world, from which the failure draws fork. */
  readonly seed: number;
  /** The simulated change of each Operation of the enabled Extensions. */
  readonly changes: readonly SimulatedOperationChange[];
  readonly world: SimulatedOperationWorld;
  /** `REAL_TIMERS` by default. */
  readonly timers?: SimulationTimers;
}

/** The Operation_Permission of every Operation for the credentials given (Req 1.2). */
export function simulatedPermission(
  permittedGroups: readonly string[] | undefined,
  credentials: OpaqueCredentials,
): OperationPermission {
  const identity =
    credentials instanceof CloudCredentials ? simulatedCloudIdentityOf(credentials) : undefined;
  if (identity === undefined) {
    return "Unknown";
  }
  if (permittedGroups === undefined || permittedGroups.length === 0) {
    return "Permitted";
  }
  return identity.groups.some((group) => permittedGroups.includes(group)) ? "Permitted" : "Refused";
}

/**
 * The world with the change applied to the target at `position`, and the Change_Event of the
 * change, one provider order after the state's (Req 1.13). Pure.
 */
export function applyItemChange(
  state: ScheduleState,
  position: ChangeablePosition,
  change: SimulatedItemChange,
): { state: ScheduleState; event: ChangeEventValues } {
  const list: readonly SimWorld[ChangeableCollection][number][] = state.world[position.collection];
  const item = list[position.index];
  if (item === undefined) {
    throw new RangeError(`No item at ${position.collection}[${position.index}]`);
  }
  const next = {
    ...item,
    ...(change.fields === undefined ? {} : { fields: { ...item.fields, ...change.fields } }),
    ...(change.healthSignals === undefined ? {} : { healthSignals: [...change.healthSignals] }),
  } as typeof item;
  const copy = [...list];
  copy[position.index] = next;
  const sequence = state.sequence + 1;
  const world = { ...state.world, [position.collection]: copy } as SimWorld;
  const connectionId: ConnectionId = state.config.connectionId;
  return {
    state: { ...state, world, sequence },
    event: {
      change: "values",
      key: itemKey(connectionId, position.collection, next.providerId),
      order: { basis: "sequence", value: sequence },
      item: rawItemOf(position.collection, next),
    },
  };
}

function failed(
  category: "Authentication" | "Authorization" | "Not_Found" | "Provider_Error",
  message: string,
) {
  return { outcome: "failed", category, message } as const;
}

/** The Operations of one Simulated_Adapter (Req 1.1, 1.2). */
export function createSimulatedOperations(options: SimulatedOperationsOptions): AdapterOperations {
  const { settings, world } = options;
  const timers = options.timers ?? REAL_TIMERS;
  const delay = settings.operationDelay ?? DEFAULT_OPERATION_DELAY_MS;
  const failurePercentage =
    settings.operationFailurePercentage ?? DEFAULT_OPERATION_FAILURE_PERCENTAGE;
  const permittedGroups = settings.operationPermittedGroups;
  const changes = new Map(options.changes.map((change) => [change.operation, change]));
  const draws: RandomSource = createRandomSource(options.seed).fork("operations");
  let accepted = 0;

  function complete(n: number, request: AdapterOperationRequest): CompletionReport {
    if (draws.fork(String(n)).fraction() * 100 < failurePercentage) {
      return failed("Provider_Error", SIMULATED_PROVIDER_ERROR);
    }
    const current = world.targetOf(request.target);
    const change = changes.get(request.operation);
    if (current === undefined || change === undefined) {
      return failed("Not_Found", "The simulated provider no longer reports the target.");
    }
    if (!world.apply(request.target, change.apply(current))) {
      return failed("Not_Found", "The simulated provider no longer reports the target.");
    }
    // The items that mirror the target follow it, each with its own Change_Event one provider
    // order after the previous one; an item that the world does not report is skipped (Req 11.19,
    // 11.20; design choice 18).
    for (const { providerId, ...related } of change.applyRelated?.(current) ?? []) {
      world.applyTo(providerId, related);
    }
    return { outcome: "completed" };
  }

  return {
    submit(request: AdapterOperationRequest): Promise<SubmitResult> {
      const permission = simulatedPermission(permittedGroups, request.credentials);
      if (permission === "Unknown") {
        return Promise.resolve(
          failed("Authentication", "The credentials are no simulated Cloud_Identity."),
        );
      }
      if (permission === "Refused") {
        return Promise.resolve(
          failed(
            "Authorization",
            "The simulated provider refuses the Operation for this Cloud_Identity.",
          ),
        );
      }
      if (world.targetOf(request.target) === undefined) {
        return Promise.resolve(
          failed("Not_Found", "The simulated provider does not report the target."),
        );
      }
      if (!changes.has(request.operation)) {
        return Promise.resolve(
          failed("Provider_Error", `The simulated provider does not support ${request.operation}.`),
        );
      }
      accepted += 1;
      const n = accepted;
      const completion = new Promise<CompletionReport>((resolve) => {
        timers.setTimeout(() => {
          try {
            resolve(complete(n, request));
          } catch {
            resolve(failed("Provider_Error", SIMULATED_PROVIDER_ERROR));
          }
        }, delay);
      });
      return Promise.resolve({ outcome: "accepted", requestId: `sim-${n}`, completion });
    },

    checkPermissions(
      _target: OperationTarget,
      operations: readonly OperationName[],
      credentials: OpaqueCredentials,
    ): Promise<ReadonlyMap<OperationName, OperationPermission>> {
      const permission = simulatedPermission(permittedGroups, credentials);
      return Promise.resolve(new Map(operations.map((operation) => [operation, permission])));
    },
  };
}
