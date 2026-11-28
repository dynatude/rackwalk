// fast-check arbitraries for Role assignment, the access decision, and the Session deadline
// (access-and-audit tasks.md, task 4.4; design.md, design choices 3, 5, and 7, Properties 1 to 4;
// Req 1.3, 1.4, 1.5, 1.7, 1.14, 2.3).
//
// - Groups and group-to-Role mappings for `assignRole` (`src/auth/roles.ts`, Property 3). Group
//   names come from a small pool, so that the User's groups and the mapped groups meet often, with
//   case-differing and space-padded near misses of the pool names (which must not match, design
//   choice 7) and free text. Group lists may be empty and may repeat a name. Mappings may leave
//   either Role or both without groups, and may list one group under both Roles (Req 1.4).
//   `arbRoleGroupCase` draws the groups and the mapping from one pool, so that every outcome
//   (Administrator, Member, no Role) occurs often.
// - Access declarations of every kind (`public`, `session`, `page`, and `action` over every
//   RackwalkAction) and Session states (none, or a Session with each Role) for `decideAccess`
//   (`src/auth/decide-access.ts`, Properties 1 and 2). `ALL_ACCESS_DECLARATIONS` and
//   `ALL_ACCESS_SESSIONS` list every value, for exhaustive checks beside the generated ones.
// - Session limits within the configured ranges and Session timelines with activity reports for
//   the Session deadline (Property 4). `arbSessionLimits` gives `SessionLimits` in milliseconds,
//   as design.md's Data Models give it (`{ idleTimeout, maxLifetime }`), converted from whole
//   minutes and hours in the ranges of `CORE_SETTING_RANGES` (5 to 480 minutes, 1 to 168 hours),
//   with each end of each range at times. Both orders occur: an idle timeout shorter than the
//   maximum lifetime, and longer (480 minutes against 1 hour), so either limit decides the
//   deadline. `arbSessionTimeline` gives a start time and activity reports in order of time, with
//   gaps of 0, gaps below the idle timeout, gaps at the idle timeout and one millisecond either side
//   of it, and long gaps, so that some reports come after the idle deadline and some after the
//   maximum lifetime. A timeline holds no report at times and `MAX_ACTIVITY_REPORTS` at times.
//
// `SessionLimits` belongs to `src/auth/session-store.ts` (task 4.3). Until that file exists, the
// shape is declared here; it is structural, so a generated value is assignable to the store's type.
//
// Nothing here is imported from `src/` code that is compiled into `dist/`.
import {
  CORE_SETTING_RANGES,
  RACKWALK_ACTIONS,
  type RackwalkAction,
  ROLES,
  type Role,
  type SettingRange,
} from "@rackwalk/contract";
import fc from "fast-check";
import type { AccessDeclaration, AccessSession } from "../../../src/auth/decide-access.js";
import type { RoleGroupMapping } from "../../../src/auth/roles.js";

// ---------------------------------------------------------------------------------------------
// Roles and actions
// ---------------------------------------------------------------------------------------------

export const arbRole: fc.Arbitrary<Role> = fc.constantFrom(...ROLES);

export const arbRackwalkAction: fc.Arbitrary<RackwalkAction> = fc.constantFrom(...RACKWALK_ACTIONS);

// ---------------------------------------------------------------------------------------------
// Groups and mappings
// ---------------------------------------------------------------------------------------------

/** Group names as Identity_Providers send them. */
export const GROUP_NAMES: readonly string[] = Object.freeze([
  "rackwalk-users",
  "rackwalk-admins",
  "ops",
  "cloud-platform",
  "Domain Users",
  "/realms/ops/groups/rackwalk",
  "8d1f4c2e-0b7a-4c55-9a64-61f9e2f7d0b4",
]);

/**
 * Names that differ from `name` only in letter case or surrounding spaces. They never equal
 * `name`, so a Role assignment that compares exactly must not match them (design choice 7).
 */
export function nearMissesOf(name: string): string[] {
  const capitalized = name.charAt(0).toUpperCase() + name.slice(1);
  const variants = [name.toUpperCase(), name.toLowerCase(), capitalized, ` ${name}`, `${name} `];
  return [...new Set(variants)].filter((variant) => variant !== name);
}

/** Free-text group names: any characters, including the empty name. */
const arbFreeGroupName: fc.Arbitrary<string> = fc.string({ unit: "binary", maxLength: 24 });

/** A group name: mostly from `pool`, at times a near miss of a pool name, at times free text. */
function arbGroupNameFrom(pool: readonly string[]): fc.Arbitrary<string> {
  const nearMisses = pool.flatMap(nearMissesOf);
  const arbitraries: fc.WeightedArbitrary<string>[] = [{ arbitrary: arbFreeGroupName, weight: 1 }];
  if (pool.length > 0) {
    arbitraries.push({ arbitrary: fc.constantFrom(...pool), weight: 6 });
  }
  if (nearMisses.length > 0) {
    arbitraries.push({ arbitrary: fc.constantFrom(...nearMisses), weight: 2 });
  }
  return fc.oneof(...arbitraries);
}

/** A list of group names from `pool`: empty at times, with repeated names at times. */
function arbGroupListFrom(pool: readonly string[], maxLength: number): fc.Arbitrary<string[]> {
  return fc.oneof(
    { arbitrary: fc.constant(null).map((): string[] => []), weight: 1 },
    { arbitrary: fc.array(arbGroupNameFrom(pool), { minLength: 1, maxLength }), weight: 5 },
  );
}

/** The Identity_Provider groups of a User: empty at times, with repeats and near misses. */
export const arbGroups: fc.Arbitrary<string[]> = arbGroupListFrom(GROUP_NAMES, 6);

/** The groups that a mapping lists for one Role, drawn from `pool`. */
function arbMappedGroupsFrom(pool: readonly string[]): fc.Arbitrary<string[]> {
  return arbGroupListFrom(pool, 4);
}

/**
 * Group-to-Role mappings: either Role or both without groups at times, overlapping at times (one
 * group under both Roles, Req 1.4), and listing near misses of the pool names at times.
 */
export const arbRoleGroupMapping: fc.Arbitrary<RoleGroupMapping> = mappingFrom(GROUP_NAMES);

function mappingFrom(pool: readonly string[]): fc.Arbitrary<RoleGroupMapping> {
  const lists = arbMappedGroupsFrom(pool);
  return fc.oneof(
    {
      arbitrary: fc.record({ Member: lists, Administrator: lists }),
      weight: 4,
    },
    {
      // One group, or more, listed under both Roles.
      arbitrary: fc
        .tuple(fc.array(fc.constantFrom(...pool), { minLength: 1, maxLength: 2 }), lists, lists)
        .map(([shared, member, administrator]) => ({
          Member: [...member, ...shared],
          Administrator: [...shared, ...administrator],
        })),
      weight: 1,
    },
  );
}

/** One input of `assignRole`: the User's groups and the configured mapping. */
export interface RoleGroupCase {
  readonly groups: readonly string[];
  readonly roleGroups: RoleGroupMapping;
}

/**
 * The User's groups and the mapping drawn from one small pool of group names, so that the groups
 * map to Administrator, to Member only, and to no Role, each often; with empty groups, empty
 * mappings, groups under both Roles, and near misses that differ only in case or spaces.
 */
export const arbRoleGroupCase: fc.Arbitrary<RoleGroupCase> = fc
  .subarray([...GROUP_NAMES], { minLength: 1, maxLength: 4 })
  .chain((pool) =>
    fc.record({
      groups: arbGroupListFrom(pool, 5),
      roleGroups: mappingFrom(pool),
    }),
  );

// ---------------------------------------------------------------------------------------------
// Access declarations and Session states
// ---------------------------------------------------------------------------------------------

/** Every access declaration: the three kinds without an action and one per RackwalkAction. */
export const ALL_ACCESS_DECLARATIONS: readonly AccessDeclaration[] = Object.freeze([
  { kind: "public" },
  { kind: "session" },
  { kind: "page" },
  ...RACKWALK_ACTIONS.map((action): AccessDeclaration => ({ kind: "action", action })),
]);

/**
 * Access declarations of every kind, each kind equally often, the `action` kind over every
 * RackwalkAction.
 */
export const arbAccessDeclaration: fc.Arbitrary<AccessDeclaration> = fc.oneof(
  fc.constant<AccessDeclaration>({ kind: "public" }),
  fc.constant<AccessDeclaration>({ kind: "session" }),
  fc.constant<AccessDeclaration>({ kind: "page" }),
  arbRackwalkAction.map((action): AccessDeclaration => ({ kind: "action", action })),
);

/** Every Session state: none, and a Session with each Role. */
export const ALL_ACCESS_SESSIONS: readonly AccessSession[] = Object.freeze([
  undefined,
  ...ROLES.map((role): AccessSession => ({ role })),
]);

/** A Session state: no Session one time in three, otherwise a Session with a Role. */
export const arbAccessSession: fc.Arbitrary<AccessSession> = fc.option(
  arbRole.map((role): NonNullable<AccessSession> => ({ role })),
  { nil: undefined, freq: 3 },
);

// ---------------------------------------------------------------------------------------------
// Session limits
// ---------------------------------------------------------------------------------------------

/**
 * The two Session limits in milliseconds, as design.md's Data Models give `SessionLimits` in
 * `src/auth/session-store.ts`: the Session_Idle_Timeout and the Session_Max_Lifetime.
 */
export interface SessionLimits {
  readonly idleTimeout: number;
  readonly maxLifetime: number;
}

/** The access settings of the Backend_Configuration that set the Session limits. */
export interface SessionLimitsConfig {
  readonly sessionIdleTimeoutMinutes: number;
  readonly sessionMaxLifetimeHours: number;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/** The Session limits in milliseconds of the configured minutes and hours. */
export function sessionLimitsOf(config: SessionLimitsConfig): SessionLimits {
  return {
    idleTimeout: config.sessionIdleTimeoutMinutes * MINUTE_MS,
    maxLifetime: config.sessionMaxLifetimeHours * HOUR_MS,
  };
}

/** A whole value of `range`: either end at times, the default at times, else any value. */
function arbWholeIn(range: SettingRange): fc.Arbitrary<number> {
  const arbitraries: fc.WeightedArbitrary<number>[] = [
    { arbitrary: fc.constantFrom(range.min, range.max), weight: 2 },
    { arbitrary: fc.integer({ min: range.min, max: range.max }), weight: 4 },
  ];
  if (range.default !== undefined) {
    arbitraries.push({ arbitrary: fc.constant(range.default), weight: 1 });
  }
  return fc.oneof(...arbitraries);
}

/** The Session settings as the Backend_Configuration gives them, within their ranges. */
export const arbSessionLimitsConfig: fc.Arbitrary<SessionLimitsConfig> = fc.record({
  sessionIdleTimeoutMinutes: arbWholeIn(CORE_SETTING_RANGES.sessionIdleTimeout),
  sessionMaxLifetimeHours: arbWholeIn(CORE_SETTING_RANGES.sessionMaxLifetime),
});

/** Session limits in milliseconds within the configured ranges. */
export const arbSessionLimits: fc.Arbitrary<SessionLimits> =
  arbSessionLimitsConfig.map(sessionLimitsOf);

// ---------------------------------------------------------------------------------------------
// Session timelines with activity reports
// ---------------------------------------------------------------------------------------------

/** A Session's start, its limits, and the times of its activity reports. */
export interface SessionTimeline {
  readonly limits: SessionLimits;
  /** Epoch milliseconds at which the Session starts. */
  readonly startedAt: number;
  /**
   * Epoch milliseconds at which the Auth_Service receives each activity report, in order of time,
   * each at or after `startedAt`; may be empty, and two reports may share a time. Reports after
   * the Session's deadline are kept, so a property can check that they find no Session.
   */
  readonly activityReports: readonly number[];
}

/** The earliest and latest start times, so that times are realistic epoch milliseconds. */
const START_TIME_RANGE = {
  min: new Date(Date.UTC(2020, 0, 1)),
  max: new Date(Date.UTC(2035, 0, 1)),
};

/** At most this many activity reports per timeline. */
export const MAX_ACTIVITY_REPORTS = 12;

/**
 * The time from one activity report (or the start) to the next: 0, below the idle timeout, at the
 * idle timeout or one millisecond either side of it, or long, up to the maximum lifetime.
 */
function arbReportGap(limits: SessionLimits): fc.Arbitrary<number> {
  const { idleTimeout, maxLifetime } = limits;
  return fc.oneof(
    { arbitrary: fc.constant(0), weight: 1 },
    { arbitrary: fc.integer({ min: 1, max: idleTimeout - 1 }), weight: 6 },
    { arbitrary: fc.constantFrom(idleTimeout - 1, idleTimeout, idleTimeout + 1), weight: 2 },
    {
      arbitrary: fc.integer({ min: idleTimeout, max: Math.max(idleTimeout, maxLifetime) }),
      weight: 1,
    },
  );
}

/** A Session timeline for `limits`. */
export function arbSessionTimelineFor(limits: SessionLimits): fc.Arbitrary<SessionTimeline> {
  return fc
    .record({
      startedAt: fc
        .date({ ...START_TIME_RANGE, noInvalidDate: true })
        .map((date) => date.getTime()),
      // The longest sequence at times, which a bounded array of random length seldom reaches.
      gaps: fc.oneof(
        {
          arbitrary: fc.array(arbReportGap(limits), { maxLength: MAX_ACTIVITY_REPORTS }),
          weight: 4,
        },
        {
          arbitrary: fc.array(arbReportGap(limits), {
            minLength: MAX_ACTIVITY_REPORTS,
            maxLength: MAX_ACTIVITY_REPORTS,
          }),
          weight: 1,
        },
      ),
    })
    .map(({ startedAt, gaps }) => {
      const activityReports: number[] = [];
      let at = startedAt;
      for (const gap of gaps) {
        at += gap;
        activityReports.push(at);
      }
      return { limits, startedAt, activityReports };
    });
}

/** Session timelines with limits within the configured ranges. */
export const arbSessionTimeline: fc.Arbitrary<SessionTimeline> =
  arbSessionLimits.chain(arbSessionTimelineFor);
