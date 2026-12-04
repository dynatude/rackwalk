// The process entry point of the Rackwalk_Backend (`node dist/main.js [--config <file>]`;
// Req 1.1, 1.19, 2.1, 3.19, 9.1). It reads the Backend_Configuration file that `--config` names
// (default `rackwalk.config.json` in the working directory) and starts the backend that
// `createBackend` wires, with the compiled Extension modules of `modules.ts` and the system clock.
// Relative paths in the file resolve against the file's directory (`backend.ts`, "Paths").
//
// Startup faults (Req 1.19). Where the file cannot be read or any check fails, the process writes
// one message to stderr (`startupFaultReport`, which holds no credential value), nothing to
// stdout, and exits with code 1 before it accepts any connection. A failure to listen, such as a
// port in use, is reported the same way with the address and the error code.
//
// Shutdown. The first SIGINT or SIGTERM stops the backend: the refresh timers, the Change_Event
// subscriptions, the sockets and the server, and the storage, in that order. The process then
// exits on its own with code 0, or 1 where a step of the stop failed. Each handler is registered
// once: a second SIGINT or SIGTERM while the stop runs gets the default action and ends the
// process at once. Should anything keep the process alive after the stop, an unref'd timer exits
// it after `EXIT_GRACE_MS`.
//
// Logging. The server logs at `info`: one line per request with the method and path only, and the
// problems of the components as warnings (`create-server.ts`, "Logging").
import { dirname } from "node:path";
import { DEFAULT_ADAPTER_CONSTRUCTORS, DEFAULT_CLOUD_SIGN_IN_FLOWS } from "./adapters/factory.js";
import {
  entraAppProductionAdapters,
  PRODUCTION_ADAPTER_CONSTRUCTORS,
  PRODUCTION_CLOUD_SIGN_IN_FLOWS,
} from "./adapters/production-adapters.js";
import { SYSTEM_CLOCK } from "./adapters/runtime.js";
import { createBackend } from "./backend.js";
import { readConfigFile } from "./config/load-config.js";
import { startupFaultReport } from "./config/validate-config.js";
import { EXTENSION_MODULES } from "./extensions/modules.js";

/** How long the process may stay alive after a completed stop before it is ended. */
const EXIT_GRACE_MS = 2_000;

function writeError(text: string): void {
  process.stderr.write(`${text}\n`);
}

/** A secret-free description of an unexpected error: its code or name, never its message. */
function describe(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" && /^[A-Z][A-Z0-9_]*$/.test(code) ? code : error.name;
  }
  return "a non-error value";
}

async function main(): Promise<void> {
  const file = await readConfigFile({ argv: process.argv.slice(2), cwd: process.cwd() });
  if (!file.ok) {
    writeError(startupFaultReport(file.faults));
    process.exitCode = 1;
    return;
  }
  const created = await createBackend(file.value, EXTENSION_MODULES, SYSTEM_CLOCK, {
    baseDirectory: dirname(file.path),
    logLevel: "info",
    // The Production_Adapters beside the Simulated_Adapter, so a Backend_Configuration or a saved
    // Cloud_Connection can name `aws` and `azure` (administration Req 2.1).
    adapterConstructors: { ...DEFAULT_ADAPTER_CONSTRUCTORS, ...PRODUCTION_ADAPTER_CONSTRUCTORS },
    cloudSignInFlows: { ...DEFAULT_CLOUD_SIGN_IN_FLOWS, ...PRODUCTION_CLOUD_SIGN_IN_FLOWS },
    // Where the Backend_Configuration names the Rackwalk_Entra_App, Azure reads and signs in
    // through it (keyless-connections design choices 12 and 13).
    entraAppAdapters: entraAppProductionAdapters,
  });
  if (!created.ok) {
    writeError(startupFaultReport(created.faults));
    process.exitCode = 1;
    return;
  }
  const backend = created.backend;

  let stopping = false;
  const onSignal = (signal: NodeJS.Signals): void => {
    if (stopping) {
      return;
    }
    stopping = true;
    backend.server.log.info({ signal }, "Stopping the Rackwalk_Backend.");
    backend
      .stop()
      .catch((error: unknown) => {
        writeError(`The Rackwalk_Backend did not stop cleanly (${describe(error)}).`);
        process.exitCode = 1;
      })
      .finally(() => {
        // Fires only where something still holds the event loop after the stop.
        setTimeout(() => process.exit(), EXIT_GRACE_MS).unref();
      });
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    await backend.start();
  } catch (error) {
    writeError(
      startupFaultReport([
        {
          message:
            error instanceof Error && error.name === "ListenError"
              ? error.message
              : `The Rackwalk_Backend could not start (${describe(error)})`,
        },
      ]),
    );
    process.exitCode = 1;
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    await backend.stop().catch(() => undefined);
  }
}

main().catch((error: unknown) => {
  writeError(`The Rackwalk_Backend stopped because of an unexpected error (${describe(error)}).`);
  process.exitCode = 1;
});
