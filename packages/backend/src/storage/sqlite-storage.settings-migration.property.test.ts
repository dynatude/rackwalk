// Feature: hall-polish, Property 27: Rackwalk_Settings round-trip and migration.
// For all Rackwalk_Settings within their ranges, storing the settings and reading them back gives
// equal settings, and a body or stored row that holds an unknown key or a value outside the ranges
// of Requirement 17, criterion 7 is rejected; for all stored Rackwalk_Settings of the earlier
// shape within their ranges, reading them gives the stored value of every earlier field and the
// default of every field of criterion 7.
//
// **Validates: Requirements 17.7, 17.11, 17.12, 17.13, 17.14**
//
// (hall-polish tasks.md, task 28.4; design.md, Property 27.) The property runs in the backend
// because it needs the `PUT /api/settings` route and the stored rows (tasks.md, Overview). Every
// case opens its own `SqliteStorage` over an in-memory SQLite database and closes it at the end.
//
// 1. Round trip and fill through the route (Req 17.7, 17.11, 17.12, 17.13). A User starts with no
//    stored row or with a row of the earlier shape written directly into `user_settings`, then
//    sends a sequence of `PUT /api/settings` bodies: settings within the ranges that leave out a
//    subset of the added fields (`arbPartialSettings`), and settings broken in one known way
//    (`arbInvalidSettings`). A valid body whose JSON fits the 16 KiB limit is a 204 and stores the
//    body with each left-out added field taken from the settings stored before, or the default
//    where none are stored; anything else is a 400 and changes nothing. After every request,
//    `GET /api/session` and `loadSettings` give exactly the expected settings, and the stored row
//    of an accepted body has the new shape, every field of `RackwalkSettings`, under
//    `STORED_SETTINGS_SCHEMA_VERSION` 1.
// 2. Migration (Req 17.12, 17.14). A stored row of the earlier shape (`arbStoredRow`) reads with
//    every earlier field as stored and every added field at the default that Requirement 17,
//    criterion 7 names, written out here rather than taken from `completeSettings`.
// 3. Rejected rows (Req 17.7, 17.11). A stored row that holds an unknown key or a value outside the
//    ranges, of the new shape or of the earlier shape with only the broken field added, reads as
//    not found with the reason `invalid-settings`.
//
// Choices where the property leaves the test a choice:
// - No `viewLayersOn` key `__proto__` is sent to the route, because Fastify's JSON body parser
//   rejects such a body with a 400 (the open finding of access-and-audit Property 15).
import {
  ACCESS_ROUTES,
  ADDED_SETTINGS_FIELDS,
  DEFAULT_SETTINGS,
  type RackwalkSettings,
} from "@rackwalk/contract";
import Database from "better-sqlite3";
import fc from "fast-check";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import {
  arbInvalidSettings,
  arbPartialSettings,
  arbStoredRow,
  EARLIER_SETTINGS_KEYS,
  type InvalidSettingsCase,
  isWithinSettingsRanges,
  SETTINGS_KEYS,
  type StoredRowOfEarlierShape,
} from "../../test/support/arb/settings.js";
import { createTestSessions, TEST_ISSUER } from "../../test/support/test-session.js";
import { registerAccessGate } from "../auth/gate.js";
import { registerSessionRoutes, SETTINGS_BODY_LIMIT_BYTES } from "../auth/session-routes.js";
import { type UserId, type UserIdentity, userIdOf } from "../auth/session-store.js";
import { SqliteStorage, STORED_SETTINGS_SCHEMA_VERSION } from "./sqlite-storage.js";

/** Each case stores up to 256 View_Layer entries a few times; `npm test` runs files in parallel. */
const TEST_TIMEOUT_MS = 120_000;

const PUBLIC_URL = "https://rackwalk.test.invalid";

/** The defaults of Requirement 17, criterion 7, written out. */
const CRITERION_7_DEFAULTS = Object.freeze({
  lookSensitivity: 1,
  invertedLook: false,
  fieldOfView: 60,
  sound: false,
  colorByMode: "none",
});

const INSERT_ROW =
  "INSERT INTO user_settings (user_id, settings_json, schema_version, updated_at) VALUES (?, ?, ?, ?)";
const SELECT_ROW = "SELECT settings_json, schema_version FROM user_settings WHERE user_id = ?";

function insertRow(db: Database.Database, userId: UserId, settingsJson: string): void {
  db.prepare(INSERT_ROW).run(userId, settingsJson, STORED_SETTINGS_SCHEMA_VERSION, 1);
}

/** The earlier-shape settings with each added field at the default of criterion 7. */
function migrated(settings: StoredRowOfEarlierShape["settings"]): RackwalkSettings {
  return { ...settings, ...CRITERION_7_DEFAULTS } as RackwalkSettings;
}

// ---------------------------------------------------------------------------------------------
// 1. Round trip and fill through the route
// ---------------------------------------------------------------------------------------------

type Body =
  | { readonly kind: "valid"; readonly value: Record<string, unknown> }
  | { readonly kind: "invalid"; readonly value: Record<string, unknown> };

interface RouteCase {
  readonly start: StoredRowOfEarlierShape | null;
  readonly bodies: readonly Body[];
}

const NO_PROTO = { excludeKeys: ["__proto__"] } as const;

const arbBody: fc.Arbitrary<Body> = fc.oneof(
  {
    arbitrary: arbPartialSettings(NO_PROTO).map((value): Body => ({ kind: "valid", value })),
    weight: 3,
  },
  {
    arbitrary: arbInvalidSettings
      .filter(({ value }) => !JSON.stringify(value).includes('"__proto__"'))
      .map(({ value }): Body => ({ kind: "invalid", value })),
    weight: 1,
  },
);

const arbRouteCase: fc.Arbitrary<RouteCase> = fc.record({
  start: fc.option(arbStoredRow(NO_PROTO), { nil: null }),
  bodies: fc.array(arbBody, { minLength: 1, maxLength: 5 }),
});

interface RouteSeen {
  accepted: number;
  rejectedInvalid: number;
  filledFromStored: number;
  filledFromDefault: number;
  migratedRowsRewritten: number;
}

async function runRouteCase(c: RouteCase, seen: RouteSeen): Promise<void> {
  const db = new Database(":memory:");
  const storage = new SqliteStorage(db);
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

    const identity: UserIdentity = {
      issuer: TEST_ISSUER,
      subject: "property-27",
      displayName: "Property 27",
    };
    const userId = userIdOf(identity);
    const { cookie } = tests.start("Member", { identity });

    /** The settings the User has stored, as every read must give them. */
    let expected: RackwalkSettings | null = null;
    let rowIsEarlierShape = false;
    if (c.start !== null) {
      insertRow(db, userId, c.start.settingsJson);
      expected = migrated(c.start.settings);
      rowIsEarlierShape = true;
    }

    const expectReads = async (): Promise<void> => {
      const response = await app.inject({
        method: "GET",
        url: ACCESS_ROUTES.session,
        headers: { cookie },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().settings, "GET /api/session").toStrictEqual(expected);
      expect(storage.loadSettings(userId), "loadSettings").toStrictEqual(
        expected === null ? { found: false } : { found: true, settings: expected },
      );
    };

    await expectReads();
    for (const body of c.bodies) {
      const payload = JSON.stringify(body.value);
      const response = await app.inject({
        method: "PUT",
        url: ACCESS_ROUTES.settings,
        headers: { cookie, origin: PUBLIC_URL, "content-type": "application/json" },
        payload,
      });
      const fits = Buffer.byteLength(payload, "utf8") <= SETTINGS_BODY_LIMIT_BYTES;
      if (body.kind === "invalid" || !fits) {
        expect(response.statusCode, `a ${body.kind} body of ${payload.length} characters`).toBe(
          400,
        );
        if (body.kind === "invalid") seen.rejectedInvalid += 1;
      } else {
        expect(response.statusCode, "settings within the ranges").toBe(204);
        const base = expected ?? DEFAULT_SETTINGS;
        const leftOut = ADDED_SETTINGS_FIELDS.filter((field) => !Object.hasOwn(body.value, field));
        if (leftOut.length > 0) {
          if (expected === null) seen.filledFromDefault += 1;
          else seen.filledFromStored += 1;
        }
        const next = { ...body.value } as Record<string, unknown>;
        for (const field of leftOut) next[field] = base[field];
        expect(isWithinSettingsRanges(next)).toBe(true);
        expected = next as unknown as RackwalkSettings;
        seen.accepted += 1;

        // The row now has the new shape, under the same schema version.
        const row = db
          .prepare<[string], { settings_json: string; schema_version: number }>(SELECT_ROW)
          .get(userId);
        expect(row?.schema_version).toBe(STORED_SETTINGS_SCHEMA_VERSION);
        const stored: unknown = JSON.parse(row?.settings_json ?? "null");
        expect(Object.keys(stored as object).sort()).toStrictEqual([...SETTINGS_KEYS]);
        expect(stored).toStrictEqual(expected);
        if (rowIsEarlierShape) seen.migratedRowsRewritten += 1;
        rowIsEarlierShape = false;
      }
      await expectReads();
    }
  } finally {
    await app.close();
    storage.close();
  }
}

// ---------------------------------------------------------------------------------------------
// 3. Rejected rows
// ---------------------------------------------------------------------------------------------

interface BadRowCase {
  readonly broken: InvalidSettingsCase;
  readonly earlierShape: boolean;
}

/** Rows that hold an unknown key or a value out of range, of the new or the earlier shape. */
const arbBadRow: fc.Arbitrary<BadRowCase> = fc.record({
  broken: arbInvalidSettings.filter(({ breakage }) => breakage.kind !== "missing"),
  earlierShape: fc.boolean(),
});

function badRowValue(c: BadRowCase): Record<string, unknown> {
  const value = { ...c.broken.value };
  if (c.earlierShape) {
    for (const field of ADDED_SETTINGS_FIELDS) {
      if (field !== c.broken.breakage.key) delete value[field];
    }
  }
  return value;
}

// ---------------------------------------------------------------------------------------------
// The properties
// ---------------------------------------------------------------------------------------------

describe("Feature: hall-polish, Property 27: Rackwalk_Settings round-trip and migration", () => {
  it(
    "stores each valid PUT /api/settings body with the left-out fields filled and reads it back equal",
    async () => {
      const seen: RouteSeen = {
        accepted: 0,
        rejectedInvalid: 0,
        filledFromStored: 0,
        filledFromDefault: 0,
        migratedRowsRewritten: 0,
      };
      await fc.assert(fc.asyncProperty(arbRouteCase, (c) => runRouteCase(c, seen)));

      // The edge cases occurred, so the checks above were not vacuous.
      for (const [name, count] of Object.entries(seen)) expect(count, name).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "reads a stored row of the earlier shape with every earlier field as stored and every added field at its default",
    () => {
      fc.assert(
        fc.property(arbStoredRow(), (row) => {
          const db = new Database(":memory:");
          const storage = new SqliteStorage(db);
          try {
            const userId = userIdOf({ issuer: TEST_ISSUER, subject: "earlier" });
            expect(Object.keys(JSON.parse(row.settingsJson)).sort()).toStrictEqual([
              ...EARLIER_SETTINGS_KEYS,
            ]);
            insertRow(db, userId, row.settingsJson);
            const loaded = storage.loadSettings(userId);
            if (!loaded.found) expect.fail(`not found: ${loaded.problem?.reason}`);
            for (const key of EARLIER_SETTINGS_KEYS) {
              expect(loaded.settings[key], key).toStrictEqual(row.settings[key]);
            }
            for (const [key, value] of Object.entries(CRITERION_7_DEFAULTS)) {
              expect(loaded.settings[key as keyof RackwalkSettings], key).toBe(value);
            }
            expect(loaded.settings).toStrictEqual(migrated(row.settings));
          } finally {
            storage.close();
          }
        }),
      );
    },
    TEST_TIMEOUT_MS,
  );

  it("rejects a stored row that holds an unknown key or a value out of range", () => {
    const shapes = new Set<boolean>();
    const brokenKeys = new Set<string>();
    fc.assert(
      fc.property(arbBadRow, (c) => {
        const db = new Database(":memory:");
        const storage = new SqliteStorage(db);
        try {
          const userId = userIdOf({ issuer: TEST_ISSUER, subject: "bad" });
          insertRow(db, userId, JSON.stringify(badRowValue(c)));
          const loaded = storage.loadSettings(userId);
          if (loaded.found) expect.fail("a broken row was used");
          expect(loaded.problem?.reason).toBe("invalid-settings");
          shapes.add(c.earlierShape);
          brokenKeys.add(c.broken.breakage.key);
        } finally {
          storage.close();
        }
      }),
      // Enough runs that each added field occurs among the broken keys.
      { numRuns: 300 },
    );
    expect(shapes.size).toBe(2);
    // The added fields, out of range, occurred among the broken keys.
    for (const field of ADDED_SETTINGS_FIELDS) expect(brokenKeys.has(field), field).toBe(true);
  });
});
