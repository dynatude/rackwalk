// The Vitest configuration of the Requirement 7 benchmark (tasks.md, task 17.3). The backend's
// `bench` script runs it once with `vitest run --config vitest.bench.config.ts`, and the root's
// `bench` script runs that script. The root `vitest.config.ts` includes only `src/**/*.test.ts` and
// `test/**/*.test.ts`, so `npm test` never runs the benchmark, and this file includes only the
// `*.perf.ts` files under `bench/`.
//
// The benchmark builds one Data_Hall at the scale target, which takes minutes and holds a few GB,
// so the timeouts are long, and it runs alone: one file, no parallel files, and no other project.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "@rackwalk/backend bench",
    root: fileURLToPath(new URL(".", import.meta.url)),
    include: ["bench/**/*.perf.ts"],
    fileParallelism: false,
    testTimeout: 60 * 60_000,
    hookTimeout: 10 * 60_000,
    teardownTimeout: 60_000,
    reporters: ["verbose"],
  },
});
