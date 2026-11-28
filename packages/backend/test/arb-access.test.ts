// Sanity checks of the access arbitraries (access-and-audit task 4.4). They check that the generated
// groups and mappings give every Role assignment outcome, with empty lists, groups under both Roles,
// and case-differing near misses; that the declarations and Session states cover every kind,
// action, and Role; that the Session limits stay within the configured ranges and reach both ends;
// and that the activity reports are ordered and fall before and after each limit. Properties 1 to
// 4 (tasks 4.5 to 4.7 and 4.9) are not here.
import { CORE_SETTING_RANGES, RACKWALK_ACTIONS, ROLES } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { assignRole } from "../src/auth/roles.js";
import {
  ALL_ACCESS_DECLARATIONS,
  ALL_ACCESS_SESSIONS,
  arbAccessDeclaration,
  arbAccessSession,
  arbGroups,
  arbRoleGroupCase,
  arbRoleGroupMapping,
  arbSessionLimits,
  arbSessionLimitsConfig,
  arbSessionTimeline,
  GROUP_NAMES,
  MAX_ACTIVITY_REPORTS,
  nearMissesOf,
  sessionLimitsOf,
} from "./support/arb/access.js";

const SAMPLES = { numRuns: 600, seed: 4_404 };

describe("group and mapping arbitraries", () => {
  const cases = fc.sample(arbRoleGroupCase, SAMPLES);

  it("give every Role assignment outcome often", () => {
    const outcomes = cases.map(({ groups, roleGroups }) => assignRole(groups, roleGroups));
    for (const outcome of [...ROLES, undefined]) {
      expect(outcomes.filter((o) => o === outcome).length).toBeGreaterThan(cases.length / 10);
    }
  });

  it("give empty group lists, empty mappings, and groups under both Roles", () => {
    const all = [
      ...cases,
      ...fc
        .sample(fc.tuple(arbGroups, arbRoleGroupMapping), SAMPLES)
        .map(([groups, roleGroups]) => ({ groups, roleGroups })),
    ];
    expect(all.some(({ groups }) => groups.length === 0)).toBe(true);
    expect(all.some(({ groups }) => new Set(groups).size < groups.length)).toBe(true);
    expect(all.some(({ roleGroups }) => roleGroups.Member.length === 0)).toBe(true);
    expect(all.some(({ roleGroups }) => roleGroups.Administrator.length === 0)).toBe(true);
    expect(
      all.some(
        ({ roleGroups }) => roleGroups.Member.length === 0 && roleGroups.Administrator.length === 0,
      ),
    ).toBe(true);
    expect(
      all.some(({ roleGroups }) =>
        roleGroups.Member.some((group) => roleGroups.Administrator.includes(group)),
      ),
    ).toBe(true);
  });

  it("give near misses that differ from a mapped group only in case or spaces", () => {
    expect(nearMissesOf("rackwalk-admins")).toContain("RACKWALK-ADMINS");
    for (const name of GROUP_NAMES) {
      expect(nearMissesOf(name)).not.toContain(name);
    }
    const mapped = (roleGroups: (typeof cases)[number]["roleGroups"]) => [
      ...roleGroups.Member,
      ...roleGroups.Administrator,
    ];
    expect(
      cases.some(({ groups, roleGroups }) =>
        groups.some(
          (group) =>
            !mapped(roleGroups).includes(group) &&
            mapped(roleGroups).some((name) => nearMissesOf(name).includes(group)),
        ),
      ),
    ).toBe(true);
  });
});

describe("declaration and Session state arbitraries", () => {
  it("list every declaration and Session state", () => {
    expect(ALL_ACCESS_DECLARATIONS).toHaveLength(3 + RACKWALK_ACTIONS.length);
    expect(ALL_ACCESS_SESSIONS).toEqual([undefined, ...ROLES.map((role) => ({ role }))]);
  });

  it("generate every declaration and every Session state", () => {
    const declarations = fc.sample(arbAccessDeclaration, SAMPLES);
    for (const declaration of ALL_ACCESS_DECLARATIONS) {
      expect(declarations).toContainEqual(declaration);
    }
    const sessions = fc.sample(arbAccessSession, SAMPLES);
    for (const session of ALL_ACCESS_SESSIONS) {
      expect(sessions).toContainEqual(session);
    }
  });
});

describe("Session limit and timeline arbitraries", () => {
  const MINUTE = 60_000;
  const HOUR = 3_600_000;
  const idle = CORE_SETTING_RANGES.sessionIdleTimeout;
  const max = CORE_SETTING_RANGES.sessionMaxLifetime;

  it("keep the limits within the configured ranges and reach both ends", () => {
    const configs = fc.sample(arbSessionLimitsConfig, SAMPLES);
    for (const config of configs) {
      expect(Number.isInteger(config.sessionIdleTimeoutMinutes)).toBe(true);
      expect(config.sessionIdleTimeoutMinutes).toBeGreaterThanOrEqual(idle.min);
      expect(config.sessionIdleTimeoutMinutes).toBeLessThanOrEqual(idle.max);
      expect(Number.isInteger(config.sessionMaxLifetimeHours)).toBe(true);
      expect(config.sessionMaxLifetimeHours).toBeGreaterThanOrEqual(max.min);
      expect(config.sessionMaxLifetimeHours).toBeLessThanOrEqual(max.max);
    }
    for (const value of [idle.min, idle.max]) {
      expect(configs.some((c) => c.sessionIdleTimeoutMinutes === value)).toBe(true);
    }
    for (const value of [max.min, max.max]) {
      expect(configs.some((c) => c.sessionMaxLifetimeHours === value)).toBe(true);
    }
    expect(sessionLimitsOf({ sessionIdleTimeoutMinutes: 30, sessionMaxLifetimeHours: 12 })).toEqual(
      { idleTimeout: 30 * MINUTE, maxLifetime: 12 * HOUR },
    );
    const limits = fc.sample(arbSessionLimits, SAMPLES);
    expect(limits.some((l) => l.idleTimeout < l.maxLifetime)).toBe(true);
    expect(limits.some((l) => l.idleTimeout > l.maxLifetime)).toBe(true);
  });

  it("give ordered activity reports before and after each limit", () => {
    const timelines = fc.sample(arbSessionTimeline, SAMPLES);
    const seen = { empty: false, full: false, sameTime: false, atIdle: false, pastIdle: false };
    let pastMaxLifetime = false;
    for (const { limits, startedAt, activityReports } of timelines) {
      expect(Number.isInteger(startedAt)).toBe(true);
      expect(activityReports.length).toBeLessThanOrEqual(MAX_ACTIVITY_REPORTS);
      seen.empty ||= activityReports.length === 0;
      seen.full ||= activityReports.length === MAX_ACTIVITY_REPORTS;
      let previous = startedAt;
      for (const at of activityReports) {
        expect(Number.isInteger(at)).toBe(true);
        expect(at).toBeGreaterThanOrEqual(previous);
        seen.sameTime ||= at === previous;
        seen.atIdle ||= at - previous === limits.idleTimeout;
        seen.pastIdle ||= at - previous > limits.idleTimeout;
        pastMaxLifetime ||= at >= startedAt + limits.maxLifetime;
        previous = at;
      }
    }
    expect(seen).toEqual({ empty: true, full: true, sameTime: true, atIdle: true, pastIdle: true });
    expect(pastMaxLifetime).toBe(true);
  });
});
