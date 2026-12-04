// Preservation property test of the banner model (keyless-connections tasks.md, task 2; design.md,
// Property 2 and "Preservation Checking", test case 4; bugfix.md 3.9).
//
// Feature: keyless-connections, Property 2: Preservation - Inputs outside the bug condition
//
// **Validates: Requirements 3.9**
//
// For any Cloud_Connection_Status set without `noReader` and any estimated server time,
// `bannerModel` gives the same Stale_Indicators, refresh notices, and Unavailable_Banners as the
// unfixed client (F). Observation first: with `RACKWALK_RECORD_PRESERVATION=1` set, the test draws
// 100 inputs from a fixed seed, observes F, and writes the inputs and outputs to
// `test/support/preservation/banners.json`; without it, it replays the recorded inputs and expects
// the recorded outputs. The inputs are replayed from the file, so a change of the arbitraries
// below cannot change what is compared. The file is recorded on F once, before the fix starts.
import type {
  CloudConnectionStatus,
  ConnectionId,
  DataHallId,
  DataHallSummary,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fromDataHallListResponse } from "../state/data-hall-list.js";
import { bannerModel } from "./banners.js";

const GOLDEN_URL = new URL("../../test/support/preservation/banners.json", import.meta.url);
const SEED = 20_261_214;
const RUNS = 100;
const NOW = Date.UTC(2026, 11, 3, 9, 0, 0);
const CONNECTIONS = ["aws-prod", "azure-dev", "lab", "c11dfe5b-6ef4-4d46-bc2f-8b0324f20efa"];

/** The Node file functions that the test uses, loaded without Node types (as the other baselines). */
interface GoldenFs {
  readFile(url: URL, encoding: "utf8"): Promise<string>;
  writeFile(url: URL, text: string, encoding: "utf8"): Promise<void>;
  mkdir(url: URL, options: { recursive: true }): Promise<unknown>;
}

async function nodeFs(): Promise<GoldenFs> {
  const specifier = "node:fs/promises";
  return (await import(/* @vite-ignore */ specifier)) as GoldenFs;
}

/** The value of an environment variable, read without Node types. */
function environmentVariable(name: string): string | undefined {
  const proc: unknown = Reflect.get(globalThis, "process");
  if (typeof proc !== "object" || proc === null) return undefined;
  const env: unknown = Reflect.get(proc, "env");
  if (typeof env !== "object" || env === null) return undefined;
  const value: unknown = Reflect.get(env, name);
  return typeof value === "string" ? value : undefined;
}

const RECORDING = environmentVariable("RACKWALK_RECORD_PRESERVATION") === "1";

interface BannerCase {
  /** The Data_Hall list: a Cloud_Connection by index, its name, and a Region. */
  readonly halls: readonly {
    readonly connection: number;
    readonly name: string;
    readonly region: string;
  }[];
  /** The statuses that the client holds, by Cloud_Connection index. */
  readonly statuses: readonly {
    readonly connection: number;
    readonly status: CloudConnectionStatus;
  }[];
  /** The estimated server time, as an offset from NOW. */
  readonly serverOffset: number;
}

const statusArb: fc.Arbitrary<CloudConnectionStatus> = fc
  .record({
    lastSuccessfulRefresh: fc.option(fc.integer({ min: -400_000, max: 5_000 }), { nil: null }),
    refreshInterval: fc.constantFrom(5_000, 30_000, 60_000, 300_000),
    readRequestsFailing: fc.boolean(),
    unavailable: fc.boolean(),
    unavailableError: fc.constantFrom(
      "The provider rejected the authentication of the Cloud_Connection: denied",
      "The credentials of the Cloud_Connection could not be read",
    ),
    lastActivityRead: fc.option(fc.integer({ min: -400_000, max: 0 }), { nil: null }),
    activityIntervalSeconds: fc.constantFrom(0, 60, 300),
    withActivity: fc.boolean(),
  })
  .map(({ withActivity, lastActivityRead, activityIntervalSeconds, ...status }) => ({
    lastSuccessfulRefresh:
      status.lastSuccessfulRefresh === null ? null : NOW + status.lastSuccessfulRefresh,
    refreshInterval: status.refreshInterval,
    readRequestsFailing: status.readRequestsFailing,
    unavailable: status.unavailable,
    ...(status.unavailable ? { unavailableError: status.unavailableError } : {}),
    ...(withActivity
      ? {
          lastActivityRead: lastActivityRead === null ? null : NOW + lastActivityRead,
          activityIntervalSeconds,
        }
      : {}),
  }));

const connectionIndexArb = fc.integer({ min: 0, max: CONNECTIONS.length - 1 });

const bannerCaseArb: fc.Arbitrary<BannerCase> = fc.record({
  halls: fc.array(
    fc.record({
      connection: connectionIndexArb,
      name: fc.constantFrom("Lab", "Azure prod", "AWS prod", "lab"),
      region: fc.constantFrom("eu-west-1", "us-east-1", "westeurope", "r1"),
    }),
    { maxLength: 6 },
  ),
  statuses: fc.uniqueArray(fc.record({ connection: connectionIndexArb, status: statusArb }), {
    maxLength: 4,
    selector: (entry) => entry.connection,
  }),
  serverOffset: fc.integer({ min: -10_000, max: 1_000_000 }),
});

function connectionOf(index: number): ConnectionId {
  return (CONNECTIONS[index] ?? "missing") as ConnectionId;
}

function observe(input: BannerCase): unknown {
  const dataHalls: DataHallSummary[] = input.halls.map((hall) => ({
    id: `${connectionOf(hall.connection)}:${hall.region}` as DataHallId,
    regionName: hall.region,
    connectionId: connectionOf(hall.connection),
    connectionName: hall.name,
    health: "Healthy",
  }));
  const list = fromDataHallListResponse({ dataHalls, extensions: [] });
  const statuses = new Map(
    input.statuses.map((entry) => [connectionOf(entry.connection), entry.status] as const),
  );
  return JSON.parse(JSON.stringify(bannerModel(list, statuses, NOW + input.serverOffset)));
}

interface GoldenFile {
  readonly property: string;
  readonly seed: number;
  readonly cases: readonly { readonly input: BannerCase; readonly output: unknown }[];
}

describe("Feature: keyless-connections, Property 2: Preservation - the banner model", () => {
  it("gives F's banner model for every Cloud_Connection_Status set and estimated server time", async () => {
    const fs = await nodeFs();
    if (RECORDING) {
      const cases = fc
        .sample(bannerCaseArb, { seed: SEED, numRuns: RUNS })
        .map((input) => JSON.parse(JSON.stringify(input)) as BannerCase)
        .map((input) => ({ input, output: observe(input) }));
      const file: GoldenFile = {
        property:
          "For any Cloud_Connection_Status set without noReader and any estimated server time, bannerModel equals F's (criterion 3.9).",
        seed: SEED,
        cases,
      };
      await fs.mkdir(new URL(".", GOLDEN_URL), { recursive: true });
      await fs.writeFile(GOLDEN_URL, `${JSON.stringify(file, null, 2)}\n`, "utf8");
      return;
    }
    let text: string;
    try {
      text = await fs.readFile(GOLDEN_URL, "utf8");
    } catch (error) {
      throw new Error(
        `The golden file ${GOLDEN_URL.pathname} is missing; record it on the unfixed code with RACKWALK_RECORD_PRESERVATION=1 (${String(error)}).`,
      );
    }
    const file = JSON.parse(text) as GoldenFile;
    expect(file.cases.length).toBeGreaterThanOrEqual(RUNS);
    for (const [index, recorded] of file.cases.entries()) {
      expect(observe(recorded.input), `case ${index}: ${JSON.stringify(recorded.input)}`).toEqual(
        recorded.output,
      );
    }
  });
});
