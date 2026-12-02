// Unit tests of the Network_Extension's Health_Rule conditions (network-topology Req 6.2 to 6.16
// and 7.2 to 7.15; design.md, "The Health_Rule conditions"; design choices 4 and 5).
//
// Each case gives one item's own signals, related signals, and settings, and names the one default
// rule of the item's kind whose condition matches, or none where the item is left to the no-data
// path. The test runs every condition of the kind, so it also checks that no other rule matches.
import type { FieldValue, HealthConditionInput, ItemKey, KindName } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { NETWORK_DECLARATION, NETWORK_KINDS, PORT_ERROR_THRESHOLD } from "./declaration.js";
import { NETWORK_CONDITIONS, type NetworkConditionName } from "./health.js";

type Signals = Record<string, FieldValue>;

interface Case {
  readonly name: string;
  readonly own?: Signals;
  readonly related?: readonly [KindName, Signals][];
  readonly settings?: Record<string, number>;
  /** The one matching condition, or `undefined` for none. */
  readonly expected: NetworkConditionName | undefined;
}

const PORT = NETWORK_KINDS.networkPort;
const VIF = NETWORK_KINDS.virtualInterface;

/** Network_Port signals with the given Link_State and Administrative_State. */
function port(linkState: string | undefined, administrativeState: string, more: Signals = {}) {
  return {
    ...(linkState === undefined ? {} : { linkState }),
    administrativeState,
    ...more,
  };
}

const UP_UP = port("Up", "Up");
const DOWN_UP = port("Down", "Up");
const UNKNOWN_UP = port("Unknown", "Up");
const DOWN_DOWN = port("Down", "Down");

function input(c: Case): HealthConditionInput {
  return {
    own: c.own ?? {},
    fields: {},
    related: (c.related ?? []).map(([kind, signals], index) => ({
      key: `related-${index}` as ItemKey,
      kind,
      signals,
    })),
    settings: c.settings ?? {},
  };
}

/** The conditions that the declaration's default rules name for a kind, in declaration order. */
function conditionsOf(kind: string): NetworkConditionName[] {
  return NETWORK_DECLARATION.healthRules
    .filter((rule) => rule.kinds.includes(kind as KindName))
    .map((rule) => rule.condition as NetworkConditionName);
}

function check(kind: string, cases: readonly Case[]): void {
  const names = conditionsOf(kind);
  it.each(cases.map((c) => [c.name, c] as const))("%s", (_, c) => {
    const matched = names.filter((name) => NETWORK_CONDITIONS[name](input(c)));
    expect(matched).toEqual(c.expected === undefined ? [] : [c.expected]);
  });
}

describe("NETWORK_CONDITIONS", () => {
  it("holds a condition for every default rule and no other", () => {
    const named = NETWORK_DECLARATION.healthRules.map((rule) => rule.condition);
    expect(Object.keys(NETWORK_CONDITIONS).sort()).toEqual([...named].sort());
  });

  describe("Virtual_Link (Req 6.18 to 6.21)", () => {
    check(NETWORK_KINDS.virtualLink, [
      {
        name: "a faulted interface makes the link Critical",
        related: [
          [VIF, { connectionState: "Connected", faultStatus: "fault" }],
          [PORT, UP_UP],
        ],
        expected: "virtualLinkCritical",
      },
      {
        name: "a port down while admin up makes the link Critical",
        related: [
          [VIF, { connectionState: "Connected" }],
          [PORT, DOWN_UP],
        ],
        expected: "virtualLinkCritical",
      },
      {
        name: "a connected interface without fault on an up port is Healthy",
        related: [
          [VIF, { connectionState: "Connected", faultStatus: "no-fault" }],
          [PORT, UP_UP],
        ],
        expected: "virtualLinkHealthy",
      },
      {
        name: "a disconnected interface without fault is Healthy",
        related: [
          [VIF, { connectionState: "Disconnected" }],
          [PORT, UP_UP],
        ],
        expected: "virtualLinkHealthy",
      },
      {
        name: "an admin-down port does not make the link Critical",
        related: [
          [VIF, { connectionState: "Pending", faultStatus: "no-fault" }],
          [PORT, DOWN_DOWN],
        ],
        expected: "virtualLinkHealthy",
      },
      {
        name: "an interface with Connection_State Unknown is Unknown",
        related: [
          [VIF, { connectionState: "Unknown" }],
          [PORT, UP_UP],
        ],
        expected: "virtualLinkUnknown",
      },
      {
        name: "an interface that reports no Connection_State is Unknown",
        related: [[PORT, UP_UP]],
        expected: "virtualLinkUnknown",
      },
    ]);
  });

  describe("Network_Port (Req 6.2 to 6.7)", () => {
    check(PORT, [
      { name: "an admin-down port is Healthy", own: DOWN_DOWN, expected: "portAdminDown" },
      {
        name: "an admin-down port without a Link_State is Healthy whatever its cabled ports",
        own: { administrativeState: "Down" },
        related: [[PORT, DOWN_UP]],
        expected: "portAdminDown",
      },
      { name: "a port down while administratively up", own: DOWN_UP, expected: "portDown" },
      { name: "a port whose link is Unknown", own: UNKNOWN_UP, expected: "portLinkUnknown" },
      {
        name: "a port with errors at the default threshold",
        own: port("Up", "Up", { errorRate: PORT_ERROR_THRESHOLD.default }),
        expected: "portUp",
      },
      {
        name: "a port with errors above the default threshold",
        own: port("Up", "Up", { errorRate: 0.11 }),
        expected: "portErrors",
      },
      {
        name: "a port with errors at a configured threshold",
        own: port("Up", "Up", { errorRate: 5 }),
        settings: { portErrorThreshold: 5 },
        expected: "portUp",
      },
      {
        name: "a port with errors above a configured threshold",
        own: port("Up", "Up", { errorRate: 5.5 }),
        settings: { portErrorThreshold: 5 },
        expected: "portErrors",
      },
      {
        name: "a port with errors and the threshold 0",
        own: port("Up", "Up", { errorRate: 0.001 }),
        settings: { portErrorThreshold: 0 },
        expected: "portErrors",
      },
      { name: "an up port without an error rate", own: UP_UP, expected: "portUp" },
      {
        name: "an up port with a non-numeric error rate",
        own: port("Up", "Up", { errorRate: "high" }),
        expected: "portUp",
      },
      {
        name: "a derived port from a Critical cabled port",
        related: [[PORT, DOWN_UP]],
        expected: "portDerivedCritical",
      },
      {
        name: "a derived port from Critical and Unknown cabled ports takes Critical",
        related: [
          [PORT, UNKNOWN_UP],
          [PORT, DOWN_UP],
          [PORT, UP_UP],
        ],
        expected: "portDerivedCritical",
      },
      {
        name: "a derived port from an Unknown cabled port",
        related: [
          [PORT, UNKNOWN_UP],
          [PORT, UP_UP],
        ],
        expected: "portDerivedUnknown",
      },
      {
        name: "a derived port from a Healthy cabled port",
        related: [[PORT, UP_UP]],
        expected: "portDerivedHealthy",
      },
      {
        name: "a derived port from an admin-down cabled port is Healthy",
        related: [[PORT, DOWN_DOWN]],
        expected: "portDerivedHealthy",
      },
      {
        name: "a port with no Link_State and no reporting cabled port has no matching rule",
        related: [[PORT, { administrativeState: "Up" }]],
        expected: undefined,
      },
      { name: "a port with no signals and no cabled port", expected: undefined },
    ]);
  });

  describe("Virtual_Interface (Req 6.9 to 6.11)", () => {
    check(VIF, [
      {
        name: "an interface with a fault",
        own: { connectionState: "Connected", faultStatus: "fault" },
        expected: "interfaceFault",
      },
      {
        name: "a connected interface",
        own: { connectionState: "Connected", faultStatus: "no-fault" },
        expected: "interfaceHealthy",
      },
      {
        name: "a disconnected interface",
        own: { connectionState: "Disconnected" },
        expected: "interfaceHealthy",
      },
      {
        name: "a pending interface",
        own: { connectionState: "Pending" },
        expected: "interfaceHealthy",
      },
      {
        name: "an interface whose connection is Unknown",
        own: { connectionState: "Unknown", faultStatus: "no-fault" },
        expected: "interfaceUnknown",
      },
      { name: "an interface with no signals", expected: undefined },
    ]);
  });

  describe("Network_Cable (Req 6.13 to 6.16)", () => {
    check(NETWORK_KINDS.networkCable, [
      {
        name: "a cable with one down port",
        related: [
          [PORT, port("Down", "Up", { speed: 10_000 })],
          [PORT, port("Up", "Up", { speed: 10_000 })],
        ],
        expected: "cablePortDown",
      },
      {
        name: "a cable with one down port and a speed mismatch is Critical",
        related: [
          [PORT, port("Down", "Up", { speed: 100 })],
          [PORT, port("Up", "Up", { speed: 10_000 })],
        ],
        expected: "cablePortDown",
      },
      {
        name: "a cable with a speed mismatch",
        related: [
          [PORT, port("Up", "Up", { speed: 100 })],
          [PORT, port("Up", "Up", { speed: 10_000 })],
        ],
        expected: "cableSpeedMismatch",
      },
      {
        name: "a cable with both ports up at one speed",
        related: [
          [PORT, port("Up", "Up", { speed: 25_000 })],
          [PORT, port("Up", "Up", { speed: 25_000 })],
        ],
        expected: "cableHealthy",
      },
      {
        name: "a cable with one speed not reported",
        related: [
          [PORT, port("Up", "Up", { speed: 25_000 })],
          [PORT, UP_UP],
        ],
        expected: "cableHealthy",
      },
      {
        name: "a cable with an admin-down port",
        related: [
          [PORT, DOWN_DOWN],
          [PORT, UNKNOWN_UP],
        ],
        expected: "cableHealthy",
      },
      {
        name: "a cable with an Unknown port",
        related: [
          [PORT, UNKNOWN_UP],
          [PORT, UP_UP],
        ],
        expected: "cableUnknown",
      },
      {
        name: "a cable whose ports report nothing",
        related: [
          [PORT, {}],
          [PORT, {}],
        ],
        expected: "cableUnknown",
      },
    ]);
  });

  describe("Switch (Req 7.2 to 7.7)", () => {
    check(NETWORK_KINDS.switch, [
      {
        name: "a Switch with the fault status fault",
        own: { faultStatus: "fault" },
        related: [[PORT, UP_UP]],
        expected: "switchFault",
      },
      {
        name: "a Switch with the fault status warning",
        own: { faultStatus: "warning" },
        expected: "switchWarning",
      },
      {
        name: "a Switch with the fault status no-fault",
        own: { faultStatus: "no-fault" },
        related: [[PORT, DOWN_UP]],
        expected: "switchNoFault",
      },
      {
        name: "a Switch without a fault status and an up port",
        related: [
          [PORT, DOWN_UP],
          [PORT, UP_UP],
        ],
        expected: "switchUp",
      },
      {
        name: "a Switch without a fault status and only down ports",
        related: [
          [PORT, DOWN_UP],
          [PORT, UNKNOWN_UP],
        ],
        expected: "switchDown",
      },
      {
        name: "a Switch without a fault status and only Unknown ports",
        related: [[PORT, UNKNOWN_UP]],
        expected: "switchUnknown",
      },
      { name: "a Switch without a fault status or ports", expected: "switchUnknown" },
    ]);
  });

  describe("Network (Req 7.9 to 7.15)", () => {
    check(NETWORK_KINDS.network, [
      {
        name: "a Network with the fault status fault",
        own: { faultStatus: "fault" },
        related: [[VIF, { connectionState: "Connected" }]],
        expected: "networkFault",
      },
      {
        name: "a Network with the fault status warning",
        own: { faultStatus: "warning" },
        expected: "networkWarning",
      },
      {
        name: "a Network with the fault status no-fault",
        own: { faultStatus: "no-fault" },
        related: [[PORT, DOWN_UP]],
        expected: "networkNoFault",
      },
      {
        name: "a Network without a fault status whose only member port is down",
        related: [
          [PORT, DOWN_UP],
          [VIF, { connectionState: "Disconnected" }],
        ],
        expected: "networkCritical",
      },
      {
        name: "a Network without a fault status with a down port and a connected interface",
        related: [
          [PORT, DOWN_UP],
          [VIF, { connectionState: "Connected" }],
        ],
        expected: "networkDegraded",
      },
      {
        name: "a Network without a fault status with an Unknown interface",
        related: [[VIF, { connectionState: "Unknown" }]],
        expected: "networkUnknown",
      },
      {
        name: "a Network without a fault status with an Unknown port",
        related: [[PORT, UNKNOWN_UP]],
        expected: "networkUnknown",
      },
      {
        name: "a Network without a fault status with an up port",
        related: [
          [PORT, UP_UP],
          [VIF, { connectionState: "Unknown" }],
        ],
        expected: "networkHealthy",
      },
      {
        name: "a Network without a fault status with an admin-down port",
        related: [[PORT, DOWN_DOWN]],
        expected: "networkHealthy",
      },
      { name: "a Network without a fault status or members", expected: "networkHealthy" },
    ]);
  });
});
