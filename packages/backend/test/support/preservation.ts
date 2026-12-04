// The recorded golden data of the keyless-connections preservation test (keyless-connections
// tasks.md, task 2 and Overview, "Preservation golden data is recorded once"; design.md,
// "Preservation Checking").
//
// `checkGolden` runs one property of Property 2 against its golden file in `preservation/`:
// - With `RACKWALK_RECORD_PRESERVATION=1` set, it draws the inputs from the arbitrary with the fixed
//   seed (`fc.sample`), observes the unfixed backend (F) on each input, and writes the inputs and the
//   observed outputs to `preservation/<name>.json`.
// - Without it, it reads the inputs from that file, observes the backend on each of them again,
//   and expects each output to equal the recorded one. A missing file fails.
// The inputs are replayed from the file, not drawn again, so a later change of a shared arbitrary
// cannot change what is compared. Every input and output is plain JSON: an input goes through a
// JSON round trip before it is observed when recording too, so both runs observe the same value,
// and an output is compared after the same round trip, so an absent field and an `undefined` one
// count as the same.
//
// The files are recorded on F once, before the fix starts, and no later task records them again.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { expect } from "vitest";

/** Whether this run records the golden data instead of comparing with it. */
export const RECORDING_PRESERVATION = process.env["RACKWALK_RECORD_PRESERVATION"] === "1";

/** The folder of the golden files. */
export const PRESERVATION_DIRECTORY = fileURLToPath(new URL("./preservation/", import.meta.url));

/** The fewest inputs of every property (tasks.md, Overview: at least 100 runs). */
export const PRESERVATION_RUNS = 100;

/** One recorded input with the output that F gave for it. */
export interface GoldenCase {
  readonly input: unknown;
  readonly output: unknown;
}

/** The contents of one golden file. */
export interface GoldenFile {
  readonly property: string;
  readonly seed: number;
  readonly cases: readonly GoldenCase[];
}

/** The value after a JSON round trip: no `undefined` field, no class instance. */
export function asJson<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

export interface GoldenOptions<I> {
  /** The file name, without `.json`. */
  readonly name: string;
  /** What the property states, written to the file for its reader. */
  readonly property: string;
  readonly seed: number;
  readonly arbitrary: fc.Arbitrary<I>;
  /** The number of inputs; `PRESERVATION_RUNS` by default. */
  readonly numRuns?: number;
  /** Observes the backend on one input, in order; the inputs share state where a test needs it. */
  readonly observe: (input: I, index: number) => unknown;
}

function pathOf(name: string): string {
  return `${PRESERVATION_DIRECTORY}${name}.json`;
}

/** Records or compares one property of Property 2 (file header). */
export async function checkGolden<I>(options: GoldenOptions<I>): Promise<void> {
  const path = pathOf(options.name);
  if (RECORDING_PRESERVATION) {
    const numRuns = options.numRuns ?? PRESERVATION_RUNS;
    const inputs = fc
      .sample(options.arbitrary, { seed: options.seed, numRuns })
      .map((input) => asJson(input));
    const cases: GoldenCase[] = [];
    for (const [index, input] of inputs.entries()) {
      cases.push({ input, output: asJson(await options.observe(input, index)) });
    }
    const file: GoldenFile = { property: options.property, seed: options.seed, cases };
    mkdirSync(PRESERVATION_DIRECTORY, { recursive: true });
    writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`, "utf8");
    return;
  }
  if (!existsSync(path)) {
    throw new Error(
      `The golden file ${path} is missing; record it on the unfixed code with RACKWALK_RECORD_PRESERVATION=1.`,
    );
  }
  const file = JSON.parse(readFileSync(path, "utf8")) as GoldenFile;
  expect(file.cases.length).toBeGreaterThanOrEqual(PRESERVATION_RUNS);
  for (const [index, recorded] of file.cases.entries()) {
    const output = asJson(await options.observe(recorded.input as I, index));
    expect(output, `${options.name}, case ${index}: ${JSON.stringify(recorded.input)}`).toEqual(
      recorded.output,
    );
  }
}
