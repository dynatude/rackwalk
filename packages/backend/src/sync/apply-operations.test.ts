// Unit tests of the pending overlay and the `operations` step (vm-operations tasks.md, task 3.1;
// design choices 4 and 5; Req 5.8, 5.15 to 5.17).
import {
  type ActiveOperation,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ConnectionId,
  type Entity,
  type EntityKey,
  type HallChange,
  type OperationId,
  type OperationName,
  STATUS_SIGNAL,
  type StateSyncUpdate,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import { FakeTime } from "../../test/support/fake-runtime.js";
import { FIXTURE_OPERATIONS } from "../../test/support/fixture-extension.js";
import { dataHallId, entityKey } from "../core/keys.js";
import { layoutAndStateOf } from "../hall-data/hall-data-service.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { applyOperations } from "./apply-operations.js";
import { applyRefresh } from "./apply-refresh.js";
import { diff } from "./diff.js";
import { pendingOverlays } from "./overlay.js";
import { StateSync, type StateSyncEmission } from "./state-sync.js";
import { createWorldState, type WorldState } from "./world-state.js";

const C = "conn-ops" as ConnectionId;
const T0 = 1_000_000;
const HALL = dataHallId(C, "region-1");
const POWER_OFF = COMPUTE_FEATURES.powerOff as string as OperationName;
const ENTER_MAINTENANCE = COMPUTE_FEATURES.enterMaintenance as string as OperationName;

function entity(id: string, kind: typeof COMPUTE_KINDS.vm | typeof COMPUTE_KINDS.host): Entity {
  const vm = kind === COMPUTE_KINDS.vm;
  return {
    key: entityKey(C, id),
    providerId: id,
    kind,
    name: id,
    region: "region-1",
    availabilityZone: "zone-a",
    healthSignals: [{ name: STATUS_SIGNAL, value: "ok", reportedAt: T0 }],
    fields: vm
      ? {
          powerState: "Running",
          vcpuCount: 2,
          memoryBytes: 1024,
          ipAddresses: [],
          lastPowerChange: 0,
        }
      : { maintenanceMode: false },
    ...(vm
      ? { pairAssociations: { [COMPUTE_KINDS.hostingAssociation]: [entityKey(C, "h1")] } }
      : {}),
  };
}

const V1 = entityKey(C, "v1");
const H1 = entityKey(C, "h1");

function refreshed(): WorldState {
  const initial = createWorldState({
    connectionId: C,
    settings: {
      registry: FIXTURE_REGISTRY,
      layoutOptions: resolveLayoutOptions({
        registry: FIXTURE_REGISTRY,
        config: {},
        layoutDefinition: null,
      }),
      layoutDefinitions: [],
      configuredRules: [],
    },
    capabilitySet: FIXTURE_REGISTRY.features.map(({ id }) => id),
    refreshInterval: 30_000,
  });
  return applyRefresh(
    initial,
    {
      inventory: {
        connectionId: C,
        regions: [{ name: "region-1" }],
        availabilityZones: [{ name: "zone-a", region: "region-1" }],
        entities: [entity("h1", COMPUTE_KINDS.host), entity("v1", COMPUTE_KINDS.vm)],
        components: [],
        links: [],
      },
      order: { basis: "sequence", value: 1 },
    },
    T0,
  );
}

function active(id: string, operation: OperationName, target: EntityKey): ActiveOperation {
  return { id: id as OperationId, operation, target, submittedBy: "Ada", startedAt: T0 };
}

const changesOf = (update: StateSyncUpdate): HallChange[] =>
  update.parts.flatMap((part) => (part.kind === "hall" ? part.changes : []));

const powerStateOf = (state: WorldState, key: EntityKey): unknown =>
  state.inventory.entities.find((e) => e.key === key)?.fields.powerState;

describe("pendingOverlays", () => {
  it("overlays the state field with the declared pending value, and nothing for an Operation without one", () => {
    const operations = new Map(
      [
        active("op-1", POWER_OFF, V1),
        active("op-2", ENTER_MAINTENANCE, H1),
        active("op-3", FIXTURE_OPERATIONS.isolate, entityKey(C, "nic") as EntityKey),
        active("op-4", "Unknown_Operation" as OperationName, entityKey(C, "x")),
      ].map((op) => [op.id, op]),
    );
    const overlays = pendingOverlays(operations, FIXTURE_REGISTRY.declarations);
    expect(overlays.get(V1)).toEqual({ powerState: "Pending" });
    expect(overlays.has(H1)).toBe(false);
    expect(overlays.has(entityKey(C, "nic"))).toBe(true);
    expect(overlays.has(entityKey(C, "x"))).toBe(false);
  });
});

describe("applyOperations (Req 5.8, 5.15 to 5.17)", () => {
  it("sends the Pending Power_State and the active Operation while the Inventory keeps the provider value", () => {
    const prev = refreshed();
    const { state, update } = applyOperations(prev, { upsert: [active("op-1", POWER_OFF, V1)] });

    expect(powerStateOf(state, V1)).toBe("Running");
    expect(state.health).toBe(prev.health);
    expect(update).toEqual(diff(prev, state));
    expect(changesOf(update).map((change) => change.change)).toEqual(["entity", "operation"]);
    const sent = changesOf(update)[0];
    expect(sent?.change === "entity" && sent.entity.fields.powerState).toBe("Pending");

    const data = layoutAndStateOf(state, HALL);
    expect(data?.operations).toEqual([active("op-1", POWER_OFF, V1)]);
    expect(data?.entities.find((e) => e.key === V1)?.fields.powerState).toBe("Pending");
  });

  it("sends no change of a provider value that the overlay hides (Req 5.15)", () => {
    const pending = applyOperations(refreshed(), { upsert: [active("op-1", POWER_OFF, V1)] }).state;
    const stopped: WorldState = {
      ...pending,
      inventory: {
        ...pending.inventory,
        entities: pending.inventory.entities.map((e) =>
          e.key === V1 ? { ...e, fields: { ...e.fields, powerState: "Stopped" } } : e,
        ),
      },
    };
    expect(changesOf(diff(pending, stopped))).toEqual([]);
  });

  it("shows the provider value again and ends the Operation when it is removed (Req 5.8)", () => {
    const pending = applyOperations(refreshed(), { upsert: [active("op-1", POWER_OFF, V1)] }).state;
    const { state, update } = applyOperations(pending, { remove: ["op-1" as OperationId] });

    expect(update).toEqual(diff(pending, state));
    const changes = changesOf(update);
    expect(changes.map((change) => change.change)).toEqual(["entity", "operation-ended"]);
    expect(changes[0]?.change === "entity" && changes[0].entity.fields.powerState).toBe("Running");
    expect(layoutAndStateOf(state, HALL)?.operations).toEqual([]);
  });

  it("sends only the Operation for a Host Operation, which has no pending value, and nothing for a repeat", () => {
    const prev = refreshed();
    const op = active("op-2", ENTER_MAINTENANCE, H1);
    const { state, update } = applyOperations(prev, { upsert: [op] });
    expect(changesOf(update)).toEqual([{ change: "operation", operation: op }]);
    expect(update).toEqual(diff(prev, state));

    const repeat = applyOperations(state, { upsert: [op], remove: ["missing" as OperationId] });
    expect(repeat.state).toBe(state);
    expect(repeat.update.parts).toEqual([]);
  });
});

describe("StateSync.applyOperations and onStep (design choices 4, 5)", () => {
  it("runs an `operations` step and calls the step listener after the sink", () => {
    const time = new FakeTime(T0);
    const calls: string[] = [];
    const emissions: StateSyncEmission[] = [];
    const sync = new StateSync({
      clock: time,
      timers: time,
      storage: { saveLayout: () => {} },
      sink: (emission) => {
        emissions.push(emission);
        calls.push(`sink:${emission.step}`);
      },
      onStep: (connectionId, state) => calls.push(`step:${connectionId}:${state.operations.size}`),
    });
    sync.addConnection(refreshed(), {
      readOne: () => Promise.resolve({ outcome: "provider-error", problem: "none" }),
    });

    const update = sync.applyOperations(C, { upsert: [active("op-1", POWER_OFF, V1)] });
    expect(emissions.map(({ step }) => step)).toEqual(["operations"]);
    expect(emissions[0]?.update).toEqual(update);
    expect(sync.state(C)?.operations.size).toBe(1);

    // A step that changes nothing still reaches the listener and sends nothing.
    expect(sync.applyOperations(C, { remove: ["missing" as OperationId] })).toBeUndefined();
    expect(calls).toEqual(["sink:operations", `step:${C}:1`, `step:${C}:1`]);
  });
});
