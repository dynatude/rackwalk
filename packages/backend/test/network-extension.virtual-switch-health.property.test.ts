// Feature: network-topology, Property 14: Virtual_Switches stay Healthy whatever the interfaces do.
// For all derivation inputs with any Connection_State and fault status of each Virtual_Interface,
// normalized with the Compute and Network modules and every Health_Signal received within the
// Staleness_Threshold, with no configured Health_Rule, the Health_Aggregator assigns Healthy to
// every Virtual_Switch, the Switch_Equipment item of every Virtual_Switch, every access port and
// uplink port, and every Network_Cable between two uplink ports, and a Virtual_Interface that
// reports a fault or the Connection_State Unknown changes the Health_State of no derived item other
// than its Virtual_Link.
//
// **Validates: Requirements 14.12, 6.19, 6.20, 6.21**
//
// The cases hold Networks of all five kinds (some with their own fault status), the relation from
// subnets to reported virtual networks, to other Networks, and to unreported identifiers, and VMs
// whose Virtual_Interfaces have any memberships, any Connection_State or none, and any fault status
// or none. The derivation of the built `@rackwalk/extension-network` adds its items to the read,
// which goes through the real `normalize`, `mapLayout`, and `computeHealth` with every Health_Signal
// received at `now`. Every derived item except the Virtual_Links must be Healthy, so the state of a
// Virtual_Interface reaches no other derived item.
import {
  COMPUTE_KINDS,
  type ConnectionId,
  type FieldValue,
  type ItemKey,
  NETWORK_STATE,
  type ProviderId,
  type RawComponent,
  type RawEntity,
  type RawHealthSignal,
  type RawInventory,
} from "@rackwalk/contract";
import {
  deriveVirtualSwitches,
  NETWORK_FIELDS,
  NETWORK_KINDS,
  NETWORK_SIGNALS,
  networkExtension,
} from "@rackwalk/extension-network";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { simulatedCapabilitySet } from "../src/adapters/simulated/capabilities.js";
import { componentKey, entityKey, linkKey } from "../src/core/keys.js";
import { computeExtension } from "../src/extensions/compute.js";
import { buildExtensionRegistry } from "../src/extensions/registry.js";
import { computeHealth } from "../src/health/compute-health.js";
import { normalize } from "../src/inventory/normalize.js";
import { mapLayout } from "../src/layout/map-layout.js";
import { arbLayoutOptions, emptyLayout } from "./support/arb/layout.js";

const NUM_RUNS = 100;
const CONN = "conn-virtual-switch-health" as ConnectionId;
const REGION = "region-1";
const ZONE = "az-1";
const NOW = 1_800_000_000_000;
const REFRESH_MS = 30_000;

const KIND = NETWORK_STATE.networkKind;
const CONNECTION = NETWORK_STATE.connectionState;
const FAULT = NETWORK_STATE.faultStatus;

const built = buildExtensionRegistry({}, [computeExtension, networkExtension]);
if (!built.ok) {
  throw new Error(built.faults.map((fault) => fault.message).join("\n"));
}
const REGISTRY = built.registry;
const CAPABILITY_SET = simulatedCapabilitySet(REGISTRY, { capabilityRemovals: [] });

// ---------------------------------------------------------------------------------------------
// Generated cases
// ---------------------------------------------------------------------------------------------

interface NetworkCase {
  readonly kind: string;
  readonly faultStatus: string | undefined;
  /** For a subnet: the index of a Network, or -1 for an unreported identifier, or none. */
  readonly virtualNetwork: number | undefined;
}

interface InterfaceCase {
  readonly networks: readonly number[];
  readonly connectionState: string | undefined;
  readonly faultStatus: string | undefined;
}

interface Scenario {
  readonly networks: readonly NetworkCase[];
  readonly vms: readonly (readonly InterfaceCase[])[];
}

const scenarioArb: fc.Arbitrary<Scenario> = fc.integer({ min: 1, max: 6 }).chain((count) =>
  fc.record({
    networks: fc.array(
      fc.record({
        kind: fc.oneof(
          { weight: 3, arbitrary: fc.constant(KIND.subnet) },
          { weight: 2, arbitrary: fc.constant(KIND.virtualNetwork) },
          { weight: 1, arbitrary: fc.constantFrom(KIND.vlan, KIND.portGroup, KIND.other) },
        ),
        faultStatus: fc.option(fc.constantFrom(FAULT.noFault, FAULT.warning, FAULT.fault), {
          nil: undefined,
        }),
        virtualNetwork: fc.option(fc.integer({ min: -1, max: count - 1 }), {
          nil: undefined,
          freq: 4,
        }),
      }),
      { minLength: count, maxLength: count },
    ),
    vms: fc.array(
      fc.array(
        fc.record({
          networks: fc.subarray(Array.from({ length: count }, (_, index) => index)),
          connectionState: fc.option(
            fc.constantFrom(
              CONNECTION.connected,
              CONNECTION.disconnected,
              CONNECTION.pending,
              CONNECTION.unknown,
            ),
            { nil: undefined, freq: 6 },
          ),
          faultStatus: fc.option(fc.constantFrom(FAULT.noFault, FAULT.fault), { nil: undefined }),
        }),
        { maxLength: 3 },
      ),
      { minLength: 1, maxLength: 3 },
    ),
  }),
);

// ---------------------------------------------------------------------------------------------
// The read of a scenario
// ---------------------------------------------------------------------------------------------

const pid = (id: string) => id as ProviderId;

function networkOf(item: NetworkCase, index: number): RawEntity {
  return {
    providerId: pid(`network-${index}`),
    kind: NETWORK_KINDS.network,
    name: `network-${index}`,
    region: REGION,
    healthSignals:
      item.faultStatus === undefined
        ? []
        : [{ name: NETWORK_SIGNALS.faultStatus, value: item.faultStatus }],
    fields: { [NETWORK_FIELDS.networkKind]: item.kind },
  };
}

function vmOf(index: number): RawEntity {
  return {
    providerId: pid(`vm-${index}`),
    kind: COMPUTE_KINDS.vm,
    name: `vm-${index}`,
    region: REGION,
    availabilityZone: ZONE,
    healthSignals: [{ name: "status", value: "ok" }],
    fields: {
      powerState: "Running",
      vcpuCount: 2,
      memoryBytes: 4_294_967_296,
      ipAddresses: [],
      lastPowerChange: NOW - 60_000,
    },
  };
}

function interfaceOf(item: InterfaceCase, vm: number, index: number): RawComponent {
  const fields: Record<string, FieldValue> = {};
  const healthSignals: RawHealthSignal[] = [];
  if (item.connectionState !== undefined) {
    fields[NETWORK_FIELDS.connectionState] = item.connectionState;
    healthSignals.push({ name: NETWORK_SIGNALS.connectionState, value: item.connectionState });
  }
  if (item.faultStatus !== undefined) {
    healthSignals.push({ name: NETWORK_SIGNALS.faultStatus, value: item.faultStatus });
  }
  return {
    providerId: pid(`vm-${vm}-vif-${index}`),
    kind: NETWORK_KINDS.virtualInterface,
    name: `vm-${vm}-vif-${index}`,
    entityProviderId: pid(`vm-${vm}`),
    healthSignals,
    fields,
    groupEntities: item.networks.map((network) => pid(`network-${network}`)),
  };
}

function readOf(scenario: Scenario) {
  const networks = scenario.networks.map(networkOf);
  const interfaces = scenario.vms.flatMap((vifs, vm) =>
    vifs.map((item, index) => interfaceOf(item, vm, index)),
  );
  const virtualNetworkOf = new Map<ProviderId, ProviderId>();
  scenario.networks.forEach((item, index) => {
    if (item.kind === KIND.subnet && item.virtualNetwork !== undefined) {
      virtualNetworkOf.set(
        pid(`network-${index}`),
        pid(item.virtualNetwork < 0 ? "unreported-vnet" : `network-${item.virtualNetwork}`),
      );
    }
  });
  const derived = deriveVirtualSwitches({ networks, interfaces, virtualNetworkOf });
  const raw: RawInventory = {
    order: { basis: "sequence", value: 0 },
    regions: [{ name: REGION }],
    availabilityZones: [{ name: ZONE, region: REGION }],
    entities: [...scenario.vms.map((_, index) => vmOf(index)), ...networks, ...derived.entities],
    components: [...interfaces, ...derived.components],
    links: derived.links,
    fallbackResources: [],
    incompleteReads: [],
  };
  return { raw, derived };
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

describe("Feature: network-topology, Property 14: Virtual_Switches stay Healthy whatever the interfaces do", () => {
  it("rates every derived item except the Virtual_Links Healthy", () => {
    const seen = { uplinks: 0, troubledAccess: 0 };
    fc.assert(
      fc.property(scenarioArb, arbLayoutOptions(REGISTRY), (scenario, options) => {
        const { raw, derived } = readOf(scenario);
        const { inventory } = normalize({
          raw,
          topology: [],
          registry: REGISTRY,
          capabilitySet: CAPABILITY_SET,
          connectionId: CONN,
          receivedAt: NOW,
        });
        const { layout } = mapLayout({
          inventory,
          layoutDefinitions: [],
          previousLayout: emptyLayout(),
          options,
          declarations: REGISTRY.declarations,
          hostsAbsent: true,
        });
        const health = computeHealth({
          inventory,
          layout,
          configuredRules: [],
          declarations: REGISTRY.declarations,
          now: NOW,
          refreshIntervalMs: REFRESH_MS,
        });

        const checked: ItemKey[] = [
          ...derived.entities.map((item) => entityKey(CONN, item.providerId)),
          ...derived.components.map((item) => componentKey(CONN, item.providerId)),
          ...derived.links
            .filter((item) => item.kind === NETWORK_KINDS.networkCable)
            .map((item) => linkKey(CONN, item.providerId)),
        ];
        for (const key of checked) {
          const entry = health.items.get(key);
          expect(entry?.state, `${key}: ${JSON.stringify(entry)}`).toBe("Healthy");
        }
        for (const item of derived.entities) {
          const key = entityKey(CONN, item.providerId);
          const entry = health.equipment.get(key);
          expect(entry?.state, `Switch_Equipment ${key}: ${JSON.stringify(entry)}`).toBe("Healthy");
        }

        if (derived.links.some((item) => item.kind === NETWORK_KINDS.networkCable)) {
          seen.uplinks += 1;
        }
        const accessFor = new Set(
          derived.links
            .filter((item) => item.kind === NETWORK_KINDS.virtualLink)
            .map((item) => item.endpoints[0]),
        );
        if (
          raw.components.some(
            (item) =>
              accessFor.has(item.providerId) &&
              item.healthSignals.some(
                (signal) =>
                  signal.value === FAULT.fault ||
                  signal.value === CONNECTION.unknown ||
                  signal.value === CONNECTION.disconnected,
              ),
          )
        ) {
          seen.troubledAccess += 1;
        }
      }),
      { numRuns: NUM_RUNS },
    );
    // Not vacuous: many cases hold uplinks and access ports of faulted or Unknown interfaces.
    expect(seen.uplinks).toBeGreaterThan(NUM_RUNS / 10);
    expect(seen.troubledAccess).toBeGreaterThan(NUM_RUNS / 10);
  });
});
