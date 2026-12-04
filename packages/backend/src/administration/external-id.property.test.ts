// Feature: keyless-connections, Property 5: ExternalId generated once.
// For any sequence of reads of the deployment's ExternalId, across any number of restarts over one
// SQLite file, the ExternalIdStore generates the value exactly once, from 32 random bytes as
// base64url (43 characters, which match the STS pattern `[\w+=,.@:\/-]*` and the length 2 to
// 1,224), and returns that same value at every later read.
//
// **Validates: Requirements 2.17**
//
// A run is a list of sessions over one new SQLite file. Each session opens the file (a restart),
// builds one or more ExternalIdStores over it, reads each store a number of times, and closes the
// file. The random bytes of every draw come from fast-check, and all stores of a run share one
// counting random source, so "generated once" is the count of its draws.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SqliteStorage } from "../storage/sqlite-storage.js";
import { EXTERNAL_ID_BYTES, EXTERNAL_ID_NAME, ExternalIdStore } from "./external-id.js";

const STS_EXTERNAL_ID = /^[\w+=,.@:/-]*$/;

const arbBytes = fc.uint8Array({ minLength: EXTERNAL_ID_BYTES, maxLength: EXTERNAL_ID_BYTES });

/** Sessions, each a list of stores, each the number of reads of that store. */
const arbSessions = fc.array(
  fc.array(fc.integer({ min: 1, max: 4 }), { minLength: 1, maxLength: 3 }),
  { minLength: 1, maxLength: 5 },
);

describe("Property 5: ExternalId generated once", () => {
  let dir: string;
  let runIndex = 0;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "rackwalk-external-id-prop-"));
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("generates the value once and returns it at every read across restarts", () => {
    fc.assert(
      fc.property(
        arbSessions,
        fc.array(arbBytes, { minLength: 1, maxLength: 4 }),
        fc.integer({ min: 0, max: 2_000_000_000_000 }),
        (sessions, draws, now) => {
          runIndex += 1;
          const file = join(dir, `run-${runIndex}.sqlite`);
          const sizes: number[] = [];
          const randomBytes = (size: number): Buffer => {
            const bytes = draws[sizes.length % draws.length] ?? new Uint8Array(size);
            sizes.push(size);
            return Buffer.from(bytes);
          };
          const clock = { now: () => now };
          const reads: string[] = [];

          for (const stores of sessions) {
            const storage = SqliteStorage.open(file);
            try {
              for (const readCount of stores) {
                const store = new ExternalIdStore({ storage, clock, randomBytes });
                for (let i = 0; i < readCount; i += 1) {
                  reads.push(store.get());
                }
              }
              expect(storage.loadDeploymentValue(EXTERNAL_ID_NAME)).toBe(reads[0]);
            } finally {
              storage.close();
            }
          }

          expect(sizes).toEqual([EXTERNAL_ID_BYTES]);
          const value = Buffer.from(draws[0] ?? []).toString("base64url");
          expect(value).toHaveLength(43);
          expect(value.length).toBeGreaterThanOrEqual(2);
          expect(value.length).toBeLessThanOrEqual(1_224);
          expect(value).toMatch(STS_EXTERNAL_ID);
          for (const read of reads) {
            expect(read).toBe(value);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
