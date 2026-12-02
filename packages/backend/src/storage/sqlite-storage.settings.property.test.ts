// Feature: access-and-audit, Property 15: Rackwalk_Settings round-trip through storage and
// validation.
// For all RackwalkSettings within their ranges, serializing and storing them and reading them back
// with rackwalkSettingsSchema yields equal settings; and for all arbitrary values, the schema
// either rejects the value or yields settings all of whose fields are within the ranges of
// hall-view design choice 27.
//
// **Validates: Requirements 1.15, 1.16**
//
// (tasks.md, task 8.7; design.md, design choice 15, "Backend: SQLite".) Every case opens its own
// `SqliteStorage` over an in-memory SQLite database and closes it at the end.
//
// 1. Round trip through storage (Req 1.15, 1.16). One to four Users, with issuers and subjects
//    that hold quotes, commas, and brackets, so that a UserId built by plain joining would collide,
//    save settings from `arbRackwalkSettings` in a random order, some several times, with loads in
//    between. After every step each User reads back, by `toStrictEqual`, exactly the settings that
//    the User saved last, or nothing where the User saved none: no User reads another User's
//    settings, and a later save replaces an earlier one. The settings hold the fields that
//    hall-polish added (look sensitivity, inverted look, field of view, sound, Color_By_Mode),
//    with the ends of their ranges and values away from their defaults among them.
// 2. Arbitrary values through the schema. For values of `fc.anything`, of `fc.jsonValue`, and of
//    `arbInvalidSettings`, the schema either rejects the value or yields settings that
//    `isWithinSettingsRanges` accepts, a check of the ranges that does not use the schema. The
//    values of `arbInvalidSettings` are each broken in one known way, so the schema must reject
//    them. The schema may leave out a field that hall-polish added (`ADDED_SETTINGS_FIELDS`), so
//    its output is checked by `isWithinParsedSettingsRanges`, and once completed with the
//    defaults by `isWithinSettingsRanges`.
// 3. Arbitrary values through storage. Rows written directly into `user_settings`, holding the
//    JSON of the values of item 2, text that is no JSON, or valid settings under another schema
//    version, read as settings within the ranges, or as not found with a problem of the reading
//    User whose reason matches the row.
// 4. Round trip through the routes (Req 1.15, 1.16). Behind the real access gate, `PUT
//    /api/settings` stores the settings of each Session's User, and `GET /api/session` gives each
//    Session the settings that its User stored last, or `null`. Two Sessions can belong to one
//    User and then read the same settings. Valid settings are accepted exactly when their JSON is
//    at most 16 KiB; settings of `arbInvalidSettings` are rejected with a 400 and change nothing;
//    a JSON value of `fc.jsonValue` is rejected, or accepted and then read back within the ranges.
//
// Choices where the property leaves the test a choice:
// - Item 4 generates no `viewLayersOn` key `__proto__`. Fastify's JSON body parser rejects a body
//   that holds a `__proto__` key with a 400 (its default `onProtoPoisoning: "error"`), although the
//   schema accepts and keeps such a key since this task (items 1 to 3 generate it). Reported to the
//   orchestrator as an open finding of `PUT /api/settings`.
import {
  ACCESS_ROUTES,
  COMPONENT_DRAW_DISTANCE_RANGE,
  completeSettings,
  DEFAULT_SETTINGS,
  FIELD_OF_VIEW_RANGE,
  LOOK_SENSITIVITY_RANGE,
  type ParsedRackwalkSettings,
  type RackwalkSettings,
  rackwalkSettingsSchema,
  VIEW_LAYERS_ON_MAX_ENTRIES,
  WALKING_SPEED_RANGE,
} from "@rackwalk/contract";
import Database from "better-sqlite3";
import fc from "fast-check";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import {
  arbInvalidSettings,
  arbRackwalkSettings,
  isWithinParsedSettingsRanges,
  isWithinSettingsRanges,
} from "../../test/support/arb/settings.js";
import { createTestSessions, TEST_ISSUER } from "../../test/support/test-session.js";
import { registerAccessGate } from "../auth/gate.js";
import { registerSessionRoutes, SETTINGS_BODY_LIMIT_BYTES } from "../auth/session-routes.js";
import { type UserId, type UserIdentity, userIdOf } from "../auth/session-store.js";
import { SqliteStorage, STORED_SETTINGS_SCHEMA_VERSION } from "./sqlite-storage.js";
import type { StoredSettingsProblemReason } from "./storage.js";

/** Each case stores up to 256 View_Layer entries a few times; `npm test` runs files in parallel. */
const TEST_TIMEOUT_MS = 120_000;

// ---------------------------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------------------------

/** Issuers and subjects whose UserIds would collide if they were joined without quoting. */
const arbIdPart = fc.oneof(
  fc.constantFrom(TEST_ISSUER, "https://a", "https://a,b", 'https://a","b', "", "[", "]", "😀"),
  fc.string({ unit: "grapheme", maxLength: 6 }),
);

/** One to four Users with distinct identities, so with distinct UserIds. */
const arbUsers: fc.Arbitrary<UserIdentity[]> = fc
  .uniqueArray(fc.record({ issuer: arbIdPart, subject: arbIdPart }), {
    minLength: 1,
    maxLength: 4,
    selector: (identity) => userIdOf(identity),
  })
  .map((identities) =>
    identities.map((identity, index) => ({ ...identity, displayName: `User ${index}` })),
  );

// ---------------------------------------------------------------------------------------------
// 1. Round trip through storage
// ---------------------------------------------------------------------------------------------

type StorageOp =
  | { readonly kind: "save"; readonly user: number; readonly settings: RackwalkSettings }
  | { readonly kind: "load" };

interface StorageCase {
  readonly users: readonly UserIdentity[];
  readonly ops: readonly StorageOp[];
}

const arbStorageCase: fc.Arbitrary<StorageCase> = arbUsers.chain((users) =>
  fc
    .array(
      fc.oneof(
        {
          arbitrary: fc.record({
            kind: fc.constant("save" as const),
            user: fc.nat({ max: users.length - 1 }),
            settings: arbRackwalkSettings(),
          }),
          weight: 3,
        },
        { arbitrary: fc.constant({ kind: "load" as const }), weight: 1 },
      ),
      { minLength: 1, maxLength: 8 },
    )
    .map((ops): StorageCase => ({ users, ops })),
);

/** What the cases held, so that the test can tell that its edge cases occurred. */
interface StorageSeen {
  replacedSaves: number;
  usersWithoutSettings: number;
  multiUserStores: number;
  prototypeMemberKeys: number;
  fullViewLayers: number;
  rangeEnds: number;
  nonAsciiFocusKeys: number;
  addedRangeEnds: number;
  addedNonDefaults: number;
}

function countSettings(settings: RackwalkSettings, seen: StorageSeen): void {
  const keys = Object.keys(settings.viewLayersOn);
  if (keys.some((key) => key === "__proto__" || key === "constructor")) {
    seen.prototypeMemberKeys += 1;
  }
  if (keys.length === VIEW_LAYERS_ON_MAX_ENTRIES) seen.fullViewLayers += 1;
  const ends = [
    WALKING_SPEED_RANGE.min,
    WALKING_SPEED_RANGE.max,
    COMPONENT_DRAW_DISTANCE_RANGE.min,
    COMPONENT_DRAW_DISTANCE_RANGE.max,
  ];
  if (ends.includes(settings.walkingSpeed) || ends.includes(settings.componentDrawDistance)) {
    seen.rangeEnds += 1;
  }
  if (/[^\x20-\x7e]/.test(settings.focusSwitchKey)) seen.nonAsciiFocusKeys += 1;
  // The ranges that hall-polish added (Requirement 17, criterion 7).
  if (
    [LOOK_SENSITIVITY_RANGE.min, LOOK_SENSITIVITY_RANGE.max].includes(settings.lookSensitivity) ||
    [FIELD_OF_VIEW_RANGE.min, FIELD_OF_VIEW_RANGE.max].includes(settings.fieldOfView)
  ) {
    seen.addedRangeEnds += 1;
  }
  if (
    settings.invertedLook &&
    settings.sound &&
    settings.colorByMode !== DEFAULT_SETTINGS.colorByMode
  ) {
    seen.addedNonDefaults += 1;
  }
}

function expectStoredSettings(
  storage: SqliteStorage,
  userIds: readonly UserId[],
  saved: ReadonlyMap<number, RackwalkSettings>,
): void {
  for (const [index, userId] of userIds.entries()) {
    const expected = saved.get(index);
    const loaded = storage.loadSettings(userId);
    if (expected === undefined) {
      expect(loaded, `User ${index} saved nothing`).toStrictEqual({ found: false });
    } else {
      expect(loaded, `the settings User ${index} saved last`).toStrictEqual({
        found: true,
        settings: expected,
      });
    }
  }
}

function runStorageCase(c: StorageCase, seen: StorageSeen): void {
  const storage = SqliteStorage.open(":memory:");
  try {
    const userIds = c.users.map((identity) => userIdOf(identity));
    const saved = new Map<number, RackwalkSettings>();
    for (const [step, op] of c.ops.entries()) {
      if (op.kind === "load") {
        expectStoredSettings(storage, userIds, saved);
        continue;
      }
      const userId = userIds[op.user];
      if (userId === undefined) expect.fail(`no User at index ${op.user}`);
      if (saved.has(op.user)) seen.replacedSaves += 1;
      // A copy, so that the comparison cannot pass through shared objects.
      storage.saveSettings(userId, structuredClone(op.settings), 1_000 + step);
      saved.set(op.user, op.settings);
      countSettings(op.settings, seen);
    }
    expectStoredSettings(storage, userIds, saved);
    if (saved.size < userIds.length) seen.usersWithoutSettings += 1;
    if (saved.size > 1) seen.multiUserStores += 1;
  } finally {
    storage.close();
  }
}

// ---------------------------------------------------------------------------------------------
// 2. and 3. Arbitrary values
// ---------------------------------------------------------------------------------------------

/** Arbitrary values, and settings broken in one known way, which the schema must reject. */
const arbValue: fc.Arbitrary<{ readonly value: unknown; readonly mustReject: boolean }> = fc.oneof(
  fc.anything().map((value) => ({ value, mustReject: false })),
  fc.jsonValue().map((value) => ({ value, mustReject: false })),
  arbRackwalkSettings().map((value) => ({ value, mustReject: false })),
  { arbitrary: arbInvalidSettings.map(({ value }) => ({ value, mustReject: true })), weight: 3 },
);

type RawRow =
  | { readonly kind: "json"; readonly value: unknown; readonly mustReject: boolean }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "version"; readonly version: number; readonly settings: RackwalkSettings };

const arbRawRow: fc.Arbitrary<RawRow> = fc.oneof(
  { arbitrary: arbValue.map((v): RawRow => ({ kind: "json", ...v })), weight: 4 },
  {
    arbitrary: fc
      .oneof(fc.string(), fc.constantFrom("", "{", "{'walkingSpeed':1}", "undefined", "NaN"))
      .filter((text) => {
        try {
          JSON.parse(text);
          return false;
        } catch {
          return true;
        }
      })
      .map((text): RawRow => ({ kind: "text", text })),
    weight: 1,
  },
  {
    arbitrary: fc
      .tuple(
        fc.integer({ min: -3, max: 1_000 }).filter((v) => v !== STORED_SETTINGS_SCHEMA_VERSION),
        arbRackwalkSettings(),
      )
      .map(([version, settings]): RawRow => ({ kind: "version", version, settings })),
    weight: 1,
  },
);

/**
 * The reason with which a row must read as not found, or `invalid-or-used` where the row may be
 * used or may read as not found with the reason `invalid-settings`.
 */
function expectedReason(row: RawRow): StoredSettingsProblemReason | "invalid-or-used" {
  switch (row.kind) {
    case "text":
      return "unparsable-json";
    case "version":
      return "schema-version-mismatch";
    case "json":
      return row.mustReject ? "invalid-settings" : "invalid-or-used";
  }
}

// ---------------------------------------------------------------------------------------------
// 4. Round trip through the routes
// ---------------------------------------------------------------------------------------------

const PUBLIC_URL = "https://rackwalk.test.invalid";

type Body =
  | { readonly kind: "valid"; readonly settings: RackwalkSettings }
  | { readonly kind: "invalid"; readonly value: unknown }
  | { readonly kind: "json"; readonly value: unknown };

type RouteOp =
  | { readonly kind: "put"; readonly session: number; readonly body: Body }
  | { readonly kind: "get"; readonly session: number };

interface RouteCase {
  readonly users: readonly UserIdentity[];
  /** The User of each Session, an index into `users`. */
  readonly sessions: readonly number[];
  readonly ops: readonly RouteOp[];
}

/**
 * Valid settings whose `viewLayersOn` holds 100 to 256 keys of about 100 characters, so that
 * their JSON lies on either side of the 16 KiB of `PUT /api/settings`.
 */
const arbLargeSettings: fc.Arbitrary<RackwalkSettings> = fc
  .tuple(
    arbRackwalkSettings({ excludeKeys: ["__proto__"] }),
    fc.integer({ min: 100, max: VIEW_LAYERS_ON_MAX_ENTRIES }),
    fc.string({ unit: "grapheme-ascii", minLength: 90, maxLength: 120 }),
  )
  .map(([settings, count, prefix]) => ({
    ...settings,
    viewLayersOn: Object.fromEntries(
      Array.from({ length: count }, (_, index) => [`${prefix}${index}`, index % 2 === 0]),
    ),
  }));

const arbBody: fc.Arbitrary<Body> = fc.oneof(
  {
    arbitrary: arbRackwalkSettings({ excludeKeys: ["__proto__"] }).map(
      (settings): Body => ({ kind: "valid", settings }),
    ),
    weight: 3,
  },
  {
    arbitrary: arbLargeSettings.map((settings): Body => ({ kind: "valid", settings })),
    weight: 1,
  },
  {
    arbitrary: arbInvalidSettings
      .filter(({ value }) => !JSON.stringify(value).includes('"__proto__"'))
      .map(({ value }): Body => ({ kind: "invalid", value })),
    weight: 2,
  },
  {
    arbitrary: fc
      .jsonValue()
      .filter((value) => !JSON.stringify(value).includes('"__proto__"'))
      .map((value): Body => ({ kind: "json", value })),
    weight: 1,
  },
);

const arbRouteCase: fc.Arbitrary<RouteCase> = arbUsers.chain((users) =>
  fc
    .array(fc.nat({ max: users.length - 1 }), { minLength: 1, maxLength: users.length + 1 })
    .chain((sessions) =>
      fc
        .array(
          fc.oneof(
            {
              arbitrary: fc.record({
                kind: fc.constant("put" as const),
                session: fc.nat({ max: sessions.length - 1 }),
                body: arbBody,
              }),
              weight: 3,
            },
            {
              arbitrary: fc.record({
                kind: fc.constant("get" as const),
                session: fc.nat({ max: sessions.length - 1 }),
              }),
              weight: 1,
            },
          ),
          { minLength: 1, maxLength: 6 },
        )
        .map((ops): RouteCase => ({ users, sessions, ops })),
    ),
);

interface RouteSeen {
  accepted: number;
  tooLarge: number;
  rejectedInvalid: number;
  sharedUserSessions: number;
  sessionsWithoutSettings: number;
}

async function runRouteCase(c: RouteCase, seen: RouteSeen): Promise<void> {
  const storage = SqliteStorage.open(":memory:");
  const app = Fastify({ logger: false });
  try {
    const tests = await createTestSessions();
    await registerAccessGate(app, {
      sessions: tests.store,
      audit: tests.audit,
      publicUrl: PUBLIC_URL,
    });
    registerSessionRoutes(app, {
      sessions: tests.store,
      cloudIdentities: { status: () => [] },
      storage,
    });
    await app.ready();

    const cookies = c.sessions.map(
      (user) => tests.start("Member", { identity: c.users[user] as UserIdentity }).cookie,
    );
    if (new Set(c.sessions).size < c.sessions.length) seen.sharedUserSessions += 1;
    /** The settings each User stored last, by User index. */
    const stored = new Map<number, RackwalkSettings>();

    const expectSession = async (session: number): Promise<void> => {
      const response = await app.inject({
        method: "GET",
        url: ACCESS_ROUTES.session,
        headers: { cookie: cookies[session] as string },
      });
      expect(response.statusCode).toBe(200);
      const user = c.sessions[session] as number;
      const settings: unknown = response.json().settings;
      const expected = stored.get(user);
      if (expected === undefined) seen.sessionsWithoutSettings += 1;
      expect(settings, `the settings of Session ${session}, User ${user}`).toStrictEqual(
        expected ?? null,
      );
    };

    for (const op of c.ops) {
      if (op.kind === "get") {
        await expectSession(op.session);
        continue;
      }
      const user = c.sessions[op.session] as number;
      const value = op.body.kind === "valid" ? op.body.settings : op.body.value;
      const payload = JSON.stringify(value);
      const response = await app.inject({
        method: "PUT",
        url: ACCESS_ROUTES.settings,
        headers: {
          cookie: cookies[op.session] as string,
          origin: PUBLIC_URL,
          "content-type": "application/json",
        },
        payload,
      });
      const fits = Buffer.byteLength(payload, "utf8") <= SETTINGS_BODY_LIMIT_BYTES;
      switch (op.body.kind) {
        case "valid":
          expect(response.statusCode, "valid settings").toBe(fits ? 204 : 400);
          if (fits) {
            stored.set(user, op.body.settings);
            seen.accepted += 1;
          } else {
            seen.tooLarge += 1;
          }
          break;
        case "invalid":
          expect(response.statusCode, "settings broken in one known way").toBe(400);
          seen.rejectedInvalid += 1;
          break;
        case "json":
          expect([204, 400]).toContain(response.statusCode);
          if (response.statusCode === 204) {
            // The value as the route received it: a plain object, as `JSON.parse` builds it.
            const received: unknown = JSON.parse(payload);
            expect(isWithinParsedSettingsRanges(received)).toBe(true);
            // Each added field the body leaves out keeps the stored value (hall-polish Req 17.11).
            stored.set(
              user,
              completeSettings(
                received as ParsedRackwalkSettings,
                stored.get(user) ?? DEFAULT_SETTINGS,
              ),
            );
          }
          break;
      }
      // Every Session of every User reads what its User stored last.
      for (const session of c.sessions.keys()) await expectSession(session);
    }
  } finally {
    await app.close();
    storage.close();
  }
}

// ---------------------------------------------------------------------------------------------
// The properties
// ---------------------------------------------------------------------------------------------

describe("Feature: access-and-audit, Property 15: Rackwalk_Settings round-trip through storage and validation", () => {
  it(
    "reads back for every User exactly the settings that the User stored last",
    () => {
      const seen: StorageSeen = {
        replacedSaves: 0,
        usersWithoutSettings: 0,
        multiUserStores: 0,
        prototypeMemberKeys: 0,
        fullViewLayers: 0,
        rangeEnds: 0,
        nonAsciiFocusKeys: 0,
        addedRangeEnds: 0,
        addedNonDefaults: 0,
      };
      fc.assert(fc.property(arbStorageCase, (c) => runStorageCase(c, seen)));

      // The edge cases occurred, so the checks above were not vacuous.
      for (const [name, count] of Object.entries(seen)) expect(count, name).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );

  it("either rejects an arbitrary value or yields settings within the ranges", () => {
    let accepted = 0;
    let rejected = 0;
    fc.assert(
      fc.property(arbValue, ({ value, mustReject }) => {
        const result = rackwalkSettingsSchema.safeParse(value);
        if (result.success) {
          expect(mustReject, "a value broken in one known way was accepted").toBe(false);
          // The schema may leave out an added field (hall-polish Req 17.11), and the storage
          // reads fill it; each field it yields is within its range.
          expect(isWithinParsedSettingsRanges(result.data)).toBe(true);
          expect(isWithinSettingsRanges(completeSettings(result.data))).toBe(true);
          accepted += 1;
        } else {
          rejected += 1;
        }
      }),
    );
    expect(accepted).toBeGreaterThan(0);
    expect(rejected).toBeGreaterThan(0);
  });

  it(
    "reads a stored row as settings within the ranges or as not found with its problem",
    () => {
      const reasons = new Set<string>();
      let used = 0;
      fc.assert(
        fc.property(arbUsers, arbRawRow, (users, row) => {
          const db = new Database(":memory:");
          const storage = new SqliteStorage(db);
          try {
            const userId = userIdOf(users[0] as UserIdentity);
            const text =
              row.kind === "text"
                ? row.text
                : JSON.stringify(row.kind === "json" ? row.value : row.settings);
            // JSON.stringify gives undefined for a value such as undefined or a function.
            fc.pre(text !== undefined);
            db.prepare(
              "INSERT INTO user_settings (user_id, settings_json, schema_version, updated_at) VALUES (?, ?, ?, ?)",
            ).run(
              userId,
              text,
              row.kind === "version" ? row.version : STORED_SETTINGS_SCHEMA_VERSION,
              1,
            );

            const loaded = storage.loadSettings(userId);
            const expected = expectedReason(row);
            if (loaded.found) {
              expect(expected, "a row that must not be used was used").toBe("invalid-or-used");
              expect(isWithinSettingsRanges(loaded.settings)).toBe(true);
              used += 1;
            } else {
              expect(loaded.problem?.userId).toBe(userId);
              expect(loaded.problem?.kind).toBe("stored-settings-unreadable");
              const reason = loaded.problem?.reason;
              if (expected === "invalid-or-used") expect(reason).toBe("invalid-settings");
              else expect(reason).toBe(expected);
              reasons.add(reason as string);
            }
            // Another User's row is never read.
            for (const other of users.slice(1)) {
              expect(storage.loadSettings(userIdOf(other))).toStrictEqual({ found: false });
            }
          } finally {
            storage.close();
          }
        }),
      );
      expect(used).toBeGreaterThan(0);
      expect([...reasons].sort()).toEqual([
        "invalid-settings",
        "schema-version-mismatch",
        "unparsable-json",
      ]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "gives each Session through GET /api/session the settings its User stored last through PUT /api/settings",
    async () => {
      const seen: RouteSeen = {
        accepted: 0,
        tooLarge: 0,
        rejectedInvalid: 0,
        sharedUserSessions: 0,
        sessionsWithoutSettings: 0,
      };
      await fc.assert(fc.asyncProperty(arbRouteCase, (c) => runRouteCase(c, seen)));

      // The edge cases occurred, so the checks above were not vacuous.
      for (const [name, count] of Object.entries(seen)) expect(count, name).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
