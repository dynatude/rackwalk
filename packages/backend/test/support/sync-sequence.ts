// Helpers that run an `arbChangeEventSequence` case through the State_Sync reducers, shared by the
// State_Sync properties (tasks.md, tasks 9.6 to 9.9). `apply-event.test.ts` builds the same
// WorldState for its fixed-seed sample.
//
// A case's state starts as a WorldState of the case's Cloud_Connection with the case's registry
// and Capability_Set (not the empty Capability_Set of `worldOf` in `sync-hall.ts`, which would
// leave every Extension kind out, Req 9.10), after a full refresh of `initial` taken at the case's
// `baselineOrder`. Each step is applied with `applyChangeEvent` or `applyReadResult`, as its `via`
// says.
import type { ChangeEvent, ProviderOrder, ReadResult } from "@rackwalk/contract";
import { resolveLayoutOptions } from "../../src/layout/options.js";
import { applyChangeEvent, applyReadResult } from "../../src/sync/apply-event.js";
import { applyRefresh } from "../../src/sync/apply-refresh.js";
import { createWorldState, type WorldState } from "../../src/sync/world-state.js";
import type { ChangeEventSequenceCase, SyncStep } from "./arb/change-events.js";
import { REFRESH_INTERVAL } from "./sync-hall.js";

type SequenceWorld = Pick<
  ChangeEventSequenceCase,
  "registry" | "capabilitySet" | "connectionId" | "orderBasis" | "baselineOrder" | "initial"
>;

/** The provider order `value` in the case's basis. */
export function orderIn(sequence: Pick<SequenceWorld, "orderBasis">, value: number): ProviderOrder {
  return { basis: sequence.orderBasis, value };
}

/** The WorldState of the case's Cloud_Connection before its first full refresh. */
export function worldOfSequence(sequence: SequenceWorld): WorldState {
  const { registry, capabilitySet, connectionId } = sequence;
  return createWorldState({
    connectionId,
    settings: {
      registry,
      layoutOptions: resolveLayoutOptions({ registry, config: {}, layoutDefinition: null }),
      layoutDefinition: null,
      configuredRules: [],
    },
    capabilitySet,
    refreshInterval: REFRESH_INTERVAL,
  });
}

/** The WorldState after a full refresh of `initial` at `baselineOrder`, received at `now`. */
export function initialStateOf(sequence: SequenceWorld, now: number): WorldState {
  return applyRefresh(
    worldOfSequence(sequence),
    { inventory: sequence.initial, order: orderIn(sequence, sequence.baselineOrder) },
    now,
  );
}

/** The WorldState after one step, received at `now`. */
export function applyStep(state: WorldState, step: SyncStep, now: number): WorldState {
  return step.via === "change-event"
    ? applyChangeEvent(state, step.event as ChangeEvent, now)
    : applyReadResult(state, step.event as ReadResult, now);
}
