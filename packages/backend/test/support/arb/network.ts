// Arbitraries and builders of Network_Extension items for the network-topology property tests:
// the Health_Signals of Network_Ports and Virtual_Interfaces in the shapes that the health
// properties allow (design.md, Properties 1 to 3), and the normalized Component and Link records
// of Network_Ports, Virtual_Interfaces, and Network_Cables.
//
// A Network_Port reports either both `linkState` and `administrativeState`, with an optional
// `speed` and an optional `errorRate`, or no Health_Signal. A Virtual_Interface reports either a
// `connectionState`, with an optional `faultStatus`, or no Health_Signal. The state values are the
// shared values of `NETWORK_STATE` (design choice 3).
import {
  type Component,
  type ComponentKey,
  type ConnectionId,
  type EntityKey,
  type FieldValue,
  type HealthSignal,
  type Link,
  NETWORK_STATE,
  type ProviderId,
} from "@rackwalk/contract";
import { NETWORK_KINDS, NETWORK_SIGNALS } from "@rackwalk/extension-network";
import fc from "fast-check";
import { componentKey, linkKey } from "../../../src/core/keys.js";

// ---------------------------------------------------------------------------------------------
// State values
// ---------------------------------------------------------------------------------------------

export const LINK_STATES = Object.values(NETWORK_STATE.linkState);
export const ADMINISTRATIVE_STATES = Object.values(NETWORK_STATE.administrativeState);
export const CONNECTION_STATES = Object.values(NETWORK_STATE.connectionState);
/** The fault status values of a Virtual_Interface: `no-fault` and `fault` (design choice 3). */
export const INTERFACE_FAULT_STATUSES = [
  NETWORK_STATE.faultStatus.noFault,
  NETWORK_STATE.faultStatus.fault,
] as const;

export type LinkStateValue = (typeof LINK_STATES)[number];
export type AdministrativeStateValue = (typeof ADMINISTRATIVE_STATES)[number];
export type ConnectionStateValue = (typeof CONNECTION_STATES)[number];
export type InterfaceFaultStatus = (typeof INTERFACE_FAULT_STATUSES)[number];

// ---------------------------------------------------------------------------------------------
// Network_Port Health_Signals
// ---------------------------------------------------------------------------------------------

/** The Health_Signals that one Network_Port reports. */
export type PortSignalCase =
  | { readonly reports: false }
  | {
      readonly reports: true;
      readonly linkState: LinkStateValue;
      readonly administrativeState: AdministrativeStateValue;
      /** Absent where the port reports no `speed`; a string is a non-numeric report. */
      readonly speed?: number | string;
      /** Absent where the port reports no `errorRate`; a string is a non-numeric report. */
      readonly errorRate?: number | string;
    };

/** A speed in megabits per second, from a small set so that equal speeds are common. */
export const portSpeedArb: fc.Arbitrary<number> = fc.constantFrom(100, 1_000, 10_000, 25_000);

/**
 * An error rate in percent, weighted towards the default Port_Error_Threshold 0.1 so that values
 * at, just below, and just above it are common.
 */
export const errorRateArb: fc.Arbitrary<number> = fc.oneof(
  fc.constantFrom(0, 0.1, 0.099_999, 0.100_001, 100),
  fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }),
  fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
);

/** A value that is no number, reported where a number is declared. */
const nonNumericArb: fc.Arbitrary<string> = fc.constantFrom("", "n/a", "0.5", "high");

/** The Health_Signals of one Network_Port: both states with optional speed and error rate, or none. */
export const portSignalCaseArb: fc.Arbitrary<PortSignalCase> = fc.oneof(
  { weight: 1, arbitrary: fc.constant({ reports: false as const }) },
  {
    weight: 4,
    arbitrary: fc
      .record(
        {
          linkState: fc.constantFrom(...LINK_STATES),
          administrativeState: fc.constantFrom(...ADMINISTRATIVE_STATES),
          speed: fc.oneof(
            { weight: 4, arbitrary: portSpeedArb },
            { weight: 1, arbitrary: nonNumericArb },
          ),
          errorRate: fc.oneof(
            { weight: 4, arbitrary: errorRateArb },
            { weight: 1, arbitrary: nonNumericArb },
          ),
        },
        { requiredKeys: ["linkState", "administrativeState"] },
      )
      .map((signals) => ({ reports: true as const, ...signals })),
  },
);

/** The Health_Signal records of a Network_Port, each received at `reportedAt`. */
export function portHealthSignals(signals: PortSignalCase, reportedAt: number): HealthSignal[] {
  if (!signals.reports) {
    return [];
  }
  const values: [string, FieldValue | undefined][] = [
    [NETWORK_SIGNALS.linkState, signals.linkState],
    [NETWORK_SIGNALS.administrativeState, signals.administrativeState],
    [NETWORK_SIGNALS.speed, signals.speed],
    [NETWORK_SIGNALS.errorRate, signals.errorRate],
  ];
  return values.flatMap(([name, value]) =>
    value === undefined ? [] : [{ name, value, reportedAt }],
  );
}

// ---------------------------------------------------------------------------------------------
// Virtual_Interface Health_Signals
// ---------------------------------------------------------------------------------------------

/** The Health_Signals that one Virtual_Interface reports. */
export type InterfaceSignalCase =
  | { readonly reports: false }
  | {
      readonly reports: true;
      readonly connectionState: ConnectionStateValue;
      /** Absent where the interface reports no fault status. */
      readonly faultStatus?: InterfaceFaultStatus;
    };

/** The Health_Signals of one Virtual_Interface: a Connection_State with an optional fault status, or none. */
export const interfaceSignalCaseArb: fc.Arbitrary<InterfaceSignalCase> = fc.oneof(
  { weight: 1, arbitrary: fc.constant({ reports: false as const }) },
  {
    weight: 4,
    arbitrary: fc
      .record(
        {
          connectionState: fc.constantFrom(...CONNECTION_STATES),
          faultStatus: fc.constantFrom(...INTERFACE_FAULT_STATUSES),
        },
        { requiredKeys: ["connectionState"] },
      )
      .map((signals) => ({ reports: true as const, ...signals })),
  },
);

/** The Health_Signal records of a Virtual_Interface, each received at `reportedAt`. */
export function interfaceHealthSignals(
  signals: InterfaceSignalCase,
  reportedAt: number,
): HealthSignal[] {
  if (!signals.reports) {
    return [];
  }
  const values: [string, FieldValue | undefined][] = [
    [NETWORK_SIGNALS.connectionState, signals.connectionState],
    [NETWORK_SIGNALS.faultStatus, signals.faultStatus],
  ];
  return values.flatMap(([name, value]) =>
    value === undefined ? [] : [{ name, value, reportedAt }],
  );
}

// ---------------------------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------------------------

/** A Network_Port Component of the entity, with the given Health_Signals. */
export function networkPortOf(
  connectionId: ConnectionId,
  id: string,
  entityKey: EntityKey,
  healthSignals: HealthSignal[],
  groupEntities: EntityKey[] = [],
): Component {
  return {
    key: componentKey(connectionId, id as ProviderId),
    providerId: id as ProviderId,
    kind: NETWORK_KINDS.networkPort,
    name: id,
    entityKey,
    panelFace: "rear",
    healthSignals,
    fields: {},
    groupEntities,
  };
}

/** A Virtual_Interface Component of the VM, with the given Health_Signals. */
export function virtualInterfaceOf(
  connectionId: ConnectionId,
  id: string,
  vmKey: EntityKey,
  healthSignals: HealthSignal[],
  groupEntities: EntityKey[] = [],
): Component {
  return {
    key: componentKey(connectionId, id as ProviderId),
    providerId: id as ProviderId,
    kind: NETWORK_KINDS.virtualInterface,
    name: id,
    entityKey: vmKey,
    panelFace: "rear",
    healthSignals,
    fields: {},
    groupEntities,
  };
}

/** A Network_Cable between two Network_Ports, with no own Health_Signals (Req 6.12). */
export function networkCableOf(
  connectionId: ConnectionId,
  id: string,
  endpoints: [ComponentKey, ComponentKey],
): Link {
  return {
    key: linkKey(connectionId, id as ProviderId),
    providerId: id as ProviderId,
    kind: NETWORK_KINDS.networkCable,
    endpoints,
    healthSignals: [],
    fields: {},
  };
}

/** A Virtual_Link between a Virtual_Interface and a Network_Port, with no own Health_Signals (Req 4.13). */
export function virtualLinkOf(
  connectionId: ConnectionId,
  id: string,
  endpoints: [ComponentKey, ComponentKey],
): Link {
  return {
    key: linkKey(connectionId, id as ProviderId),
    providerId: id as ProviderId,
    kind: NETWORK_KINDS.virtualLink,
    endpoints,
    healthSignals: [],
    fields: {},
  };
}

/**
 * The cables among `portCount` ports, as pairs of distinct port indices, each unordered pair at
 * most once, so a port may have no cable, one, or several.
 */
export function cablePairsArb(
  portCount: number,
  maxLength: number,
): fc.Arbitrary<[number, number][]> {
  if (portCount < 2) {
    return fc.constant([]);
  }
  return fc.uniqueArray(
    fc
      .tuple(fc.nat({ max: portCount - 1 }), fc.nat({ max: portCount - 1 }))
      .filter(([a, b]) => a !== b),
    { maxLength, selector: ([a, b]) => (a < b ? `${a}-${b}` : `${b}-${a}`) },
  );
}
