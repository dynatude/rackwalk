// The Vitest configuration of the client benchmark (hall-view tasks.md, task 19.4; design.md,
// design choice 26). The backend's `bench:client` script runs it once with
// `vitest run --config vitest.client-bench.config.ts`, and the root's `bench:client` script runs
// that script. It includes only the `*.walk.ts` files under `bench/client/`, so neither `npm test`
// (the root `vitest.config.ts` includes `src/**/*.test.ts` and `test/**/*.test.ts`) nor
// `npm run bench` (`vitest.bench.config.ts` includes `bench/**/*.perf.ts`) runs it.
//
// The benchmark builds one Data_Hall at the scale target and walks it in a browser several times,
// which takes many minutes and a few GB, so the timeouts are long and it runs alone.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "@rackwalk/backend client bench",
    root: fileURLToPath(new URL(".", import.meta.url)),
    include: ["bench/client/**/*.walk.ts"],
    fileParallelism: false,
    testTimeout: 3 * 60 * 60_000,
    hookTimeout: 10 * 60_000,
    teardownTimeout: 60_000,
    reporters: ["verbose"],
  },
});
