// Unit tests of Health_Rule evaluation (tasks.md, task 7.1): the Staleness_Threshold (Req 4.9),
// first match among the configured and then the default Health_Rules of a kind (Req 4.12, 4.13,
// 4.23; design choice 9), the Stopped-VM rule that reads `fields` (Req 4.3; design choice 14), bound
// settings and related signals (Req 9.27, 4.17), and Unknown with the unmatched values (Req 4.10,
// 4.11).
import {
  COMPUTE_KINDS,
  type ConfiguredHealthCondition,
  type ConfiguredHealthRule,
  type ConnectionId,
  configuredHealthRuleSchema,
  type FieldValue,
  type HealthRuleId,
  type HealthSignal,
  type ItemKey,
  type KindName,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_HEALTH_RULES,
  FIXTURE_KINDS,
  FIXTURE_SETTINGS,
  FIXTURE_SIGNALS,
  fixtureExtension,
} from "../../test/support/fixture-extension.js";
import { computeExtension } from "../extensions/compute.js";
import { buildExtensionRegistry, type ExtensionRegistry } from "../extensions/registry.js";
import {
  buildHealthRuleIndex,
  configuredConditionHolds,
  evaluateHealthRules,
  type HealthRuleClock,
  type HealthRuleItem,
  stalenessThreshold,
  unmatchedHealthSignalsProblem,
} from "./rules.js";

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const REFRESH_MS = 30_000;
const NOW = 1_800_000_000_000;
const CLOCK: HealthRuleClock = { now: NOW, refreshIntervalMs: REFRESH_MS };
const THRESHOLD = stalenessThreshold(REFRESH_MS);

const key = (value: string) => value as ItemKey;
const id = (value: string) => value as HealthRuleId;

function registry(errorThresholdPercent = 2): ExtensionRegistry {
  const result = buildExtensionRegistry(
    {
      extensions: {
        [FIXTURE_EXTENSION_NAME]: {
          enabled: true,
          settings: { [FIXTURE_SETTINGS.errorThresholdPercent]: errorThresholdPercent },
        },
      },
    },
    [computeExtension, fixtureExtension],
  );
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  }
  return result.registry;
}

function signals(values: Record<string, FieldValue>, reportedAt = NOW): HealthSignal[] {
  return Object.entries(values).map(([name, value]) => ({ name, value, reportedAt }));
}

function vm(
  status: FieldValue | undefined,
  powerState = "Running",
  reportedAt = NOW,
): HealthRuleItem {
  return {
    key: key("conn:vm-1"),
    kind: COMPUTE_KINDS.vm,
    healthSignals: status === undefined ? [] : signals({ [STATUS_SIGNAL]: status }, reportedAt),
    fields: { powerState },
  };
}

function rule(
  ruleId: string,
  kinds: readonly KindName[],
  conditions: readonly ConfiguredHealthCondition[],
  result: ConfiguredHealthRule["result"],
): ConfiguredHealthRule {
  return configuredHealthRuleSchema.parse({ id: ruleId, kinds, conditions, result });
}

const computeOnly = buildHealthRuleIndex([], registry());

// ---------------------------------------------------------------------------------------------
// Default Health_Rules of Hosts and VMs
// ---------------------------------------------------------------------------------------------

describe("the default Health_Rules of the Compute_Extension", () => {
  it.each([
    ["fault", "Critical", "compute-status-fault"],
    ["warning", "Degraded", "compute-status-warning"],
    ["ok", "Healthy", "compute-status-ok"],
  ] as const)("rates the status %s %s (Req 4.23)", (status, state, ruleId) => {
    const evaluation = evaluateHealthRules(vm(status), computeOnly, CLOCK);
    expect(evaluation).toMatchObject({ cause: "rule", state, rule: id(ruleId) });
    expect(evaluation.reason).toEqual({
      rule: id(ruleId),
      inputs: [{ itemKey: key("conn:vm-1"), signal: STATUS_SIGNAL, value: status }],
    });
  });

  it("applies the status rules to Hosts", () => {
    const host: HealthRuleItem = {
      key: key("conn:host-1"),
      kind: COMPUTE_KINDS.host,
      healthSignals: signals({ [STATUS_SIGNAL]: "warning" }),
      fields: {},
    };
    expect(evaluateHealthRules(host, computeOnly, CLOCK).state).toBe("Degraded");
  });

  it("rates a Stopped VM without a fault Healthy from its fields (Req 4.3)", () => {
    const evaluation = evaluateHealthRules(vm("not-reported", "Stopped"), computeOnly, CLOCK);
    expect(evaluation).toMatchObject({
      cause: "rule",
      state: "Healthy",
      rule: id("compute-stopped-vm"),
    });
  });

  it("evaluates the fault rule before the Stopped-VM rule (Req 4.23)", () => {
    const evaluation = evaluateHealthRules(vm("fault", "Stopped"), computeOnly, CLOCK);
    expect(evaluation).toMatchObject({ state: "Critical", rule: id("compute-status-fault") });
  });
});

// ---------------------------------------------------------------------------------------------
// The Staleness_Threshold (Req 4.9)
// ---------------------------------------------------------------------------------------------

describe("the Staleness_Threshold", () => {
  it("is three times the Refresh_Interval", () => {
    expect(stalenessThreshold(REFRESH_MS)).toBe(90_000);
  });

  it("counts a Health_Signal received exactly at the threshold as recent", () => {
    const evaluation = evaluateHealthRules(
      vm("fault", "Running", NOW - THRESHOLD),
      computeOnly,
      CLOCK,
    );
    expect(evaluation.state).toBe("Critical");
  });

  it("rates an item Unknown when every input Health_Signal is older, whatever its value", () => {
    const evaluation = evaluateHealthRules(
      vm("fault", "Running", NOW - THRESHOLD - 1),
      computeOnly,
      CLOCK,
    );
    expect(evaluation).toEqual({
      cause: "no-recent-signals",
      state: "Unknown",
      reason: { inputs: [{ itemKey: key("conn:vm-1"), signal: STATUS_SIGNAL, value: "fault" }] },
    });
  });

  it("rates an item without any input Health_Signal Unknown", () => {
    const evaluation = evaluateHealthRules(vm(undefined, "Stopped"), computeOnly, CLOCK);
    expect(evaluation).toMatchObject({ cause: "no-recent-signals", state: "Unknown" });
  });

  it("evaluates every input Health_Signal once one of them is recent", () => {
    const item: HealthRuleItem = {
      ...vm(undefined),
      healthSignals: [
        { name: STATUS_SIGNAL, value: "fault", reportedAt: NOW - THRESHOLD - 1 },
        { name: "other", value: 1, reportedAt: NOW },
      ],
    };
    expect(evaluateHealthRules(item, computeOnly, CLOCK).state).toBe("Critical");
  });
});

// ---------------------------------------------------------------------------------------------
// Configured Health_Rules (Req 4.12; design choice 9)
// ---------------------------------------------------------------------------------------------

describe("configured Health_Rules", () => {
  const vmKind = [COMPUTE_KINDS.vm];
  const okIsDegraded = rule(
    "ok-is-degraded",
    vmKind,
    [{ signal: STATUS_SIGNAL, op: "equals", value: "ok" }],
    "Degraded",
  );
  const okIsCritical = rule(
    "ok-is-critical",
    vmKind,
    [{ signal: STATUS_SIGNAL, op: "equals", value: "ok" }],
    "Critical",
  );

  it("go before the default Health_Rules", () => {
    const index = buildHealthRuleIndex([okIsDegraded], registry());
    expect(evaluateHealthRules(vm("ok"), index, CLOCK)).toMatchObject({
      state: "Degraded",
      rule: id("ok-is-degraded"),
    });
  });

  it("apply in Backend_Configuration order, the first match winning", () => {
    const first = buildHealthRuleIndex([okIsCritical, okIsDegraded], registry());
    const second = buildHealthRuleIndex([okIsDegraded, okIsCritical], registry());
    expect(evaluateHealthRules(vm("ok"), first, CLOCK).state).toBe("Critical");
    expect(evaluateHealthRules(vm("ok"), second, CLOCK).state).toBe("Degraded");
  });

  it("apply only to the kinds they list", () => {
    const hostRule = rule(
      "host-ok-critical",
      [COMPUTE_KINDS.host],
      [{ signal: STATUS_SIGNAL, op: "equals", value: "ok" }],
      "Critical",
    );
    const index = buildHealthRuleIndex([hostRule], registry());
    expect(evaluateHealthRules(vm("ok"), index, CLOCK)).toMatchObject({
      state: "Healthy",
      rule: id("compute-status-ok"),
    });
  });

  it("match only when every condition holds", () => {
    const both = rule(
      "ok-and-hot",
      vmKind,
      [
        { signal: STATUS_SIGNAL, op: "equals", value: "ok" },
        { signal: "temperature", op: "greaterThan", value: 80 },
      ],
      "Degraded",
    );
    const index = buildHealthRuleIndex([both], registry());
    const hot = { ...vm(undefined), healthSignals: signals({ status: "ok", temperature: 90 }) };
    const cool = { ...vm(undefined), healthSignals: signals({ status: "ok", temperature: 70 }) };
    expect(evaluateHealthRules(hot, index, CLOCK).state).toBe("Degraded");
    expect(evaluateHealthRules(cool, index, CLOCK).state).toBe("Healthy");
  });

  it("can rate an item Unknown, recording the rule", () => {
    const unknown = rule(
      "ok-unknown",
      vmKind,
      [{ signal: STATUS_SIGNAL, op: "equals", value: "ok" }],
      "Unknown",
    );
    const evaluation = evaluateHealthRules(
      vm("ok"),
      buildHealthRuleIndex([unknown], registry()),
      CLOCK,
    );
    expect(evaluation).toMatchObject({ cause: "rule", state: "Unknown", rule: id("ok-unknown") });
    expect(evaluation.reason.rule).toBe(id("ok-unknown"));
  });
});

describe("configuredConditionHolds", () => {
  const own = Object.assign(Object.create(null), {
    status: "ok",
    errors: 5,
    list: ["a", "b"],
    flag: true,
  }) as Record<string, FieldValue>;

  it.each<[ConfiguredHealthCondition, boolean]>([
    [{ signal: "status", op: "equals", value: "ok" }, true],
    [{ signal: "status", op: "equals", value: "fault" }, false],
    [{ signal: "status", op: "notEquals", value: "fault" }, true],
    [{ signal: "flag", op: "equals", value: true }, true],
    [{ signal: "errors", op: "equals", value: "5" }, false],
    [{ signal: "status", op: "oneOf", value: ["warning", "ok"] }, true],
    [{ signal: "status", op: "oneOf", value: ["warning"] }, false],
    [{ signal: "errors", op: "greaterThan", value: 5 }, false],
    [{ signal: "errors", op: "greaterThanOrEqual", value: 5 }, true],
    [{ signal: "errors", op: "lessThan", value: 6 }, true],
    [{ signal: "errors", op: "lessThanOrEqual", value: 4 }, false],
    [{ signal: "status", op: "greaterThan", value: 0 }, false],
    [{ signal: "list", op: "equals", value: "a" }, false],
    [{ signal: "list", op: "notEquals", value: "z" }, false],
    [{ signal: "missing", op: "notEquals", value: "ok" }, false],
    [{ signal: "constructor", op: "notEquals", value: "x" }, false],
  ])("%j holds: %s", (condition, expected) => {
    expect(configuredConditionHolds(condition, own)).toBe(expected);
  });

  it("reads only the item's own keys, not those of a prototype", () => {
    expect(
      configuredConditionHolds({ signal: "toString", op: "notEquals", value: "x" }, { a: 1 }),
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// Extension rules: bound settings and related signals (Req 4.13, 4.17, 9.27)
// ---------------------------------------------------------------------------------------------

describe("the default Health_Rules of an Extension", () => {
  function port(
    values: Record<string, FieldValue>,
    portKey = "conn:port-1",
    reportedAt = NOW,
  ): HealthRuleItem {
    return {
      key: key(portKey),
      kind: FIXTURE_KINDS.port,
      healthSignals: signals(values, reportedAt),
      fields: {},
    };
  }

  it("evaluate a rule with the configured value of the setting it names", () => {
    const item = port({ [FIXTURE_SIGNALS.linkState]: "up", [FIXTURE_SIGNALS.errorRate]: 3 });
    const low = buildHealthRuleIndex([], registry(2));
    const high = buildHealthRuleIndex([], registry(5));
    expect(evaluateHealthRules(item, low, CLOCK)).toMatchObject({
      state: "Degraded",
      rule: FIXTURE_HEALTH_RULES.portErrors,
    });
    expect(evaluateHealthRules(item, high, CLOCK)).toMatchObject({
      state: "Healthy",
      rule: FIXTURE_HEALTH_RULES.portUp,
    });
  });

  it("pass the related signals, so a Link without own signals takes them (decisions.md item 46)", () => {
    const cable: HealthRuleItem = {
      key: key("conn:cable-1"),
      kind: FIXTURE_KINDS.cable,
      healthSignals: [],
      fields: {},
      related: [
        port({ [FIXTURE_SIGNALS.linkState]: "up" }, "conn:port-1"),
        port({ [FIXTURE_SIGNALS.linkState]: "down" }, "conn:port-2"),
      ],
    };
    const evaluation = evaluateHealthRules(cable, buildHealthRuleIndex([], registry()), CLOCK);
    expect(evaluation).toEqual({
      cause: "rule",
      state: "Critical",
      rule: FIXTURE_HEALTH_RULES.cableEndDown,
      reason: {
        rule: FIXTURE_HEALTH_RULES.cableEndDown,
        inputs: [
          { itemKey: key("conn:port-1"), signal: FIXTURE_SIGNALS.linkState, value: "up" },
          { itemKey: key("conn:port-2"), signal: FIXTURE_SIGNALS.linkState, value: "down" },
        ],
      },
    });
  });

  it("rate an item Unknown when its own and its related signals are all stale", () => {
    const stale = NOW - THRESHOLD - 1;
    const cable: HealthRuleItem = {
      key: key("conn:cable-1"),
      kind: FIXTURE_KINDS.cable,
      healthSignals: signals({ [FIXTURE_SIGNALS.signalLoss]: 30 }, stale),
      fields: {},
      related: [port({ [FIXTURE_SIGNALS.linkState]: "down" }, "conn:port-1", stale)],
    };
    const evaluation = evaluateHealthRules(cable, buildHealthRuleIndex([], registry()), CLOCK);
    expect(evaluation.cause).toBe("no-recent-signals");
  });
});

// ---------------------------------------------------------------------------------------------
// No matching rule (Req 4.10, 4.11)
// ---------------------------------------------------------------------------------------------

describe("an item whose input Health_Signals match no Health_Rule", () => {
  const item = vm("degraded-ish");
  const evaluation = evaluateHealthRules(item, computeOnly, CLOCK);
  const values = [{ itemKey: key("conn:vm-1"), signal: STATUS_SIGNAL, value: "degraded-ish" }];

  it("is Unknown with the unmatched values", () => {
    expect(evaluation).toEqual({
      cause: "no-matching-rule",
      state: "Unknown",
      reason: { inputs: values },
      unmatched: values,
    });
  });

  it("gives a record for Administrators", () => {
    const connectionId = "conn" as ConnectionId;
    expect(unmatchedHealthSignalsProblem(connectionId, item, evaluation)).toEqual({
      kind: "unmatched-health-signals",
      connectionId,
      itemKey: item.key,
      itemKind: COMPUTE_KINDS.vm,
      values,
      problem: expect.stringContaining('status="degraded-ish" (conn:vm-1)'),
    });
  });

  it("gives no record for an item that a rule rated or that is stale", () => {
    const connectionId = "conn" as ConnectionId;
    const rated = evaluateHealthRules(vm("ok"), computeOnly, CLOCK);
    const stale = evaluateHealthRules(vm(undefined), computeOnly, CLOCK);
    expect(unmatchedHealthSignalsProblem(connectionId, item, rated)).toBeUndefined();
    expect(unmatchedHealthSignalsProblem(connectionId, item, stale)).toBeUndefined();
  });
});
