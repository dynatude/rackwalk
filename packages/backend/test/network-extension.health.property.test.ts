// Feature: network-topology, Property 1: Network_Port, Virtual_Interface, Network_Cable, and Virtual_Link health is total and single-ruled.
// For all Network_Ports, Virtual_Interfaces, Network_Cables, and Virtual_Links, and all values of
// their input Health_Signals in which each Network_Port reports both `linkState` and
// `administrativeState` or no Health_Signal and each Virtual_Interface reports a `connectionState`
// or no Health_Signal, with no configured Health_Rule for the Network_Extension's kinds, the
// Health_Aggregator assigns the Health_State of exactly one of the Network_Extension's default
// rules for the item's kind, which is the state that a direct model of Requirement 6 gives, or
// Unknown where no input Health_Signal arrived, and records no input Health_Signal value as
// unmatched.
//
// The expected state and rule of each item come from a model of Requirement 6 written here, apart
// from the conditions in `health.ts`: criteria 2 to 7 for a Network_Port, 9 to 11 for a
// Virtual_Interface, 13 to 16 for a Network_Cable, and 19 to 21 for a Virtual_Link, whose
// Virtual_Interface and Network_Port are generated with it. A port with no Health_Signal takes its
// state from its cabled ports (criterion 7), and every item whose input Health_Signals are all
// older than the Staleness_Threshold, or that has none, is Unknown (hall-model Requirement 4,
// criterion 9).
//
// **Validates: Requirements 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.9, 6.10, 6.11, 6.13, 6.14, 6.15, 6.16, 6.17, 6.19, 6.20, 6.21**
import {
  COMPUTE_KINDS,
  type Component,
  type ConnectionId,
  type Entity,
  type HealthRuleId,
  type HealthState,
  type Inventory,
  type ItemKey,
  type Link,
  NETWORK_STATE,
  type ProviderId,
  SEVERITY_ORDER,
} from "@rackwalk/contract";
import { NETWORK_KINDS, networkExtension, PORT_ERROR_THRESHOLD } from "@rackwalk/extension-network";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { entityKey } from "../src/core/keys.js";
import { computeExtension } from "../src/extensions/compute.js";
import { buildExtensionRegistry } from "../src/extensions/registry.js";
import { computeHealth } from "../src/health/compute-health.js";
import { buildHealthInputIndex, ruleItemInput } from "../src/health/inputs.js";
import { stalenessThreshold } from "../src/health/rules.js";
import {
  cablePairsArb,
  type InterfaceSignalCase,
  interfaceHealthSignals,
  interfaceSignalCaseArb,
  networkCableOf,
  networkPortOf,
  type PortSignalCase,
  portHealthSignals,
  portSignalCaseArb,
  virtualInterfaceOf,
  virtualLinkOf,
} from "./support/arb/network.js";

const conn = "conn-network-health" as ConnectionId;
const REGION = "region-1";
const ZONE = "az-1";
const NOW = 1_800_000_000_000;
const REFRESH_MS = 30_000;
/** A receipt time within the Staleness_Threshold, and one just older than it. */
const RECENT_AT = NOW;
const STALE_AT = NOW - stalenessThreshold(REFRESH_MS) - 1;

const LINK = NETWORK_STATE.linkState;
const ADMIN = NETWORK_STATE.administrativeState;
const CONNECTION = NETWORK_STATE.connectionState;
const FAULT = NETWORK_STATE.faultStatus;

// No Backend_Configuration setting, so the Port_Error_Threshold in effect is the default 0.1.
const built = buildExtensionRegistry({}, [computeExtension, networkExtension]);
if (!built.ok) {
  throw new Error(built.faults.map((fault) => fault.message).join("\n"));
}
const registry = built.registry;
const declarations = registry.declarations;
const THRESHOLD = PORT_ERROR_THRESHOLD.default;

// ---------------------------------------------------------------------------------------------
// The owners of the Components
// ---------------------------------------------------------------------------------------------

function entityOf(id: string, kind: string, fields: Entity["fields"]): Entity {
  return {
    key: entityKey(conn, id as ProviderId),
    providerId: id as ProviderId,
    kind: kind as Entity["kind"],
    name: id,
    region: REGION,
    availabilityZone: ZONE,
    healthSignals: [],
    fields,
  };
}

const HOST = entityOf("host-1", COMPUTE_KINDS.host, {});
const SWITCH = entityOf("switch-1", NETWORK_KINDS.switch, {});
const VM = entityOf("vm-1", COMPUTE_KINDS.vm, { powerState: "Running" });

// ---------------------------------------------------------------------------------------------
// Generated cases
// ---------------------------------------------------------------------------------------------

/** Whether an item's Health_Signals were received within the Staleness_Threshold; mostly so. */
const recentArb = fc.oneof(
  { weight: 5, arbitrary: fc.constant(true) },
  { weight: 1, arbitrary: fc.constant(false) },
);

interface PortCase {
  readonly signals: PortSignalCase;
  readonly recent: boolean;
  readonly onSwitch: boolean;
}

interface InterfaceCase {
  readonly signals: InterfaceSignalCase;
  readonly recent: boolean;
}

interface Scenario {
  readonly ports: readonly PortCase[];
  readonly interfaces: readonly InterfaceCase[];
  /** The Network_Cables as pairs of indices into `ports`. */
  readonly cables: readonly [number, number][];
  /** The Virtual_Links, each with its own Virtual_Interface and access Network_Port of the Switch. */
  readonly virtualLinks: readonly VirtualLinkCase[];
}

interface VirtualLinkCase {
  readonly vif: InterfaceCase;
  readonly port: { readonly signals: PortSignalCase; readonly recent: boolean };
}

const interfaceCaseArb = fc.record({ signals: interfaceSignalCaseArb, recent: recentArb });

const scenarioArb: fc.Arbitrary<Scenario> = fc
  .record({
    ports: fc.array(
      fc.record({ signals: portSignalCaseArb, recent: recentArb, onSwitch: fc.boolean() }),
      { maxLength: 12 },
    ),
    interfaces: fc.array(interfaceCaseArb, { maxLength: 8 }),
    virtualLinks: fc.array(
      fc.record({
        vif: interfaceCaseArb,
        port: fc.record({ signals: portSignalCaseArb, recent: recentArb }),
      }),
      { maxLength: 6 },
    ),
  })
  .chain((partial) =>
    cablePairsArb(partial.ports.length, 16).map((cables) => ({ ...partial, cables })),
  );

// ---------------------------------------------------------------------------------------------
// The model of Requirement 6
// ---------------------------------------------------------------------------------------------

/** The expected Health_State, and the default rule that assigns it or none for the no-data path. */
interface Expected {
  readonly state: HealthState;
  readonly rule: HealthRuleId | undefined;
}

const NO_RECENT_SIGNALS: Expected = { state: "Unknown", rule: undefined };

function ruled(state: HealthState, rule: string): Expected {
  return { state, rule: rule as HealthRuleId };
}

function hasRecentSignal(cases: readonly { signals: { reports: boolean }; recent: boolean }[]) {
  return cases.some(({ signals, recent }) => signals.reports && recent);
}

type ReportingPort = Extract<PortSignalCase, { reports: true }>;

function isDownWhileAdminUp(port: PortSignalCase): boolean {
  return port.reports && port.linkState === LINK.down && port.administrativeState === ADMIN.up;
}

/**
 * The state that criteria 2, 3, 4, and 6 assign to a port with this Link_State and
 * Administrative_State (criterion 7 reads the cabled ports through it, without the error rate).
 */
function stateOfStates(port: ReportingPort): HealthState {
  if (port.administrativeState === ADMIN.down) {
    return "Healthy"; // criterion 2
  }
  if (port.linkState === LINK.down) {
    return "Critical"; // criterion 3
  }
  if (port.linkState === LINK.unknown) {
    return "Unknown"; // criterion 4
  }
  return "Healthy"; // criterion 6
}

function mostSevere(states: readonly HealthState[]): HealthState | undefined {
  return SEVERITY_ORDER.find((state) => states.includes(state));
}

/** Requirement 6, criteria 2 to 7. */
function expectedPort(port: PortCase, cabled: readonly PortCase[]): Expected {
  if (!hasRecentSignal([port, ...cabled])) {
    return NO_RECENT_SIGNALS;
  }
  const own = port.signals;
  if (own.reports) {
    if (own.administrativeState === ADMIN.down) {
      return ruled("Healthy", "port-admin-down"); // criterion 2
    }
    if (own.linkState === LINK.down) {
      return ruled("Critical", "port-down"); // criterion 3
    }
    if (own.linkState === LINK.unknown) {
      return ruled("Unknown", "port-link-unknown"); // criterion 4
    }
    // A non-numeric error rate is no error rate.
    const rate = typeof own.errorRate === "number" ? own.errorRate : undefined;
    return rate !== undefined && rate > THRESHOLD
      ? ruled("Degraded", "port-errors") // criterion 5
      : ruled("Healthy", "port-up"); // criterion 6
  }
  // Criterion 7: the most severe of the states of the cabled ports that report a Link_State.
  const states = cabled.flatMap(({ signals }) => (signals.reports ? [stateOfStates(signals)] : []));
  const derived = mostSevere(states);
  switch (derived) {
    case "Critical":
      return ruled("Critical", "port-derived-critical");
    case "Unknown":
      return ruled("Unknown", "port-derived-unknown");
    case "Healthy":
      return ruled("Healthy", "port-derived-healthy");
    default:
      // A port with no Health_Signal whose cabled ports report none has no input Health_Signal at
      // all, so the no-data path above applies.
      throw new Error("A port with a recent input Health_Signal has no Link_State to rate");
  }
}

/** Requirement 6, criteria 9 to 11. */
function expectedInterface(item: InterfaceCase): Expected {
  if (!hasRecentSignal([item])) {
    return NO_RECENT_SIGNALS;
  }
  const own = item.signals;
  if (!own.reports) {
    throw new Error("unreachable: a reporting interface was expected");
  }
  if (own.faultStatus === FAULT.fault) {
    return ruled("Critical", "interface-fault"); // criterion 9
  }
  return own.connectionState === CONNECTION.unknown
    ? ruled("Unknown", "interface-unknown") // criterion 11
    : ruled("Healthy", "interface-healthy"); // criterion 10
}

/** Requirement 6, criteria 13 to 16, for a cable between the ports `a` and `b`. */
function expectedCable(a: PortCase, b: PortCase): Expected {
  if (!hasRecentSignal([a, b])) {
    return NO_RECENT_SIGNALS;
  }
  const ports = [a.signals, b.signals];
  if (ports.some(isDownWhileAdminUp)) {
    return ruled("Critical", "cable-port-down"); // criterion 13
  }
  const [speedA, speedB] = ports.map((port) => (port.reports ? port.speed : undefined));
  if (typeof speedA === "number" && typeof speedB === "number" && speedA !== speedB) {
    return ruled("Degraded", "cable-speed-mismatch"); // criterion 14
  }
  const reporting = ports.filter((port): port is ReportingPort => port.reports);
  const anyAdminDown = reporting.some((port) => port.administrativeState === ADMIN.down);
  const allReportedUp =
    reporting.length > 0 && reporting.every((port) => port.linkState === LINK.up);
  return anyAdminDown || allReportedUp
    ? ruled("Healthy", "cable-healthy") // criterion 15
    : ruled("Unknown", "cable-unknown"); // criterion 16
}

/** Requirement 6, criteria 19 to 21, for a Virtual_Link between `vif` and `port`. */
function expectedVirtualLink({ vif, port }: VirtualLinkCase): Expected {
  if (!hasRecentSignal([vif, port])) {
    return NO_RECENT_SIGNALS;
  }
  const own = vif.signals;
  const portDown = isDownWhileAdminUp(port.signals);
  if ((own.reports && own.faultStatus === FAULT.fault) || portDown) {
    return ruled("Critical", "vlink-critical"); // criterion 19
  }
  const known = [CONNECTION.connected, CONNECTION.disconnected, CONNECTION.pending] as const;
  return own.reports && (known as readonly string[]).includes(own.connectionState)
    ? ruled("Healthy", "vlink-healthy") // criterion 20
    : ruled("Unknown", "vlink-unknown"); // criterion 21
}

// ---------------------------------------------------------------------------------------------
// The Inventory of a scenario
// ---------------------------------------------------------------------------------------------

interface Built {
  readonly inventory: Inventory;
  /** Each Network_Port, Virtual_Interface, and Network_Cable with its expected state and rule. */
  readonly expectations: readonly {
    readonly item: Component | Link;
    readonly expected: Expected;
  }[];
}

function receivedAt(recent: boolean): number {
  return recent ? RECENT_AT : STALE_AT;
}

function inventoryOf(scenario: Scenario): Built {
  const ports = scenario.ports.map((port, index) =>
    networkPortOf(
      conn,
      `port-${index}`,
      port.onSwitch ? SWITCH.key : HOST.key,
      portHealthSignals(port.signals, receivedAt(port.recent)),
    ),
  );
  const interfaces = scenario.interfaces.map((item, index) =>
    virtualInterfaceOf(
      conn,
      `vif-${index}`,
      VM.key,
      interfaceHealthSignals(item.signals, receivedAt(item.recent)),
    ),
  );
  const cables = scenario.cables.map(([a, b], index) => {
    const from = ports[a] as Component;
    const to = ports[b] as Component;
    return networkCableOf(conn, `cable-${index}`, [from.key, to.key]);
  });

  /** The indices of the ports that a Network_Cable connects to the port with this index. */
  const cabledTo = (index: number): number[] =>
    scenario.cables.flatMap(([a, b]) => (a === index ? [b] : b === index ? [a] : []));
  const portCase = (index: number): PortCase => scenario.ports[index] as PortCase;

  const expectations = [
    ...ports.map((item, index) => ({
      item,
      expected: expectedPort(portCase(index), cabledTo(index).map(portCase)),
    })),
    ...interfaces.map((item, index) => ({
      item,
      expected: expectedInterface(scenario.interfaces[index] as InterfaceCase),
    })),
    ...cables.map((item, index) => {
      const [a, b] = scenario.cables[index] as [number, number];
      return { item, expected: expectedCable(portCase(a), portCase(b)) };
    }),
  ];

  // Each Virtual_Link connects a Virtual_Interface and an access port of its own, so the model of
  // the link reads exactly the two generated endpoints.
  const linkEnds = scenario.virtualLinks.map((link, index) => ({
    vif: virtualInterfaceOf(
      conn,
      `vlink-vif-${index}`,
      VM.key,
      interfaceHealthSignals(link.vif.signals, receivedAt(link.vif.recent)),
    ),
    port: networkPortOf(
      conn,
      `vlink-port-${index}`,
      SWITCH.key,
      portHealthSignals(link.port.signals, receivedAt(link.port.recent)),
    ),
  }));
  const virtualLinks = linkEnds.map(({ vif, port }, index) =>
    virtualLinkOf(conn, `vlink-${index}`, [vif.key, port.key]),
  );
  expectations.push(
    ...virtualLinks.map((item, index) => ({
      item,
      expected: expectedVirtualLink(scenario.virtualLinks[index] as VirtualLinkCase),
    })),
  );

  return {
    inventory: {
      connectionId: conn,
      regions: [{ name: REGION }],
      availabilityZones: [{ name: ZONE, region: REGION }],
      entities: [HOST, SWITCH, VM],
      components: [...ports, ...interfaces, ...linkEnds.flatMap(({ vif, port }) => [vif, port])],
      links: [...cables, ...virtualLinks],
    },
    expectations,
  };
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

describe("Property 1: Network_Port, Virtual_Interface, Network_Cable, and Virtual_Link health is total and single-ruled", () => {
  it("assigns the state of exactly one default rule, or Unknown without recent signals, and records nothing as unmatched", () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const { inventory, expectations } = inventoryOf(scenario);
        const result = computeHealth({
          inventory,
          layout: { dataHalls: [] },
          configuredRules: [],
          declarations,
          now: NOW,
          refreshIntervalMs: REFRESH_MS,
        });
        const inputIndex = buildHealthInputIndex(inventory, declarations);
        const unmatchedKeys = new Set<ItemKey>(result.unmatched.map(({ itemKey }) => itemKey));

        for (const { item, expected } of expectations) {
          const entry = result.items.get(item.key);
          expect(entry, item.key).toBeDefined();
          expect(entry?.state, item.key).toBe(expected.state);
          // No input Health_Signal value is recorded as unmatched.
          expect(unmatchedKeys.has(item.key), item.key).toBe(false);

          if (expected.rule === undefined) {
            // The no-data path: Unknown without a rule.
            expect(entry?.reason?.rule, item.key).toBeUndefined();
            continue;
          }
          // Exactly one default rule of the kind matches the item's inputs, and it is the rule of
          // the criterion that the model names.
          const inputs = inputIndex.inputsOf(item.key);
          expect(inputs, item.key).toBeDefined();
          if (inputs === undefined) {
            continue;
          }
          const input = ruleItemInput(inputs, item.fields);
          const matching = registry
            .healthRulesFor(item.kind)
            .filter((rule) => rule.matches(input))
            .map((rule) => rule.id);
          expect(matching, item.key).toEqual([expected.rule]);
          // A Degraded, Critical, or Unknown state records the rule that assigned it.
          if (expected.state !== "Healthy") {
            expect(entry?.reason?.rule, item.key).toBe(expected.rule);
          }
        }
      }),
      { numRuns: 200 },
    );
  });
});
