// Integration test of the simulated network faults (network-topology Req 4.1, 4.4, 11.16 to 11.18).
//
// The Simulated_Adapter runs with the Compute_Extension and the Network_Extension, a fixed seed,
// and a Fault_Rate on a fake clock. A Fault_Rate of 30 per minute puts a fault slot every 2
// seconds, and a Fault_Duration of 1 second ends each fault before the next slot, so at most one
// fault runs at a time and every observed change belongs to the fault under test.
//
// The test advances a copy of the adapter's schedule (the same seed, settings, and Extensions, so
// the same world and the same changes, Req 1.6) slot by slot and takes the fault instances from
// the changes it produces: the `fault` change names the faulted item, kind, and severity, and the
// `spread` changes name the cabled ports that a port-down fault also sets Down (design choice 8).
// At the start of a chosen fault and at its recovery it reads the world from the adapter and puts
// the read through the real `normalize`, `mapLayout`, and `computeHealth` with no configured
// Health_Rule, as the Inventory_Service does. It checks:
// - a port-down fault (Critical Network_Port fault) turns both ports, their Network_Cable, and both
//   Equipment items Critical, and each Network of which the ports are members Degraded or Critical
//   (Req 4.1, 11.16);
// - a cable fault (Degraded Network_Port fault, a lower speed on one port) turns only the
//   Network_Cable Degraded and changes the Health_State of nothing else (Req 11.17);
// - an interface fault turns the Virtual_Interface and its VM_Server Critical (Req 4.4, 11.18);
// - at each recovery every touched port or interface reports its Health_Signals from before the
//   fault again, and every item, Equipment item, Rack, Row, and Data_Hall has its Health_State from
//   before the fault again.
import {
  type ConnectionId,
  type FieldValue,
  type HealthState,
  type ItemKey,
  type Layout,
  NETWORK_STATE,
  type ProviderId,
  type RawComponent,
  type RawHealthSignal,
  type RawInventory,
  type RawLink,
  type SimSettings,
} from "@rackwalk/contract";
import {
  FAULT_SPEED_MBPS,
  NETWORK_KINDS,
  NETWORK_SIGNALS,
  networkExtension,
} from "@rackwalk/extension-network";
import { describe, expect, it } from "vitest";
import { generateWorld } from "../src/adapters/simulated/generate.js";
import {
  type ActiveFault,
  advance,
  createSchedule,
  type FaultChange,
  type ScheduleState,
  type SpreadChange,
  slotTime,
} from "../src/adapters/simulated/schedule.js";
import { SimulatedAdapter } from "../src/adapters/simulated/simulated-adapter.js";
import { componentKey, entityKey, linkKey } from "../src/core/keys.js";
import { computeExtension } from "../src/extensions/compute.js";
import { buildExtensionRegistry } from "../src/extensions/registry.js";
import { computeHealth, type HealthResult } from "../src/health/compute-health.js";
import { normalize } from "../src/inventory/normalize.js";
import { mapLayout } from "../src/layout/map-layout.js";
import { resolveLayoutOptions } from "../src/layout/options.js";

const CONNECTION_ID = "sim-network-faults" as ConnectionId;
const LOADED_AT = Date.UTC(2026, 0, 1);
const REFRESH_INTERVAL_MS = 30_000;
/** One fault slot every 2 seconds. */
const FAULT_RATE = 30;
/** Shorter than the slot spacing, so no two faults overlap. */
const FAULT_DURATION_MS = 1_000;
/** The slots the test goes through at most before it gives up on a scenario. */
const MAX_SLOTS = 3_000;
/** The fault instances of each scenario that the test checks. */
const TARGET = 2;

const SETTINGS: SimSettings = {
  seed: 7_311,
  regionCount: 1,
  availabilityZonesPerRegion: 2,
  hostsPerAvailabilityZone: 2,
  vmsPerAvailabilityZone: 3,
  faultRate: FAULT_RATE,
  faultDuration: FAULT_DURATION_MS,
  // The network counts take their declared defaults: 2 leaf Switches per zone, 2 spine Switches,
  // 2 Network_Ports per Host, 1 Virtual_Interface per VM, and 4 Networks per zone.
  extensionCounts: {},
};

const LINK = NETWORK_SIGNALS.linkState;
const ADMIN = NETWORK_SIGNALS.administrativeState;
const SPEED = NETWORK_SIGNALS.speed;
const FAULT_STATUS = NETWORK_SIGNALS.faultStatus;

const built = buildExtensionRegistry({}, [computeExtension, networkExtension]);
if (!built.ok) {
  throw new Error(built.faults.map((fault) => fault.message).join("\n"));
}
const REGISTRY = built.registry;
const OPTIONS = resolveLayoutOptions({ registry: REGISTRY, config: {}, layoutDefinition: null });

interface Observation {
  readonly raw: RawInventory;
  readonly health: HealthResult;
}

function signalOf(signals: readonly RawHealthSignal[], name: string): FieldValue | undefined {
  return signals.find((signal) => signal.name === name)?.value;
}

function componentOf(raw: RawInventory, id: ProviderId): RawComponent {
  const found = raw.components.find((component) => component.providerId === id);
  if (found === undefined) {
    throw new Error(`The read holds no Component ${id}`);
  }
  return found;
}

function cableOf(raw: RawInventory, portId: ProviderId): RawLink {
  const found = raw.links.find(
    (link) => link.kind === NETWORK_KINDS.networkCable && link.endpoints.includes(portId),
  );
  if (found === undefined) {
    throw new Error(`The read holds no Network_Cable of ${portId}`);
  }
  return found;
}

/** The Health_State of every item, Equipment item, Rack, Row, and Data_Hall, each by its own key. */
function statesOf(health: HealthResult): Map<string, HealthState> {
  const states = new Map<string, HealthState>();
  for (const [key, entry] of health.items) states.set(`item:${key}`, entry.state);
  for (const [key, entry] of health.equipment) states.set(`equipment:${key}`, entry.state);
  for (const [key, entry] of health.racks) states.set(`rack:${key}`, entry.state);
  for (const [key, entry] of health.rows) states.set(`row:${key}`, entry.state);
  for (const [key, entry] of health.dataHalls) states.set(`data-hall:${key}`, entry.state);
  return states;
}

/** The keys whose Health_State differs between two results of `statesOf`. */
function changedKeys(
  before: ReadonlyMap<string, HealthState>,
  after: ReadonlyMap<string, HealthState>,
): string[] {
  const keys = new Set([...before.keys(), ...after.keys()]);
  return [...keys].filter((key) => before.get(key) !== after.get(key)).sort();
}

type Scenario = "port-down" | "cable" | "interface";

function scenarioOf(fault: ActiveFault): Scenario | null {
  if (fault.collection !== "components") {
    return null;
  }
  if (fault.kind === NETWORK_KINDS.networkPort) {
    return fault.severity === "Critical" ? "port-down" : "cable";
  }
  if (fault.kind === NETWORK_KINDS.virtualInterface && fault.severity === "Critical") {
    return "interface";
  }
  return null;
}

describe("network-topology: simulated network faults", () => {
  it("rates port-down, cable, and interface faults as declared and recovers each to the prior state", async () => {
    let now = LOADED_AT;
    const adapter = new SimulatedAdapter({
      connection: {
        id: CONNECTION_ID,
        simSettings: SETTINGS,
        capabilityRemovals: [],
        excludedResourceTypes: [],
      },
      registry: REGISTRY,
      clock: { now: () => now },
      loadedAt: LOADED_AT,
    });

    // The copy of the adapter's schedule from which the test takes the fault instances.
    let schedule: ScheduleState = createSchedule(
      generateWorld(SETTINGS, REGISTRY.declarations, adapter.seed, {
        capabilitySet: adapter.capabilitySet,
        excludedResourceTypes: [],
        startTime: LOADED_AT,
      }),
      SETTINGS,
      REGISTRY.declarations,
      CONNECTION_ID,
    );

    let layout: Layout = { dataHalls: [] };
    async function observe(at: number): Promise<Observation> {
      now = at;
      const result = await adapter.retrieveInventory();
      if (result.outcome !== "ok") {
        throw new Error(`The simulated read failed: ${result.outcome}`);
      }
      const raw = result.value;
      const { inventory } = normalize({
        raw,
        topology: [],
        registry: REGISTRY,
        capabilitySet: adapter.capabilitySet,
        connectionId: CONNECTION_ID,
        receivedAt: at,
      });
      layout = mapLayout({
        inventory,
        layoutDefinitions: [],
        previousLayout: layout,
        options: OPTIONS,
        declarations: REGISTRY.declarations,
        hostsAbsent: false,
      }).layout;
      const health = computeHealth({
        inventory,
        layout,
        configuredRules: [],
        declarations: REGISTRY.declarations,
        now: at,
        refreshIntervalMs: REFRESH_INTERVAL_MS,
      });
      return { raw, health };
    }

    const baseline = await observe(LOADED_AT);
    const baselineStates = statesOf(baseline.health);
    // The world holds the network items whose faults the test checks.
    const kinds = new Set(baseline.raw.components.map(({ kind }) => kind));
    expect(kinds).toContain(NETWORK_KINDS.networkPort);
    expect(kinds).toContain(NETWORK_KINDS.virtualInterface);
    expect(baseline.raw.links.some(({ kind }) => kind === NETWORK_KINDS.networkCable)).toBe(true);

    const seen = { "port-down": 0, "port-down-member": 0, cable: 0, interface: 0 };
    const done = () =>
      seen["port-down-member"] >= TARGET && seen.cable >= TARGET && seen.interface >= TARGET;

    for (let slot = 1; slot <= MAX_SLOTS && !done(); slot += 1) {
      const at = slotTime(LOADED_AT, FAULT_RATE, slot);
      const started = advance(schedule, at);
      schedule = started.state;
      const change = started.changes.find((c): c is FaultChange => c.type === "fault");
      if (change === undefined) {
        continue;
      }
      const scenario = scenarioOf(change.fault);
      if (scenario === null || (scenario !== "port-down" && seen[scenario] >= TARGET)) {
        continue;
      }
      if (scenario === "port-down" && seen["port-down-member"] >= TARGET) {
        continue;
      }
      // Only this fault runs, so every change of Health_State below is its own.
      expect(schedule.activeFaults).toHaveLength(1);
      const spreads = started.changes.filter((c): c is SpreadChange => c.type === "spread");
      const faultedId = change.fault.providerId;

      const during = await observe(at);
      const duringStates = statesOf(during.health);
      const stateOfItem = (key: ItemKey) => during.health.items.get(key)?.state;
      const stateOfEquipment = (owner: ProviderId) =>
        during.health.equipment.get(entityKey(CONNECTION_ID, owner))?.state;

      // The adapter reports the Health_Signals that the schedule's changes give.
      expect(componentOf(during.raw, faultedId).healthSignals).toStrictEqual(change.after);
      for (const spread of spreads) {
        expect(componentOf(during.raw, spread.providerId).healthSignals).toStrictEqual(
          spread.after,
        );
      }

      const faulted = componentOf(during.raw, faultedId);
      if (scenario === "port-down") {
        // Req 11.16: the port and its one cabled port go Down while administratively Up.
        const cable = cableOf(during.raw, faultedId);
        const farId = cable.endpoints[0] === faultedId ? cable.endpoints[1] : cable.endpoints[0];
        expect(spreads.map(({ providerId }) => providerId)).toStrictEqual([farId]);
        const ports = [faulted, componentOf(during.raw, farId)];
        const networks = new Set<ProviderId>();
        for (const port of ports) {
          expect(signalOf(port.healthSignals, LINK), port.providerId).toBe(
            NETWORK_STATE.linkState.down,
          );
          expect(signalOf(port.healthSignals, ADMIN), port.providerId).toBe(
            NETWORK_STATE.administrativeState.up,
          );
          expect(stateOfItem(componentKey(CONNECTION_ID, port.providerId)), port.providerId).toBe(
            "Critical",
          );
          // Req 4.1: the Network_Port counts toward its Host_Server or Switch_Equipment.
          expect(stateOfEquipment(port.entityProviderId), `Equipment of ${port.providerId}`).toBe(
            "Critical",
          );
          for (const network of port.groupEntities ?? []) networks.add(network);
        }
        expect(stateOfItem(linkKey(CONNECTION_ID, cable.providerId)), cable.providerId).toBe(
          "Critical",
        );
        for (const network of networks) {
          expect(["Degraded", "Critical"], `Network ${network}`).toContain(
            stateOfItem(entityKey(CONNECTION_ID, network)),
          );
        }
        seen["port-down"] += 1;
        if (networks.size > 0) {
          seen["port-down-member"] += 1;
        }
      } else if (scenario === "cable") {
        // Req 11.17: one port of the cable reports a lower speed; the fault does not spread.
        expect(spreads).toHaveLength(0);
        const cable = cableOf(during.raw, faultedId);
        const farId = cable.endpoints[0] === faultedId ? cable.endpoints[1] : cable.endpoints[0];
        const farSpeed = signalOf(componentOf(during.raw, farId).healthSignals, SPEED);
        expect(signalOf(faulted.healthSignals, SPEED)).toBe(FAULT_SPEED_MBPS);
        expect(typeof farSpeed === "number" && farSpeed > FAULT_SPEED_MBPS).toBe(true);
        // Only the Network_Cable changes its Health_State, to Degraded.
        const cableKey = linkKey(CONNECTION_ID, cable.providerId);
        expect(stateOfItem(cableKey)).toBe("Degraded");
        expect(changedKeys(baselineStates, duringStates)).toStrictEqual([`item:${cableKey}`]);
        seen.cable += 1;
      } else {
        // Req 11.18 and 4.4: the interface and its VM_Server are Critical.
        expect(spreads).toHaveLength(0);
        expect(signalOf(faulted.healthSignals, FAULT_STATUS)).toBe(NETWORK_STATE.faultStatus.fault);
        expect(stateOfItem(componentKey(CONNECTION_ID, faultedId))).toBe("Critical");
        expect(stateOfEquipment(faulted.entityProviderId), "VM_Server").toBe("Critical");
        seen.interface += 1;
      }

      // The recovery: the fault and each spread end together after the Fault_Duration.
      const endsAt = change.fault.endsAt;
      expect(endsAt).toBe(at + FAULT_DURATION_MS);
      const ended = advance(schedule, endsAt ?? at);
      schedule = ended.state;
      expect(ended.changes.map(({ type }) => type)).toStrictEqual([
        "recovery",
        ...spreads.map(() => "spread-recovery"),
      ]);
      expect(schedule.activeFaults).toHaveLength(0);

      const after = await observe(endsAt ?? at);
      expect(componentOf(after.raw, faultedId).healthSignals).toStrictEqual(change.before);
      for (const spread of spreads) {
        expect(componentOf(after.raw, spread.providerId).healthSignals).toStrictEqual(
          spread.before,
        );
      }
      expect(changedKeys(baselineStates, statesOf(after.health))).toStrictEqual([]);
    }

    expect(seen["port-down-member"]).toBeGreaterThanOrEqual(TARGET);
    expect(seen.cable).toBeGreaterThanOrEqual(TARGET);
    expect(seen.interface).toBeGreaterThanOrEqual(TARGET);
  }, 60_000);
});
