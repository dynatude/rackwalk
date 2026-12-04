// A no-fuss launcher of a simulated Rackwalk for a developer's own machine. From the repository
// root, `npm run start:simulated` builds the workspace and the client and runs this file; then open
// http://localhost:8081/. `--port <n>` picks another port.
//
// It starts the built backend with two simulated Cloud_Connections, over plain HTTP, and signs
// every browser that opens it in as an Administrator, without a password. It needs no TLS
// certificate, no Identity_Provider, no client secret, and no environment variable. Two options
// of `createBackend` that no Backend_Configuration can set make this possible:
// `plainHttpForTests`, and `identityProvider` with the LocalSignIn below in place of the
// OpenID Connect client.
//
// Safety. This file lives outside `src/`, so the build never puts it into `dist/`, and a deployed
// backend cannot be signed into this way. It listens on 127.0.0.1 only: anyone who can reach the
// port is an Administrator, so never expose it to a network.
//
// Node runs this file as it is, by stripping its types (Node 22.18 or later). It therefore imports
// the compiled modules from `../dist/` and uses type-only imports for types. The typecheck covers
// it through `tsconfig.typecheck.json`, so a change of the backend's interfaces shows there.
//
// State. The SQLite file `var/simulated.sqlite` keeps the Layouts across runs, and the Audit_Log
// goes to `var/simulated-audit.jsonl` (`packages/backend/var/` is git-ignored). The fixed seeds
// give the same halls on every run; delete the SQLite file to start from an empty Layout.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_ADAPTER_CONSTRUCTORS,
  DEFAULT_CLOUD_SIGN_IN_FLOWS,
} from "../dist/adapters/factory.js";
import { SYSTEM_CLOCK } from "../dist/adapters/runtime.js";
import type {
  BeginSignInInput,
  CompleteSignInInput,
  IdentityProviderClient,
  SignInCompletion,
  SignInStart,
} from "../dist/auth/identity-provider.js";
import { createBackend } from "../dist/backend.js";
import { SecretText } from "../dist/config/secrets.js";
import { startupFaultReport } from "../dist/config/validate-config.js";
import { EXTENSION_MODULES } from "../dist/extensions/modules.js";

/** The port when `--port` gives none. */
const DEFAULT_PORT = 8081;

/** The issuer of the local Administrator; a placeholder that nothing contacts. */
const LOCAL_ISSUER = "https://local-sign-in.rackwalk.invalid";

/** The Identity_Provider group that `roleGroups` maps to the Administrator Role. */
const ADMINISTRATOR_GROUP = "rackwalk-admins";

/** `packages/backend/`, against which the relative paths of the configuration resolve. */
const BACKEND_DIRECTORY = fileURLToPath(new URL("..", import.meta.url));

/** How long the process may stay alive after a completed stop, as in `main.ts`. */
const EXIT_GRACE_MS = 2_000;

/**
 * Signs every sign-in in as the local Administrator at once: the authorization URL is the
 * backend's own callback with a code and the `state`, so the browser never leaves the backend.
 */
class LocalSignIn implements IdentityProviderClient {
  async beginSignIn(input: BeginSignInInput): Promise<SignInStart> {
    const state = randomBytes(16).toString("base64url");
    const callback = new URL(input.redirectUri);
    callback.searchParams.set("code", "local");
    callback.searchParams.set("state", state);
    return {
      outcome: "redirect",
      authorizationUrl: callback.href,
      pending: {
        state,
        nonce: randomBytes(16).toString("base64url"),
        codeVerifier: new SecretText(randomBytes(32).toString("base64url")),
        redirectUri: input.redirectUri,
        returnTo: input.returnTo,
        createdAt: input.now,
      },
    };
  }

  async completeSignIn(input: CompleteSignInInput): Promise<SignInCompletion> {
    if (input.callbackUrl.searchParams.get("state") !== input.pending.state) {
      return { outcome: "failed", reason: "The local sign-in did not match. Open the page again." };
    }
    return {
      outcome: "ok",
      identity: {
        issuer: LOCAL_ISSUER,
        subject: "local-administrator",
        displayName: "Local Administrator",
      },
      groups: [ADMINISTRATOR_GROUP],
      idToken: new SecretText("local"),
    };
  }

  async endSessionUrl(): Promise<string | undefined> {
    return undefined;
  }
}

/** The port that `--port <n>` names, else the default; exits on an invalid value. */
function portOf(argv: readonly string[]): number {
  const index = argv.indexOf("--port");
  if (index === -1) return DEFAULT_PORT;
  const port = Number(argv[index + 1]);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    process.stderr.write("--port takes a whole number from 1 to 65,535.\n");
    process.exit(1);
  }
  return port;
}

/** The Backend_Configuration of the simulated deployment; the seeds and counts of the example. */
function simulatedConfig(port: number): unknown {
  return {
    server: {
      host: "127.0.0.1",
      port,
      // `localhost`, not 127.0.0.1: browsers accept the `Secure` Session cookie over plain HTTP
      // on localhost. Open exactly this origin, which the access gate checks.
      publicUrl: `http://localhost:${port}`,
      clientAssetsDir: "../client/dist/app",
    },
    storage: { sqlitePath: "var/simulated.sqlite" },
    refreshIntervalSeconds: 30,
    access: {
      // Required by the startup checks; LocalSignIn replaces the client, so nothing contacts the
      // issuer and the client secret is never resolved.
      identityProvider: {
        issuer: LOCAL_ISSUER,
        clientId: "rackwalk-local",
        clientSecret: { secretRef: { env: "RACKWALK_LOCAL_SIGN_IN_UNUSED" } },
      },
      roleGroups: { Member: ["rackwalk-users"], Administrator: [ADMINISTRATOR_GROUP] },
    },
    audit: { output: { file: "var/simulated-audit.jsonl" } },
    cloudConnections: [
      {
        // Exposes its Hosts: Host_Racks and VM_Racks, with migrations between Hosts.
        id: "sim-private",
        name: "Simulated private cloud",
        adapterType: "simulated",
        simulated: {
          seed: 1001,
          hideHosts: false,
          regionCount: 1,
          availabilityZonesPerRegion: 2,
          hostsPerAvailabilityZone: 8,
          vmsPerAvailabilityZone: 60,
          migrationRate: 3,
          faultRate: 2,
          faultDurationSeconds: 120,
        },
      },
      {
        // Like AWS or Azure: VM_Racks only, two Regions.
        id: "sim-public",
        name: "Simulated public cloud",
        adapterType: "simulated",
        simulated: {
          seed: 2002,
          hideHosts: true,
          regionCount: 2,
          availabilityZonesPerRegion: 2,
          hostsPerAvailabilityZone: 4,
          vmsPerAvailabilityZone: 50,
          migrationRate: 0,
          faultRate: 1,
          faultDurationSeconds: 180,
        },
      },
    ],
  };
}

async function main(): Promise<void> {
  const port = portOf(process.argv.slice(2));
  const created = await createBackend(simulatedConfig(port), EXTENSION_MODULES, SYSTEM_CLOCK, {
    baseDirectory: BACKEND_DIRECTORY,
    logLevel: "warn",
    adapterConstructors: DEFAULT_ADAPTER_CONSTRUCTORS,
    cloudSignInFlows: DEFAULT_CLOUD_SIGN_IN_FLOWS,
    plainHttpForTests: true,
    identityProvider: new LocalSignIn(),
  });
  if (!created.ok) {
    process.stderr.write(`${startupFaultReport(created.faults)}\n`);
    process.exitCode = 1;
    return;
  }
  const backend = created.backend;

  let stopping = false;
  const onSignal = (): void => {
    if (stopping) return;
    stopping = true;
    process.stdout.write("Stopping the simulated Rackwalk.\n");
    backend
      .stop()
      .catch(() => {
        process.exitCode = 1;
      })
      .finally(() => {
        setTimeout(() => process.exit(), EXIT_GRACE_MS).unref();
      });
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  await backend.start();
  if (!existsSync(new URL("../../client/dist/app/index.html", import.meta.url))) {
    process.stdout.write(
      "The client is not built: run `npm run build --workspace=@rackwalk/client`, or start with `npm run start:simulated` from the repository root.\n",
    );
  }
  process.stdout.write(
    [
      `Simulated Rackwalk: open http://localhost:${port}/`,
      "You are signed in as Local Administrator. Pick a hall in the Hall_Selector. Ctrl+C stops it.",
      "",
    ].join("\n"),
  );
}

main().catch((error: unknown) => {
  process.stderr.write(
    `The simulated Rackwalk stopped: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
