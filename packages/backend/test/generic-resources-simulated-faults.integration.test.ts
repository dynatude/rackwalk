// Integration test of the simulated resource faults (generic-resources Req 6.4, 6.5, 9.6, 9.7).
//
// The Simulated_Adapter runs with the default Extension modules (the Compute_Extension and the
// Generic_Extension), `percentWithoutStatus` 50, and a Fault_Rate, on a fake clock. The test reads
// the world with `retrieveInventory` every half second and puts each read through the real
// `normalize`, `mapLayout`, and `computeHealth` with no configured Health_Rule, as the
// Inventory_Service does. For each read it checks, for the Generic_Resources and the
// Storage_Resources alike:
// - a resource with a status reports `ok`, `warning`, or `fault`, and is Healthy, Degraded, or
//   Critical to match, on its own and as Generic_Equipment or Storage_Equipment (Req 6.5, 9.7);
// - a resource without a status reports no Health_Signal in any read, so no fault hits it, and is
//   Unknown, on its own and as Equipment (Req 6.4, 9.6);
// - each Generic_Rack and Storage_Rack has the most severe Health_State of its Equipment with a
//   status, so the Equipment without one counts toward no Rack (hall-model Req 4.22, Req 9.6);
// - a resource that reports `ok` reports exactly its Health_Signals of the first read, so a fault
//   recovers to the Health_Signals before the fault (hall-model Req 1.9).
// Over the run it checks that faults of both severities and recoveries happened for each kind.
import {
  type ConnectionId,
  type EntityKey,
  type HealthState,
  type Layout,
  type RawHealthSignal,
  type RawInventory,
  type SimSettings,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import { GENERIC_COUNTS, GENERIC_EXTENSION_NAME, GENERIC_KINDS } from "@rackwalk/extension-generic";
import { describe, expect, it } from "vitest";
import { SimulatedAdapter } from "../src/adapters/simulated/simulated-adapter.js";
import { entityKey } from "../src/core/keys.js";
import { buildExtensionRegistry } from "../src/extensions/registry.js";
import { computeHealth, type HealthResult } from "../src/health/compute-health.js";
import { normalize } from "../src/inventory/normalize.js";
import { mapLayout } from "../src/layout/map-layout.js";
import { resolveLayoutOptions } from "../src/layout/options.js";

const CONNECTION_ID = "sim-generic-faults" as ConnectionId;
const LOADED_AT = Date.UTC(2026, 0, 1);
const REFRESH_INTERVAL_MS = 30_000;
const STEP_MS = 500;
const RUN_MS = 90_000;

const SETTINGS: SimSettings = {
  seed: 4_242,
  regionCount: 1,
  availabilityZonesPerRegion: 2,
  hostsPerAvailabilityZone: 1,
  vmsPerAvailabilityZone: 1,
  // High enough that the 4 Storage_Resources with a status see faults of both severities.
  faultRate: 240,
  faultDuration: 3_000,
  extensionCounts: {
    [GENERIC_EXTENSION_NAME]: {
      [GENERIC_COUNTS.resourcesPerAvailabilityZone]: 8,
      [GENERIC_COUNTS.resourcesPerDataHallWithoutZone]: 4,
      [GENERIC_COUNTS.percentWithoutStatus]: 50,
    },
  },
};

const STATE_OF_STATUS: Readonly<Record<string, HealthState>> = {
  ok: "Healthy",
  warning: "Degraded",
  fault: "Critical",
};

const SEVERITY: Readonly<Record<HealthState, number>> = {
  Critical: 3,
  Degraded: 2,
  Unknown: 1,
  Healthy: 0,
};

type ResourceKind = typeof GENERIC_KINDS.resource | typeof GENERIC_KINDS.storageResource;

/** The resource kind whose Equipment each Rack_Kind holds. */
const KIND_OF_RACK: ReadonlyMap<string, ResourceKind> = new Map<string, ResourceKind>([
  [GENERIC_KINDS.rack, GENERIC_KINDS.resource],
  [GENERIC_KINDS.storageRack, GENERIC_KINDS.storageResource],
]);

interface Tracked {
  readonly kind: ResourceKind;
  readonly healthSignals: readonly RawHealthSignal[];
}

function statusOf(signals: readonly RawHealthSignal[]): unknown {
  return signals.find(({ name }) => name === STATUS_SIGNAL)?.value;
}

/** The Generic_Resources and the Storage_Resources of one read, by key. */
function resourcesOf(raw: RawInventory): Map<EntityKey, Tracked> {
  const resources = new Map<EntityKey, Tracked>();
  for (const resource of raw.fallbackResources) {
    resources.set(entityKey(CONNECTION_ID, resource.providerId), {
      kind: GENERIC_KINDS.resource,
      healthSignals: resource.healthSignals,
    });
  }
  for (const entity of raw.entities) {
    if (entity.kind !== GENERIC_KINDS.storageResource) continue;
    resources.set(entityKey(CONNECTION_ID, entity.providerId), {
      kind: GENERIC_KINDS.storageResource,
      healthSignals: entity.healthSignals,
    });
  }
  return resources;
}

const built = buildExtensionRegistry({});
if (!built.ok) {
  throw new Error(built.faults.map((fault) => fault.message).join("\n"));
}
const REGISTRY = built.registry;
const OPTIONS = resolveLayoutOptions({ registry: REGISTRY, config: {}, layoutDefinition: null });

async function readAt(adapter: SimulatedAdapter): Promise<RawInventory> {
  const result = await adapter.retrieveInventory();
  if (result.outcome !== "ok") {
    throw new Error(`The simulated read failed: ${result.outcome}`);
  }
  return result.value;
}

function healthOf(
  raw: RawInventory,
  capabilitySet: SimulatedAdapter["capabilitySet"],
  previousLayout: Layout,
  now: number,
): { health: HealthResult; layout: Layout } {
  const { inventory } = normalize({
    raw,
    topology: [],
    registry: REGISTRY,
    capabilitySet,
    connectionId: CONNECTION_ID,
    receivedAt: now,
  });
  const { layout } = mapLayout({
    inventory,
    layoutDefinitions: [],
    previousLayout,
    options: OPTIONS,
    declarations: REGISTRY.declarations,
    hostsAbsent: false,
  });
  const health = computeHealth({
    inventory,
    layout,
    configuredRules: [],
    declarations: REGISTRY.declarations,
    now,
    refreshIntervalMs: REFRESH_INTERVAL_MS,
  });
  return { health, layout };
}

interface Seen {
  Degraded: number;
  Critical: number;
  recoveries: number;
  rackChecks: number;
}

const newSeen = (): Seen => ({ Degraded: 0, Critical: 0, recoveries: 0, rackChecks: 0 });

describe("generic-resources: simulated resource faults", () => {
  it("faults only Generic_Resources and Storage_Resources with a status, rates them Degraded or Critical, and recovers them", async () => {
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

    const first = await readAt(adapter);
    const initial = resourcesOf(first);
    const withStatus = new Set(
      [...initial].filter(([, r]) => statusOf(r.healthSignals) !== undefined).map(([key]) => key),
    );
    const countOf = (kind: ResourceKind, keys: Iterable<EntityKey>): number =>
      [...keys].filter((key) => initial.get(key)?.kind === kind).length;
    // 20 resources, of which the 8 of a Storage_Type are Storage_Resources (design choice 25). Of
    // the 12 Generic_Resources and of the 8 Storage_Resources, half are without a status, the rest
    // reporting `ok` (Req 6.4, 9.6).
    expect(countOf(GENERIC_KINDS.resource, initial.keys())).toBe(12);
    expect(countOf(GENERIC_KINDS.storageResource, initial.keys())).toBe(8);
    expect(countOf(GENERIC_KINDS.resource, withStatus)).toBe(6);
    expect(countOf(GENERIC_KINDS.storageResource, withStatus)).toBe(4);
    for (const key of withStatus) {
      expect(statusOf(initial.get(key)?.healthSignals ?? [])).toBe("ok");
    }

    const seen = new Map<ResourceKind, Seen>([
      [GENERIC_KINDS.resource, newSeen()],
      [GENERIC_KINDS.storageResource, newSeen()],
    ]);
    const seenOf = (kind: ResourceKind): Seen => {
      const kindSeen = seen.get(kind);
      if (kindSeen === undefined) throw new Error(`No counters for ${kind}`);
      return kindSeen;
    };
    const faulted = new Set<EntityKey>();
    let layout: Layout = { dataHalls: [] };
    for (let at = LOADED_AT; at <= LOADED_AT + RUN_MS; at += STEP_MS) {
      now = at;
      const raw = at === LOADED_AT ? first : await readAt(adapter);
      const result = healthOf(raw, adapter.capabilitySet, layout, at);
      layout = result.layout;
      const { health } = result;

      const current = resourcesOf(raw);
      expect(current.size).toBe(initial.size);
      const states = new Map<EntityKey, HealthState>();
      for (const [key, resource] of current) {
        const start = initial.get(key);
        expect(start?.kind, `${key} is a generated resource of the same kind`).toBe(resource.kind);
        const state = health.items.get(key)?.state;
        expect(health.equipment.get(key)?.state, `Equipment of ${key}`).toBe(state);
        const kindSeen = seenOf(resource.kind);

        if (!withStatus.has(key)) {
          // Req 6.4, 9.6: no status, no fault, Unknown.
          expect(resource.healthSignals, key).toStrictEqual([]);
          expect(state, key).toBe("Unknown");
          continue;
        }
        const status = statusOf(resource.healthSignals);
        expect(["ok", "warning", "fault"], `status of ${key}`).toContain(status);
        const expected = STATE_OF_STATUS[status as string];
        expect(state, `${key} with status ${String(status)}`).toBe(expected);
        states.set(key, expected as HealthState);

        if (status === "ok") {
          // The Health_Signals before every fault are those of the first read.
          expect(resource.healthSignals, key).toStrictEqual(start?.healthSignals);
          if (faulted.delete(key)) {
            kindSeen.recoveries += 1;
          }
        } else if (!faulted.has(key)) {
          faulted.add(key);
          kindSeen[expected as "Degraded" | "Critical"] += 1;
        }
      }

      // Equipment without a status counts toward no Generic_Rack or Storage_Rack (hall-model
      // Req 4.22, Req 3.5, 9.6).
      for (const dataHall of layout.dataHalls) {
        for (const row of dataHall.rows) {
          for (const rack of row.racks) {
            const kind = KIND_OF_RACK.get(rack.rackKind);
            if (kind === undefined) {
              continue;
            }
            const counted = rack.placements
              .map(({ entityKey: key }) => states.get(key))
              .filter((state): state is HealthState => state !== undefined);
            if (counted.length === 0) {
              continue;
            }
            const worst = counted.reduce((a, b) => (SEVERITY[b] > SEVERITY[a] ? b : a));
            expect(health.racks.get(rack.id)?.state, `${rack.rackKind} ${rack.id}`).toBe(worst);
            seenOf(kind).rackChecks += 1;
          }
        }
      }
    }

    for (const [kind, kindSeen] of seen) {
      expect(kindSeen.Degraded, `${kind} Degraded`).toBeGreaterThan(0);
      expect(kindSeen.Critical, `${kind} Critical`).toBeGreaterThan(0);
      expect(kindSeen.recoveries, `${kind} recoveries`).toBeGreaterThan(0);
      expect(kindSeen.rackChecks, `${kind} rack checks`).toBeGreaterThan(0);
    }
  }, 60_000);
});
