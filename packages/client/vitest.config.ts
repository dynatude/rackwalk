// `npm run test --workspace=@rackwalk/client` runs `vitest run` in this directory, where Vitest
// would otherwise take vite.config.ts, the build and development configuration, and skip the
// root vitest.config.ts with its shared setup file. This file hands the run to the root
// configuration, which selects the client's project because the working directory lies inside
// this package. From the workspace root, the root configuration defines every project inline and
// does not read this file, so the client runs there as one project.
export { default } from "../../vitest.config.ts";
