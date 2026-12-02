// The conditions of the Network_Extension's default Health_Rules (design.md, "The Health_Rule
// conditions"; design choices 4 and 5).
//
// Each condition is a pure `HealthCondition` over the item's own Health_Signals (`own`), the
// Port_Error_Threshold (`settings`), and the own Health_Signals of the related Hall_Items that the
// kind's `healthInputs` name (`related`): the cabled ports of a Network_Port, the two ports of a
// Network_Cable, the ports of a Switch and their cabled ports, and the members of a Network. The
// conditions of each kind exclude one another, so the declaration order does not change which
// rule matches. An item that matches none, such as a Network_Port with no `linkState` and no
// cabled port that reports one, is Unknown by the no-data path of the Health_Aggregator.
import { type FieldValue, type HealthCondition, NETWORK_STATE } from "@rackwalk/contract";
import {
  NETWORK_KINDS,
  NETWORK_SETTINGS,
  NETWORK_SIGNALS,
  PORT_ERROR_THRESHOLD,
} from "./declaration.js";

type Signals = Readonly<Record<string, FieldValue>>;

type Related = Parameters<HealthCondition>[0]["related"];

const LINK = NETWORK_STATE.linkState;
const ADMIN = NETWORK_STATE.administrativeState;
const CONNECTION = NETWORK_STATE.connectionState;
const FAULT = NETWORK_STATE.faultStatus;

// ---------------------------------------------------------------------------------------------
// Shared helper predicates
// ---------------------------------------------------------------------------------------------

/** Whether the signals hold a value for the named Health_Signal. */
function reports(signals: Signals, name: string): boolean {
  return signals[name] !== undefined;
}

/** A Network_Port is down while administratively up: Link_State Down, Administrative_State Up. */
function downWhileAdminUp(signals: Signals): boolean {
  return (
    signals[NETWORK_SIGNALS.linkState] === LINK.down &&
    signals[NETWORK_SIGNALS.administrativeState] === ADMIN.up
  );
}

/** A Network_Port with Link_State Unknown and Administrative_State Up (Req 6.4). */
function unknownWhileAdminUp(signals: Signals): boolean {
  return (
    signals[NETWORK_SIGNALS.linkState] === LINK.unknown &&
    signals[NETWORK_SIGNALS.administrativeState] === ADMIN.up
  );
}

/** A Network_Port with Link_State Up and Administrative_State Up (Req 6.5, 6.6). */
function upWhileAdminUp(signals: Signals): boolean {
  return (
    signals[NETWORK_SIGNALS.linkState] === LINK.up &&
    signals[NETWORK_SIGNALS.administrativeState] === ADMIN.up
  );
}

/** A Network_Port that reports the Administrative_State Down (Req 6.2). */
function adminDown(signals: Signals): boolean {
  return signals[NETWORK_SIGNALS.administrativeState] === ADMIN.down;
}

/** The Health_Signals of the related Hall_Items that are Network_Ports. */
function portSignals(related: Related): Signals[] {
  return related
    .filter(({ kind }) => kind === NETWORK_KINDS.networkPort)
    .map(({ signals }) => signals);
}

/** The related Network_Ports that report a Link_State: the reporting ports (Req 6.7, 7.1). */
function reportingPorts(related: Related): Signals[] {
  return portSignals(related).filter((signals) => reports(signals, NETWORK_SIGNALS.linkState));
}

/**
 * A member that is up or connected: a Network_Port with Link_State Up or a Virtual_Interface with
 * Connection_State Connected (Req 7.12 to 7.14).
 */
function upOrConnected({ kind, signals }: Related[number]): boolean {
  return (
    (kind === NETWORK_KINDS.networkPort && signals[NETWORK_SIGNALS.linkState] === LINK.up) ||
    (kind === NETWORK_KINDS.virtualInterface &&
      signals[NETWORK_SIGNALS.connectionState] === CONNECTION.connected)
  );
}

/** A member Network_Port that is down while administratively up (Req 7.12, 7.13). */
function downMemberPort({ kind, signals }: Related[number]): boolean {
  return kind === NETWORK_KINDS.networkPort && downWhileAdminUp(signals);
}

/** A member that reports the Link_State Unknown or the Connection_State Unknown (Req 7.14). */
function unknownMember({ kind, signals }: Related[number]): boolean {
  return (
    (kind === NETWORK_KINDS.networkPort && signals[NETWORK_SIGNALS.linkState] === LINK.unknown) ||
    (kind === NETWORK_KINDS.virtualInterface &&
      signals[NETWORK_SIGNALS.connectionState] === CONNECTION.unknown)
  );
}

/** The Port_Error_Threshold in effect, else the declared default (Req 6.8). */
function threshold(settings: Readonly<Record<string, number>>): number {
  return settings[NETWORK_SETTINGS.portErrorThreshold] ?? PORT_ERROR_THRESHOLD.default;
}

/** The error rate of a Network_Port, where it reports one as a number. */
function errorRate(signals: Signals): number | undefined {
  const rate = signals[NETWORK_SIGNALS.errorRate];
  return typeof rate === "number" ? rate : undefined;
}

/** The item reports a fault status. */
function hasFaultStatus(own: Signals): boolean {
  return reports(own, NETWORK_SIGNALS.faultStatus);
}

/** A condition that holds when the item's own fault status has the given value. */
function faultStatusIs(value: string): HealthCondition {
  return ({ own }) => own[NETWORK_SIGNALS.faultStatus] === value;
}

// ---------------------------------------------------------------------------------------------
// Network_Port (Req 6.2 to 6.7)
// ---------------------------------------------------------------------------------------------

/**
 * The derived rules apply to a port that reports no Link_State and is not administratively down,
 * so they exclude rules 1 to 5. They take the most severe of the states that the port rules give
 * each cabled port's Link_State and Administrative_State: Critical, then Unknown, then Healthy.
 */
function derivesFromCabledPorts(own: Signals): boolean {
  return !reports(own, NETWORK_SIGNALS.linkState) && !adminDown(own);
}

const portDerivedCritical: HealthCondition = ({ own, related }) =>
  derivesFromCabledPorts(own) && reportingPorts(related).some(downWhileAdminUp);

const portDerivedUnknown: HealthCondition = ({ own, related }) => {
  const cabled = reportingPorts(related);
  return (
    derivesFromCabledPorts(own) &&
    !cabled.some(downWhileAdminUp) &&
    cabled.some(unknownWhileAdminUp)
  );
};

const portDerivedHealthy: HealthCondition = ({ own, related }) => {
  const cabled = reportingPorts(related);
  return (
    derivesFromCabledPorts(own) &&
    cabled.length > 0 &&
    !cabled.some(downWhileAdminUp) &&
    !cabled.some(unknownWhileAdminUp)
  );
};

// ---------------------------------------------------------------------------------------------
// Network_Cable (Req 6.13 to 6.16)
// ---------------------------------------------------------------------------------------------

/** The two connected ports report different speeds (Req 6.14). */
function speedsDiffer(ports: readonly Signals[]): boolean {
  const [first, second] = ports;
  if (first === undefined || second === undefined) {
    return false;
  }
  const a = first[NETWORK_SIGNALS.speed];
  const b = second[NETWORK_SIGNALS.speed];
  return typeof a === "number" && typeof b === "number" && a !== b;
}

const cablePortDown: HealthCondition = ({ related }) => portSignals(related).some(downWhileAdminUp);

const cableSpeedMismatch: HealthCondition = ({ related }) => {
  const ports = portSignals(related);
  return !ports.some(downWhileAdminUp) && speedsDiffer(ports);
};

const cableHealthy: HealthCondition = ({ related }) => {
  const ports = portSignals(related);
  const reported = ports.filter((signals) => reports(signals, NETWORK_SIGNALS.linkState));
  return (
    !ports.some(downWhileAdminUp) &&
    !speedsDiffer(ports) &&
    (ports.some(adminDown) ||
      (reported.length > 0 &&
        reported.every((signals) => signals[NETWORK_SIGNALS.linkState] === LINK.up)))
  );
};

/** The catch-all, so that every Network_Cable matches one rule (Req 6.16). */
const cableUnknown: HealthCondition = (input) =>
  !cablePortDown(input) && !cableSpeedMismatch(input) && !cableHealthy(input);

// ---------------------------------------------------------------------------------------------
// Switch (Req 7.2 to 7.7)
// ---------------------------------------------------------------------------------------------

const switchUp: HealthCondition = ({ own, related }) =>
  !hasFaultStatus(own) &&
  reportingPorts(related).some((signals) => signals[NETWORK_SIGNALS.linkState] === LINK.up);

const switchDown: HealthCondition = ({ own, related }) => {
  const ports = reportingPorts(related);
  return (
    !hasFaultStatus(own) &&
    !ports.some((signals) => signals[NETWORK_SIGNALS.linkState] === LINK.up) &&
    ports.some(downWhileAdminUp)
  );
};

const switchUnknown: HealthCondition = (input) =>
  !hasFaultStatus(input.own) && !switchUp(input) && !switchDown(input);

// ---------------------------------------------------------------------------------------------
// Network (Req 7.9 to 7.15)
// ---------------------------------------------------------------------------------------------

const networkCritical: HealthCondition = ({ own, related }) =>
  !hasFaultStatus(own) && !related.some(upOrConnected) && related.some(downMemberPort);

const networkDegraded: HealthCondition = ({ own, related }) =>
  !hasFaultStatus(own) && related.some(upOrConnected) && related.some(downMemberPort);

const networkUnknown: HealthCondition = ({ own, related }) =>
  !hasFaultStatus(own) &&
  !related.some(upOrConnected) &&
  !related.some(downMemberPort) &&
  related.some(unknownMember);

const networkHealthy: HealthCondition = (input) =>
  !hasFaultStatus(input.own) &&
  !networkCritical(input) &&
  !networkDegraded(input) &&
  !networkUnknown(input);

// ---------------------------------------------------------------------------------------------
// Virtual_Link (Req 6.18 to 6.21; added 2026-12-02)
// ---------------------------------------------------------------------------------------------

/** The Health_Signals of the related Hall_Items that are Virtual_Interfaces. */
function interfaceSignals(related: Related): Signals[] {
  return related
    .filter(({ kind }) => kind === NETWORK_KINDS.virtualInterface)
    .map(({ signals }) => signals);
}

/** A Virtual_Interface that reports no fault and a known Connection_State (Req 6.10, 6.20). */
function interfaceReportsState(signals: Signals): boolean {
  const state = signals[NETWORK_SIGNALS.connectionState];
  return (
    signals[NETWORK_SIGNALS.faultStatus] !== FAULT.fault &&
    (state === CONNECTION.connected ||
      state === CONNECTION.disconnected ||
      state === CONNECTION.pending)
  );
}

const virtualLinkCritical: HealthCondition = ({ related }) =>
  interfaceSignals(related).some(
    (signals) => signals[NETWORK_SIGNALS.faultStatus] === FAULT.fault,
  ) || portSignals(related).some(downWhileAdminUp);

const virtualLinkHealthy: HealthCondition = ({ related }) =>
  interfaceSignals(related).some(interfaceReportsState) &&
  !portSignals(related).some(downWhileAdminUp);

/** The catch-all, so that every Virtual_Link matches one rule (Req 6.21). */
const virtualLinkUnknown: HealthCondition = (input) =>
  !virtualLinkCritical(input) && !virtualLinkHealthy(input);

// ---------------------------------------------------------------------------------------------
// The conditions by name
// ---------------------------------------------------------------------------------------------

/** The condition functions that the declaration's `healthRules` name, in declaration order. */
export const NETWORK_CONDITIONS = {
  // Network_Port.
  portAdminDown: ({ own }) => adminDown(own),
  portDown: ({ own }) => downWhileAdminUp(own),
  portLinkUnknown: ({ own }) => unknownWhileAdminUp(own),
  portErrors: ({ own, settings }) => {
    const rate = errorRate(own);
    return upWhileAdminUp(own) && rate !== undefined && rate > threshold(settings);
  },
  portUp: ({ own, settings }) => {
    const rate = errorRate(own);
    return upWhileAdminUp(own) && (rate === undefined || rate <= threshold(settings));
  },
  portDerivedCritical,
  portDerivedUnknown,
  portDerivedHealthy,
  // Virtual_Interface.
  interfaceFault: faultStatusIs(FAULT.fault),
  interfaceHealthy: ({ own }) => {
    const state = own[NETWORK_SIGNALS.connectionState];
    return (
      own[NETWORK_SIGNALS.faultStatus] !== FAULT.fault &&
      (state === CONNECTION.connected ||
        state === CONNECTION.disconnected ||
        state === CONNECTION.pending)
    );
  },
  interfaceUnknown: ({ own }) =>
    own[NETWORK_SIGNALS.faultStatus] !== FAULT.fault &&
    own[NETWORK_SIGNALS.connectionState] === CONNECTION.unknown,
  // Network_Cable.
  cablePortDown,
  cableSpeedMismatch,
  cableHealthy,
  cableUnknown,
  // Virtual_Link.
  virtualLinkCritical,
  virtualLinkHealthy,
  virtualLinkUnknown,
  // Switch.
  switchFault: faultStatusIs(FAULT.fault),
  switchWarning: faultStatusIs(FAULT.warning),
  switchNoFault: faultStatusIs(FAULT.noFault),
  switchUp,
  switchDown,
  switchUnknown,
  // Network.
  networkFault: faultStatusIs(FAULT.fault),
  networkWarning: faultStatusIs(FAULT.warning),
  networkNoFault: faultStatusIs(FAULT.noFault),
  networkCritical,
  networkDegraded,
  networkUnknown,
  networkHealthy,
} satisfies Record<string, HealthCondition>;

/** The name of a condition that a default Health_Rule of the Network_Extension names. */
export type NetworkConditionName = keyof typeof NETWORK_CONDITIONS;
