# Rackwalk Technical Stack

This file records the technical choices that every Rackwalk spec design follows. It is the shared companion to `rackwalk-product.md`. A later design may add libraries, but it does not change the language, the repository shape, or the test tooling without updating this file.

## Stack

- **Language:** TypeScript end to end, ESM modules, Node.js on the backend and a TypeScript browser client (the client is designed in hall-view, not here).
- **Runtime:** Node.js current Active LTS (Node 26 line). The backend is built to JavaScript with `tsc` project references and runs the built output in production.
- **State_Sync transport:** WebSockets. The backend uses **Fastify 5** as the HTTP server with **`@fastify/websocket`** (built on **`ws` 8**) for the State_Sync socket. HTTP serves the hall data requests and, in later specs, sign-in, Operations, and administration.
- **Durable storage:** SQLite through **`better-sqlite3`** (synchronous, prebuilt binaries for the Node 26 ABI). The built-in `node:sqlite` module is the fallback once it leaves release-candidate status; code behind the `Storage` interface so the driver can change.
- **Schema validation and config:** **Zod 4**. One Zod schema per external document (Backend_Configuration, Layout_Definition, Topology_Definition). `z.toJSONSchema` generates the published "Rackwalk layout schema" and "Rackwalk topology schema". Config files are JSON (comments tolerated); values are validated and range-checked through the Zod schemas at startup.
- **Deterministic randomness:** **`pure-rand`** (the generator family that fast-check uses), seeded per Cloud_Connection, for the Simulated_Adapter. This makes the seed properties reproducible and keeps the simulation independent of `Math.random`.
- **Testing:** **Vitest 4** with **fast-check 4** for unit and property-based tests. Property tests run at least 100 iterations and are tagged with the design property they validate.
- **Lint and format:** **Biome 2** (single binary, fast, no dependency on the TypeScript compiler API). TypeScript itself (`tsc --noEmit`) is the type checker. `biome.json` turns on the rule `noUndeclaredDependencies`, which is off by default, at level `error`, and sets its `devDependencies` option to the globs `**/*.test.ts`, `**/test/**`, `**/bench/**`, `**/vitest.config.ts`, `**/vitest.*.config.ts`, `**/vitest.setup.ts`, and `**/vite.config.ts`. The rule checks each import against the closest `package.json`, so a dependency declared only in the root `package.json` does not count for files under `packages/`, and each package declares every package that its files import, including `vitest` and `fast-check` where it has tests. A file that matches none of the globs may import only from `dependencies`, so lint fails when production code imports a devDependency.

## Repository layout

An **npm workspace** with one package per concern:

```
rackwalk/
  package.json            # "private": true, "workspaces": ["packages/*"], root scripts
  package-lock.json       # committed; `npm ci` installs exactly what it records
  tsconfig.json           # solution file: "files": [] and a reference to every package
  tsconfig.base.json      # strict, erasableSyntaxOnly, noUncheckedIndexedAccess
  vitest.config.ts        # test.projects: every package under packages/
  biome.json              # Biome 2, with noUndeclaredDependencies on
  packages/
    contract/             # @rackwalk/contract  shared types, Zod schemas, wire messages,
                          #                     public Extension_Declaration types. No I/O.
    backend/              # @rackwalk/backend    Node service (Inventory_Service, Layout_Mapper,
                          #                     Health_Aggregator, State_Sync, adapters, storage),
                          #                     and the Compute_Extension module (Hosts and VMs).
    client/               # @rackwalk/client     browser app (designed in hall-view).
    extension-network/    # @rackwalk/extension-network  Network_Extension module.
    extension-generic/    # @rackwalk/extension-generic  Generic_Extension module.
```

The root `package.json` sets `"private": true` and `"workspaces": ["packages/*"]`, and the repository has no `pnpm-workspace.yaml`. `package-lock.json` is committed. A clean install uses `npm ci`, which installs exactly what the lockfile records and fails when the lockfile and a `package.json` disagree.

The workspace uses npm, not pnpm, because nothing here needs pnpm (user decision, 2026-11-25): npm ships with Node.js, while pnpm needs a separate install since [Node.js stopped bundling Corepack in v25](https://github.com/nodejs/node/blob/main/doc/contributing/distribution.md). `tsc -b` already builds the packages in dependency order, which npm workspaces do not do on their own, and Biome's [`noUndeclaredDependencies`](https://biomejs.dev/linter/rules/no-undeclared-dependencies/) rule catches a package that imports a dependency it does not declare, the main protection that pnpm's strict `node_modules` layout adds over npm's hoisting.

Each Extension is one package holding both its backend and its client parts, so network-topology and generic-resources plug in without changing the core:

```
extension-<name>/src/
  declaration.ts    # the Extension_Declaration as data
  health.ts         # the Health_Rule condition functions the declaration names
  simulation.ts     # the simulation-definition generator
  provider/aws.ts    provider/azure.ts   # one Provider_Support per Production_Adapter
  client/            # appearances and 2D presentation (consumed by hall-view / fallback-view)
```

The backend depends on `@rackwalk/contract` and on each enabled extension package; the contract package depends on nothing in the workspace. Extensions depend only on `@rackwalk/contract`. A package declares each of these dependencies by package name with the range `"*"`, for example `"@rackwalk/contract": "*"`. The local package's version satisfies `*`, so npm links the local package into `node_modules` instead of fetching it from the registry. npm does not support pnpm's `workspace:` protocol.

## Coding conventions

- Pure core: the Layout_Mapper, the Health_Aggregator, the State_Sync reducers, key derivation, and the structure/declaration validators are pure functions with no I/O, so their stated properties are testable directly with fast-check.
- Keys and ids are branded string types (`EntityKey`, `ComponentKey`, `LinkKey`, `DataHallId`); never bare `string`.
- Times are integer epoch milliseconds.
- Secrets never appear in logs, errors, or client responses; only the Secret_Reference name is logged.
- `type`-only imports for types; `strict` TypeScript with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`.

## Test and build commands (run once, no watch)

```
npm install          # or npm ci for a clean install of exactly what package-lock.json records
npm run build        # tsc -b at the root: every package, in project-reference order
npm run typecheck    # tsc --noEmit in each package, over its sources and its tests
npm test             # vitest run at the root: every package's tests (single execution, not watch mode)
npm run lint         # biome check
```

The root `package.json` scripts are `build` = `tsc -b`, `typecheck` = `npm run typecheck --workspaces --if-present` (`--if-present` skips a package without the script), `test` = `vitest run`, and `lint` = `biome check`. Each package's `typecheck` script is `tsc --noEmit -p tsconfig.typecheck.json`, and its `test` script is `vitest run`. The package's `tsconfig.typecheck.json` extends `tsconfig.base.json` with `composite` off and `noEmit` on, and includes `src/` with its `*.test.ts` files and, where the package has them, `test/` and `bench/`. The build checks `src/` without the test files, and Vitest runs tests without checking their types, so `typecheck` is the one step that checks the types of test code. Build before typecheck and test, because both use the build output of the workspace packages that a package imports.

Test files are placed by what they cover. A unit or property test of one source file sits next to that file in `src/`, named `<name>.test.ts` or `<name>.<topic>.property.test.ts`. A test that covers several modules, such as an integration or smoke test, goes in the package's `test/` folder. Every shared test helper, fixture, and fast-check arbitrary goes in `test/support/`. A file in `src/` that is not named `*.test.ts` never imports `vitest` or `fast-check`, because the build compiles every such file into `dist/` and a production install has no devDependencies. The `devDependencies` globs of `noUndeclaredDependencies` make `npm run lint` fail on such an import.

Run one package's tests with `npm run test --workspace=@rackwalk/backend`. Never start Vitest in watch mode, `tsc --watch`, or `node --watch` from an automated step; those are for a developer's own terminal.
