import { existsSync, readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Every directory under packages/ that holds a package.json is one Vitest project, named after
// the package. Every project runs the shared setup file, which sets the fast-check defaults.
const workspaceRoot = fileURLToPath(new URL(".", import.meta.url));
const packagesDir = join(workspaceRoot, "packages");
const sharedSetupFile = join(workspaceRoot, "vitest.setup.ts");

// Tests live in src/ (co-located unit tests) and test/. Nothing under dist/ or bench/ matches,
// so `npm test` never runs built output or the benchmark.
const testFiles = ["src/**/*.test.ts", "test/**/*.test.ts"];

interface WorkspacePackage {
  readonly name: string;
  readonly root: string;
}

function packageName(root: string, fallback: string): string {
  const manifest: unknown = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  if (typeof manifest === "object" && manifest !== null && "name" in manifest) {
    const { name } = manifest;
    if (typeof name === "string" && name !== "") {
      return name;
    }
  }
  return fallback;
}

function workspacePackages(): WorkspacePackage[] {
  if (!existsSync(packagesDir)) {
    return [];
  }
  return readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ dir: entry.name, root: join(packagesDir, entry.name) }))
    .filter(({ root }) => existsSync(join(root, "package.json")))
    .map(({ dir, root }) => ({ name: packageName(root, dir), root }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function isInside(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel === "" || (!isAbsolute(rel) && rel.split(sep)[0] !== "..");
}

const allPackages = workspacePackages();

// Per-test timeout of the backend project. Its property tests run at least 100 iterations and
// some of them take close to Vitest's default 5000 ms under the load of the full suite, although
// they pass in 1 to 2 seconds alone. The tests that start a server or spawn `dist/main.js` take
// about 15 seconds to start on a cold run from a network share, where modules load slowly, so the
// backend project allows 60 seconds per test.
const backendPackageName = "@rackwalk/backend";
const backendTestTimeoutMs = 60_000;

// `npm run test --workspace=<name>` runs `vitest run` in the package directory, and Vitest finds
// this file by walking up from there. In that case only that package's project runs; from the
// workspace root, every package's project runs.
const currentPackages = allPackages.filter((pkg) => isInside(pkg.root, process.cwd()));
const selectedPackages = currentPackages.length > 0 ? currentPackages : allPackages;

export default defineConfig({
  test: {
    projects: selectedPackages.map((pkg) => ({
      test: {
        name: pkg.name,
        root: pkg.root,
        include: testFiles,
        setupFiles: [sharedSetupFile],
        ...(pkg.name === backendPackageName ? { testTimeout: backendTestTimeoutMs } : {}),
      },
    })),
  },
});
