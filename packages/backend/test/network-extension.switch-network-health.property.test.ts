// Feature: network-topology, Property 2: Switch and Network health is total and single-ruled.
// For all Switches and Networks, and all values of their input Health_Signals in which each
// Network_Port reports both `linkState` and `administrativeState` or no Health_Signal, each
// Virtual_Interface reports a `connectionState` or no Health_Signal, and each Network has at most
// one Switch_Equipment item that belongs to it through Network_Representation, with no configured
// Health_Rule for the Network_Extension's kinds, the Health_Aggregator assigns the Health_State of
// exactly one of the Network_Extension's default rules for the item's kind, or Unknown where no
// input Health_Signal arrived, and records no input Health_Signal value as unmatched.
//
// The test generates Switches and Networks with any own fault status (or none), Switch ports and
// Host ports cabled to each other at random, VM interfaces, memberships of ports and interfaces in
// the Networks, and for each Network at most one Switch whose Switch_Equipment belongs to it
// through Network_Representation, with some Health_Signals older than the Staleness_Threshold. A model
// written from Requirement 7 names the one default rule that applies to each Switch and Network;
// the test checks that exactly that default rule matches the inputs that the Health_Aggregator
// assembles, that the Health_Aggregator assigns its result (or Unknown where no input
// Health_Signal is recent), and that no Switch or Network is recorded as unmatched.
//
// **Validates: Requirements 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.9, 7.10, 7.11, 7.12, 7.13, 7.14, 7.15, 7.16**
import {
  COMPUTE_KINDS,
  type Component,
  type ComponentKey,
  type ConnectionId,
  type Entity,
  type EntityKey,
  type HealthSignal,
  type HealthState,
  type Inventory,
  type ItemKey,
  type KindName,
  type Link,
  NETWORK_STATE,
  type ProviderId,
} from "@rackwalk/contract";
import { NETWORK_KINDS, NETWORK_SIGNALS, networkExtension } from "@rackwalk/extension-network";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { componentKey, entityKey, linkKey } from "../src/core/keys.js";
import { computeExtension } from "../src/extensions/compute.js";
import { buildExtensionRegistry } from "../src/extensions/registry.js";
import { computeHealth } from "../src/health/compute-health.js";
import { buildHealthInputIndex, ruleItemInput } from "../src/health/inputs.js";
import { stalenessThreshold } from "../src/health/rules.js";

const conn = "conn-network-health" as ConnectionId;
const REGION = "region-1";
const ZONE = "az-1";
const NOW = 1_800_000_000_000;
const REFRESH_MS = 30_000;
/** A receipt time older than the Staleness_Threshold. */
const STALE = NOW - stalenessThreshold(REFRESH_MS) - 1;

const LINK = NETWORK_STATE.linkState;
const ADMIN = NETWORK_STATE.administrativeState;
const CONNECTION = NETWORK_STATE.connectionState;
const FAULT = NETWORK_STATE.faultStatus;

const registry = buildExtensionRegistry({}, [computeExtension, networkExtension]);
if (!registry.ok) {
  throw new Error(registry.faults.map((fault) => fault.message).join("\n"));
}
const declarations = registry.registry.declarations;
const defaultRules = declarations.flatMap((declaration) => declaration.healthRules);

/** The default rules of a kind in registry order. */
function rulesOf(kind: KindName) {
  return defaultRules.filter((rule) => rule.kinds.includes(kind));
}

/** The default Health_Rules of Switches (Req 7.2 to 7.7) and Networks (Req 7.9 to 7.15). */
const RULE_RESULTS = {
  "switch-fault": "Critical",
  "switch-warning": "Degraded",
  "switch-no-fault": "Healthy",
  "switch-up": "Healthy",
  "switch-down": "Critical",
  "switch-unknown": "Unknown",
  "network-fault": "Critical",
  "network-warning": "Degraded",
  "network-no-fault": "Healthy",
  "network-critical": "Critical",
  "network-degraded": "Degraded",
  "network-unknown": "Unknown",
  "network-healthy": "Healthy",
} as const satisfies Record<string, HealthState>;

type RuleId = keyof typeof RULE_RESULTS;

// ---------------------------------------------------------------------------------------------
// Generated cases
// ---------------------------------------------------------------------------------------------

type FaultStatus = (typeof FAULT)[keyof typeof FAULT];

interface PortReport {
  readonly linkState: string;
  readonly administrativeState: string;
  readonly speed?: number;
  readonly errorRate?: number;
}

interface InterfaceReport {
  readonly connectionState: string;
  readonly faultStatus?: string;
}

interface PortCase {
  /** Both `linkState` and `administrativeState`, or no Health_Signal at all. */
  readonly report: PortReport | undefined;
  readonly fresh: boolean;
  /** The indexes of the Networks of which the port is a member. */
  readonly networks: readonly number[];
}

interface InterfaceCase {
  /** A `connectionState`, or no Health_Signal at all. */
  readonly report: InterfaceReport | undefined;
  readonly fresh: boolean;
  readonly networks: readonly number[];
}

interface OwnFaultCase {
  readonly faultStatus: FaultStatus | undefined;
  readonly fresh: boolean;
}

interface SwitchCase extends OwnFaultCase {
  readonly ports: readonly PortCase[];
  /**
   * The index of the Network that the Switch stands for, whose member its Switch_Equipment is
   * through Network_Representation; each Network has at most one such Switch.
   */
  readonly represents: number | undefined;
}

interface Scenario {
  readonly networks: readonly OwnFaultCase[];
  readonly switches: readonly SwitchCase[];
  readonly hosts: readonly (readonly PortCase[])[];
  readonly vms: readonly (readonly InterfaceCase[])[];
  /** Pairs of indexes into the ports of all Switches, then all Hosts; each port on one cable at most. */
  readonly cables: readonly (readonly [number, number])[];
}

/** Mostly recent, sometimes older than the Staleness_Threshold. */
const freshArb = fc.oneof(
  { weight: 4, arbitrary: fc.constant(true) },
  { weight: 1, arbitrary: fc.constant(false) },
);

/** Any fault status, or none in about half of the cases so the port and member rules apply. */
const faultStatusArb: fc.Arbitrary<FaultStatus | undefined> = fc.oneof(
  fc.constant(undefined),
  fc.constantFrom(FAULT.fault, FAULT.warning, FAULT.noFault),
);

const portReportArb: fc.Arbitrary<PortReport | undefined> = fc.option(
  fc.record(
    {
      linkState: fc.constantFrom(LINK.up, LINK.down, LINK.unknown),
      administrativeState: fc.constantFrom(ADMIN.up, ADMIN.down),
      speed: fc.constantFrom(100, 1_000, 10_000),
      errorRate: fc.double({ min: 0, max: 100, noNaN: true }),
    },
    { requiredKeys: ["linkState", "administrativeState"] },
  ),
  { nil: undefined, freq: 4 },
);

const interfaceReportArb: fc.Arbitrary<InterfaceReport | undefined> = fc.option(
  fc.record(
    {
      connectionState: fc.constantFrom(
        CONNECTION.connected,
        CONNECTION.disconnected,
        CONNECTION.pending,
        CONNECTION.unknown,
      ),
      faultStatus: fc.constantFrom(FAULT.noFault, FAULT.fault),
    },
    { requiredKeys: ["connectionState"] },
  ),
  { nil: undefined, freq: 4 },
);

function range(count: number): number[] {
  return Array.from({ length: count }, (_, index) => index);
}

/** Consecutive pairs of a shuffled list: a random matching of the ports to cables. */
function pairsOf(indexes: readonly number[]): (readonly [number, number])[] {
  const pairs: (readonly [number, number])[] = [];
  for (let index = 0; index + 1 < indexes.length; index += 2) {
    pairs.push([indexes[index] as number, indexes[index + 1] as number]);
  }
  return pairs;
}

const scenarioArb: fc.Arbitrary<Scenario> = fc
  .integer({ min: 1, max: 3 })
  .chain((networkCount) => {
    const memberOf = fc.subarray(range(networkCount));
    const portArb = fc.record({ report: portReportArb, fresh: freshArb, networks: memberOf });
    const interfaceArb = fc.record({
      report: interfaceReportArb,
      fresh: freshArb,
      networks: memberOf,
    });
    const ownFaultArb = fc.record({ faultStatus: faultStatusArb, fresh: freshArb });
    return fc.record({
      networks: fc.array(ownFaultArb, { minLength: networkCount, maxLength: networkCount }),
      switches: fc.array(
        fc.record({
          faultStatus: faultStatusArb,
          fresh: freshArb,
          ports: fc.array(portArb, { maxLength: 4 }),
          represents: fc.option(fc.nat({ max: networkCount - 1 }), { nil: undefined }),
        }),
        { minLength: 1, maxLength: 4 },
      ),
      hosts: fc.array(fc.array(portArb, { maxLength: 3 }), { maxLength: 2 }),
      vms: fc.array(fc.array(interfaceArb, { maxLength: 3 }), { maxLength: 2 }),
    });
  })
  .map((base) => {
    // Keep at most one representing Switch per Network: the first that claims it.
    const claimed = new Set<number>();
    const switches = base.switches.map((item): SwitchCase => {
      if (item.represents === undefined || claimed.has(item.represents)) {
        return { ...item, represents: undefined };
      }
      claimed.add(item.represents);
      return item;
    });
    return { ...base, switches };
  })
  .chain((base) => {
    const portCount =
      base.switches.reduce((sum, item) => sum + item.ports.length, 0) +
      base.hosts.reduce((sum, ports) => sum + ports.length, 0);
    return fc
      .shuffledSubarray(range(portCount))
      .map((cabled): Scenario => ({ ...base, cables: pairsOf(cabled) }));
  });

// ---------------------------------------------------------------------------------------------
// The Inventory of a scenario
// ---------------------------------------------------------------------------------------------

interface BuiltPort {
  readonly key: ComponentKey;
  readonly case: PortCase;
}

interface BuiltInterface {
  readonly key: ComponentKey;
  readonly case: InterfaceCase;
}

interface BuiltOwner extends OwnFaultCase {
  readonly key: EntityKey;
}

interface BuiltSwitch extends BuiltOwner {
  readonly portKeys: readonly ComponentKey[];
  readonly represents: number | undefined;
}

interface Built {
  readonly inventory: Inventory;
  readonly switches: readonly BuiltSwitch[];
  readonly networks: readonly BuiltOwner[];
  readonly ports: readonly BuiltPort[];
  readonly interfaces: readonly BuiltInterface[];
  /** The ports at the other ends of each port's cables. */
  readonly peers: ReadonlyMap<ComponentKey, readonly ComponentKey[]>;
}

function stamp(fresh: boolean): number {
  return fresh ? NOW : STALE;
}

function signal(name: string, value: string | number, fresh: boolean): HealthSignal {
  return { name, value, reportedAt: stamp(fresh) };
}

function faultSignals(item: OwnFaultCase): HealthSignal[] {
  return item.faultStatus === undefined
    ? []
    : [signal(NETWORK_SIGNALS.faultStatus, item.faultStatus, item.fresh)];
}

function portSignals({ report, fresh }: PortCase): HealthSignal[] {
  if (report === undefined) {
    return [];
  }
  const signals = [
    signal(NETWORK_SIGNALS.linkState, report.linkState, fresh),
    signal(NETWORK_SIGNALS.administrativeState, report.administrativeState, fresh),
  ];
  if (report.speed !== undefined) {
    signals.push(signal(NETWORK_SIGNALS.speed, report.speed, fresh));
  }
  if (report.errorRate !== undefined) {
    signals.push(signal(NETWORK_SIGNALS.errorRate, report.errorRate, fresh));
  }
  return signals;
}

function interfaceSignals({ report, fresh }: InterfaceCase): HealthSignal[] {
  if (report === undefined) {
    return [];
  }
  const signals = [signal(NETWORK_SIGNALS.connectionState, report.connectionState, fresh)];
  if (report.faultStatus !== undefined) {
    signals.push(signal(NETWORK_SIGNALS.faultStatus, report.faultStatus, fresh));
  }
  return signals;
}

function entityOf(
  id: string,
  kind: KindName,
  healthSignals: HealthSignal[],
  zone: string | undefined,
): Entity {
  return {
    key: entityKey(conn, id as ProviderId),
    providerId: id as ProviderId,
    kind,
    name: id,
    region: REGION,
    ...(zone === undefined ? {} : { availabilityZone: zone }),
    healthSignals,
    fields: {},
  };
}

function buildScenario(scenario: Scenario): Built {
  const entities: Entity[] = [];
  const components: Component[] = [];
  const links: Link[] = [];
  const ports: BuiltPort[] = [];
  const interfaces: BuiltInterface[] = [];

  const networks: BuiltOwner[] = scenario.networks.map((item, index) => {
    const entity = entityOf(
      `network-${index}`,
      NETWORK_KINDS.network,
      faultSignals(item),
      undefined,
    );
    entities.push(entity);
    return { ...item, key: entity.key };
  });
  const groupsOf = (indexes: readonly number[]): EntityKey[] =>
    indexes.map((index) => (networks[index] as BuiltOwner).key);

  const addPort = (owner: Entity, index: number, item: PortCase): ComponentKey => {
    const id = `${owner.providerId}-port-${index}`;
    const key = componentKey(conn, id as ProviderId);
    components.push({
      key,
      providerId: id as ProviderId,
      kind: NETWORK_KINDS.networkPort,
      name: id,
      entityKey: owner.key,
      panelFace: "rear",
      healthSignals: portSignals(item),
      fields: {},
      groupEntities: groupsOf(item.networks),
    });
    ports.push({ key, case: item });
    return key;
  };

  const switches: BuiltSwitch[] = scenario.switches.map((item, index) => {
    const switchEntity = entityOf(
      `switch-${index}`,
      NETWORK_KINDS.switch,
      faultSignals(item),
      ZONE,
    );
    // Network_Representation: the Switch_Equipment is a member of the Network it stands for. Its
    // own fault status is an input of the Network (hall-model Req 4.20, Req 11.23), so it counts
    // toward staleness, while the Network's rules (Req 7.12 to 7.14) read only ports and interfaces.
    const entity: Entity =
      item.represents === undefined
        ? switchEntity
        : { ...switchEntity, groupEntities: groupsOf([item.represents]) };
    entities.push(entity);
    const portKeys = item.ports.map((port, portIndex) => addPort(entity, portIndex, port));
    return {
      faultStatus: item.faultStatus,
      fresh: item.fresh,
      key: entity.key,
      portKeys,
      represents: item.represents,
    };
  });
  scenario.hosts.forEach((hostPorts, index) => {
    const host = entityOf(`host-${index}`, COMPUTE_KINDS.host, [], ZONE);
    entities.push(host);
    hostPorts.forEach((port, portIndex) => {
      addPort(host, portIndex, port);
    });
  });
  scenario.vms.forEach((vmInterfaces, index) => {
    const vm = entityOf(`vm-${index}`, COMPUTE_KINDS.vm, [], ZONE);
    entities.push(vm);
    vmInterfaces.forEach((item, interfaceIndex) => {
      const id = `${vm.providerId}-vif-${interfaceIndex}`;
      const key = componentKey(conn, id as ProviderId);
      components.push({
        key,
        providerId: id as ProviderId,
        kind: NETWORK_KINDS.virtualInterface,
        name: id,
        entityKey: vm.key,
        panelFace: "rear",
        healthSignals: interfaceSignals(item),
        fields: {},
        groupEntities: groupsOf(item.networks),
      });
      interfaces.push({ key, case: item });
    });
  });

  const peers = new Map<ComponentKey, ComponentKey[]>();
  const addPeer = (from: ComponentKey, to: ComponentKey): void => {
    peers.set(from, [...(peers.get(from) ?? []), to]);
  };
  scenario.cables.forEach(([a, b], index) => {
    const first = (ports[a] as BuiltPort).key;
    const second = (ports[b] as BuiltPort).key;
    const id = `cable-${index}`;
    links.push({
      key: linkKey(conn, id as ProviderId),
      providerId: id as ProviderId,
      kind: NETWORK_KINDS.networkCable,
      endpoints: [first, second],
      healthSignals: [],
      fields: {},
    });
    addPeer(first, second);
    addPeer(second, first);
  });

  return {
    inventory: {
      connectionId: conn,
      regions: [{ name: REGION }],
      availabilityZones: [{ name: ZONE, region: REGION }],
      entities,
      components,
      links,
    },
    switches,
    networks,
    ports,
    interfaces,
    peers,
  };
}

// ---------------------------------------------------------------------------------------------
// The model of Requirement 7
// ---------------------------------------------------------------------------------------------

/** The expected default rule of an item and whether any of its input Health_Signals is recent. */
interface Expected {
  readonly rule: RuleId;
  readonly anyRecent: boolean;
}

function ownFaultRule(
  faultStatus: FaultStatus | undefined,
  prefix: "switch" | "network",
): RuleId | undefined {
  switch (faultStatus) {
    case FAULT.fault:
      return `${prefix}-fault`;
    case FAULT.warning:
      return `${prefix}-warning`;
    case FAULT.noFault:
      return `${prefix}-no-fault`;
    default:
      return undefined;
  }
}

const downWhileAdminUp = (report: PortReport): boolean =>
  report.linkState === LINK.down && report.administrativeState === ADMIN.up;

/**
 * Req 7.2 to 7.7. The reporting ports are those of the Switch's ports and of their cabled ports
 * that report a Link_State.
 */
function expectedSwitch(item: BuiltSwitch, built: Built): Expected {
  const caseOf = new Map(built.ports.map((port) => [port.key, port.case]));
  const relatedKeys = new Set([
    ...item.portKeys,
    ...item.portKeys.flatMap((key) => built.peers.get(key) ?? []),
  ]);
  const related = [...relatedKeys].map((key) => caseOf.get(key) as PortCase);
  const anyRecent =
    (item.faultStatus !== undefined && item.fresh) ||
    related.some((port) => port.report !== undefined && port.fresh);
  const own = ownFaultRule(item.faultStatus, "switch");
  if (own !== undefined) {
    return { rule: own, anyRecent };
  }
  const reporting = related.flatMap((port) => (port.report === undefined ? [] : [port.report]));
  const rule: RuleId = reporting.some((report) => report.linkState === LINK.up)
    ? "switch-up"
    : reporting.some(downWhileAdminUp)
      ? "switch-down"
      : "switch-unknown";
  return { rule, anyRecent };
}

/**
 * Req 7.9 to 7.15. The members are the ports and interfaces that list the Network. The Switch that
 * represents the Network is an input too (hall-model Req 4.20), so its recent fault status keeps
 * the Network from Unknown, but no rule of criteria 12 to 14 reads it.
 */
function expectedNetwork(item: BuiltOwner, index: number, built: Built): Expected {
  const memberPorts = built.ports.filter((port) => port.case.networks.includes(index));
  const memberInterfaces = built.interfaces.filter((vif) => vif.case.networks.includes(index));
  const representing = built.switches.filter((sw) => sw.represents === index);
  const anyRecent =
    (item.faultStatus !== undefined && item.fresh) ||
    representing.some((sw) => sw.faultStatus !== undefined && sw.fresh) ||
    [...memberPorts, ...memberInterfaces].some(
      (member) => member.case.report !== undefined && member.case.fresh,
    );
  const own = ownFaultRule(item.faultStatus, "network");
  if (own !== undefined) {
    return { rule: own, anyRecent };
  }
  const portReports = memberPorts.flatMap((port) =>
    port.case.report === undefined ? [] : [port.case.report],
  );
  const interfaceReports = memberInterfaces.flatMap((vif) =>
    vif.case.report === undefined ? [] : [vif.case.report],
  );
  const upOrConnected =
    portReports.some((report) => report.linkState === LINK.up) ||
    interfaceReports.some((report) => report.connectionState === CONNECTION.connected);
  const downPort = portReports.some(downWhileAdminUp);
  const unknownMember =
    portReports.some((report) => report.linkState === LINK.unknown) ||
    interfaceReports.some((report) => report.connectionState === CONNECTION.unknown);
  const rule: RuleId =
    !upOrConnected && downPort
      ? "network-critical"
      : upOrConnected && downPort
        ? "network-degraded"
        : !upOrConnected && !downPort && unknownMember
          ? "network-unknown"
          : "network-healthy";
  return { rule, anyRecent };
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

describe("Property 2: Switch and Network health is total and single-ruled", () => {
  it("assigns the result of exactly one default rule, or Unknown without recent signals", () => {
    const rulesHit = new Set<RuleId>();

    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const built = buildScenario(scenario);
        const { inventory } = built;
        const result = computeHealth({
          inventory,
          layout: { dataHalls: [] },
          configuredRules: [],
          declarations,
          now: NOW,
          refreshIntervalMs: REFRESH_MS,
        });
        const inputIndex = buildHealthInputIndex(inventory, declarations);
        const entityOfKey = new Map(inventory.entities.map((entity) => [entity.key, entity]));

        const checked: { key: EntityKey; kind: KindName; expected: Expected }[] = [
          ...built.switches.map((item) => ({
            key: item.key,
            kind: NETWORK_KINDS.switch as KindName,
            expected: expectedSwitch(item, built),
          })),
          ...built.networks.map((item, index) => ({
            key: item.key,
            kind: NETWORK_KINDS.network as KindName,
            expected: expectedNetwork(item, index, built),
          })),
        ];

        for (const { key, kind, expected } of checked) {
          // Exactly one default rule of the kind matches the assembled inputs: the model's.
          const inputs = inputIndex.inputsOf(key);
          expect(inputs).toBeDefined();
          if (inputs === undefined) {
            continue;
          }
          const entity = entityOfKey.get(key) as Entity;
          const ruleInput = ruleItemInput(inputs, entity.fields);
          const matching = rulesOf(kind)
            .filter((rule) => rule.matches(ruleInput))
            .map((rule) => rule.id as string);
          expect(matching).toEqual([expected.rule]);

          // The Health_Aggregator assigns that rule's result, or Unknown without recent signals.
          const entry = result.items.get(key);
          const state: HealthState = expected.anyRecent ? RULE_RESULTS[expected.rule] : "Unknown";
          expect(entry?.state, key).toBe(state);
          expect(entry?.reason?.rule).toBe(
            expected.anyRecent && state !== "Healthy" ? expected.rule : undefined,
          );
          if (expected.anyRecent) {
            rulesHit.add(expected.rule);
          }
        }

        // No Switch or Network has its input Health_Signals recorded as unmatched.
        const checkedKeys = new Set<ItemKey>(checked.map(({ key }) => key));
        expect(result.unmatched.filter(({ itemKey }) => checkedKeys.has(itemKey))).toEqual([]);
      }),
    );

    // The generated cases reach every default rule of both kinds.
    expect([...rulesHit].sort()).toEqual(Object.keys(RULE_RESULTS).sort());
  });
});
