// Shared Vitest setup file. The root vitest.config.ts adds it to the project of every package
// under packages/, so a package needs no setup of its own.
import fc from "fast-check";

// rackwalk-tech.md: property tests run at least 100 iterations. A test may pass a larger
// `numRuns` to fc.assert, never a smaller one.
const MIN_PROPERTY_RUNS = 100;

fc.configureGlobal({ ...fc.readConfigureGlobal(), numRuns: MIN_PROPERTY_RUNS });
