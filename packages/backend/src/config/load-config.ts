// The ConfigLoader (design.md, "ConfigLoader and Storage", design choice 1; Req 1.19).
//
// `loadConfig` reads the Backend_Configuration from the file that the `--config` argument names, by
// default `rackwalk.config.json` in the working directory, removes the comments, parses the JSON,
// and hands it to `validateConfig`, which runs the contract schema and every startup check. The
// result is the loaded configuration or every startup fault found; nothing is thrown, so the entry
// point (task 16.4) writes one message (`startupFaultReport`) and exits with a non-zero code.
// The entry point itself calls `readConfigFile`, which stops before the checks, and hands the
// parsed JSON to `createBackend` (`backend.ts`), which runs `validateConfig` and so builds the
// Extension_Registry once.
//
// Comments are removed by `stripJsonComments` from `@rackwalk/contract` (`json-text.ts`, which
// explains the choice): it replaces each comment character by a space and keeps line breaks, so
// the positions in the text that `JSON.parse` reads are the positions in the file. Trailing commas
// stay an error.
//
// No message holds file content. `JSON.parse` messages quote the text around the error, which can
// be a credential written in the file, and often give no position, so a parse fault names the file
// and the line and column that `jsonErrorOffset` finds, and a read fault names the file and the
// error code only.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  type BackendConfig,
  type ExtensionModule,
  jsonErrorOffset,
  lineAndColumn,
  stripJsonComments,
} from "@rackwalk/contract";
import type { SecretResolver, SecretValue } from "./secrets.js";
import { type ConfigFault, type ConfigResult, validateConfig } from "./validate-config.js";

/** The file that the ConfigLoader reads where no `--config` argument is given. */
export const DEFAULT_CONFIG_FILE = "rackwalk.config.json";

const CONFIG_ARGUMENT = "--config";

// ---------------------------------------------------------------------------------------------
// The `--config` argument
// ---------------------------------------------------------------------------------------------

/**
 * The absolute path of the Backend_Configuration file: the path that `--config <path>` or
 * `--config=<path>` gives, resolved against `cwd`, else `rackwalk.config.json` in `cwd`. The last
 * `--config` argument counts. A `--config` without a path is a fault.
 *
 * @param argv The command-line arguments after the script, such as `process.argv.slice(2)`.
 */
export function configPathOf(
  argv: readonly string[],
  cwd: string,
):
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly fault: ConfigFault } {
  let given: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] as string;
    let value: string | undefined;
    if (argument === CONFIG_ARGUMENT) {
      value = argv[index + 1];
      index += 1;
    } else if (argument.startsWith(`${CONFIG_ARGUMENT}=`)) {
      value = argument.slice(CONFIG_ARGUMENT.length + 1);
    } else {
      continue;
    }
    if (value === undefined || value.trim() === "" || value.startsWith("--")) {
      return {
        ok: false,
        fault: {
          type: "config-argument",
          message: `The ${CONFIG_ARGUMENT} argument needs the path of the Backend_Configuration file, as in ${CONFIG_ARGUMENT} ${DEFAULT_CONFIG_FILE}`,
        },
      };
    }
    given = value;
  }
  return { ok: true, path: resolve(cwd, given ?? DEFAULT_CONFIG_FILE) };
}

// ---------------------------------------------------------------------------------------------
// Comments and JSON
// ---------------------------------------------------------------------------------------------

// `stripJsonComments`, `lineAndColumn`, and `jsonErrorOffset` live in `@rackwalk/contract`
// (`json-text.ts`), shared with the Layout_Definition and Topology_Definition parsers. They are
// re-exported here so that the ConfigLoader's existing importers keep working.
export { jsonErrorOffset, stripJsonComments };

function invalidJson(path: string, detail: string): ConfigFault {
  return {
    type: "config-file-invalid-json",
    message: `The Backend_Configuration file ${JSON.stringify(path)} is not valid JSON ${detail}`,
  };
}

/**
 * The parsed JSON of the file's text, comments tolerated, or a fault that names the file and the
 * place of the error and quotes none of the text.
 *
 * @param path The file, which the fault names.
 */
export function parseConfigText(
  text: string,
  path: string,
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly fault: ConfigFault } {
  const stripped = stripJsonComments(text);
  if (!stripped.ok) {
    const { line, column } = lineAndColumn(text, stripped.offset);
    return {
      ok: false,
      fault: invalidJson(path, `at line ${line}, column ${column}: the comment there does not end`),
    };
  }
  try {
    return { ok: true, value: JSON.parse(stripped.text) as unknown };
  } catch {
    // The parser's message is not used: it can quote the file, and it often gives no position.
    const offset = jsonErrorOffset(stripped.text);
    if (offset >= stripped.text.length) {
      return { ok: false, fault: invalidJson(path, "because it ends before the JSON value does") };
    }
    const { line, column } = lineAndColumn(stripped.text, offset);
    return { ok: false, fault: invalidJson(path, `at line ${line}, column ${column}`) };
  }
}

// ---------------------------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------------------------

const READ_ERRORS: Readonly<Record<string, string>> = {
  ENOENT: "does not exist",
  EACCES: "cannot be read: permission denied",
  EPERM: "cannot be read: permission denied",
  EISDIR: "is a directory, not a file",
};

function unreadable(path: string, error: unknown): ConfigFault {
  const code =
    typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
      ? error.code
      : undefined;
  const reason =
    code === undefined ? "cannot be read" : (READ_ERRORS[code] ?? `cannot be read (${code})`);
  return {
    type: "config-file-unreadable",
    message: `The Backend_Configuration file ${JSON.stringify(path)} ${reason}`,
  };
}

/** What `loadConfig` reads; every field has a default. */
export interface LoadConfigOptions {
  /** The command-line arguments after the script; `process.argv.slice(2)` by default. */
  readonly argv?: readonly string[];
  /** The directory against which the file's path resolves; `process.cwd()` by default. */
  readonly cwd?: string;
  /** The compiled Extension modules; `modules.ts` by default. Tests pass their own. */
  readonly modules?: readonly ExtensionModule[];
  /**
   * A test option that no Backend_Configuration can set: the checks accept a configuration without
   * `server.tls` and a `server.publicUrl` that does not use `https` (`validateConfig`).
   */
  readonly plainHttpForTests?: boolean;
}

/** The parsed JSON of the Backend_Configuration file, or the fault that keeps it from being read. */
export type ConfigFileResult =
  | {
      readonly ok: true;
      /** The absolute path of the file; the entry point resolves relative paths against its directory. */
      readonly path: string;
      /** The parsed JSON, comments removed, not yet checked (`validateConfig`). */
      readonly value: unknown;
    }
  | { readonly ok: false; readonly faults: readonly ConfigFault[] };

/**
 * Reads and parses the Backend_Configuration file that `--config` names, without checking its
 * content. The entry point hands the value to `createBackend`, which runs `validateConfig`.
 * Never throws for a missing, unreadable, or malformed file.
 */
export async function readConfigFile(
  options: Pick<LoadConfigOptions, "argv" | "cwd"> = {},
): Promise<ConfigFileResult> {
  const located = configPathOf(options.argv ?? process.argv.slice(2), options.cwd ?? process.cwd());
  if (!located.ok) {
    return { ok: false, faults: [located.fault] };
  }
  let text: string;
  try {
    text = await readFile(located.path, "utf8");
  } catch (error) {
    return { ok: false, faults: [unreadable(located.path, error)] };
  }
  const parsed = parseConfigText(text, located.path);
  if (!parsed.ok) {
    return { ok: false, faults: [parsed.fault] };
  }
  return { ok: true, path: located.path, value: parsed.value };
}

/**
 * Reads, parses, and checks the Backend_Configuration (Req 1.19): the loaded configuration, or
 * every startup fault found. Never throws for a missing, unreadable, or malformed file.
 */
export async function loadConfig(options: LoadConfigOptions = {}): Promise<ConfigResult> {
  const read = await readConfigFile(options);
  if (!read.ok) {
    return read;
  }
  return validateConfig(read.value, options.modules, {
    plainHttpForTests: options.plainHttpForTests === true,
  });
}

// ---------------------------------------------------------------------------------------------
// The Rackwalk_Entra_App credential (keyless-connections design choices 4 and 17)
// ---------------------------------------------------------------------------------------------

/**
 * The Rackwalk_Entra_App with its credential resolved at startup: a certificate (a PEM holding
 * the certificate and its private key) or a client secret, each a SecretValue that prints
 * `[redacted]`.
 */
export interface ResolvedEntraApp {
  readonly clientId: string;
  readonly credential:
    | { readonly kind: "certificate"; readonly pem: SecretValue }
    | { readonly kind: "client-secret"; readonly secret: SecretValue };
}

/** The result of `resolveEntraApp`. */
export type EntraAppResolution =
  | {
      readonly ok: true;
      /** `undefined` where the Backend_Configuration names no Rackwalk_Entra_App. */
      readonly entraApp: ResolvedEntraApp | undefined;
    }
  | { readonly ok: false; readonly fault: ConfigFault };

/**
 * Reads the credential of the Rackwalk_Entra_App through its Secret_Reference (keyless-connections
 * design choice 4; Req 2.20, 3.14). A configuration without `connectionKinds.azure.entraApp` gives
 * `undefined`. A plain-text value gives the `plain-text-credential` fault with the setting name
 * (`validateConfig` finds it first on a file it checks); an unreadable Secret_Reference gives the
 * `entra-app-credential-unreadable` fault, which names the reference and holds no value.
 */
export async function resolveEntraApp(
  config: Pick<BackendConfig, "connectionKinds">,
  secrets: Pick<SecretResolver, "resolve">,
): Promise<EntraAppResolution> {
  const app = config.connectionKinds?.azure?.entraApp;
  if (app === undefined) {
    return { ok: true, entraApp: undefined };
  }
  const [name, kind, given] =
    app.certificate !== undefined
      ? (["certificate", "certificate", app.certificate] as const)
      : (["clientSecret", "client-secret", app.clientSecret] as const);
  const path = ["connectionKinds", "azure", "entraApp", name];
  const setting = path.join(".");
  const label =
    kind === "certificate"
      ? "the certificate of the Rackwalk_Entra_App"
      : "the client secret of the Rackwalk_Entra_App";
  const reference = given?.secretRef;
  if (reference === undefined) {
    return {
      ok: false,
      fault: {
        type: "plain-text-credential",
        setting,
        path,
        message:
          `The setting ${setting} gives ${label} as plain text; give it as a Secret_Reference, ` +
          '{ "secretRef": { "env": "NAME" } } or { "secretRef": { "store": "entry" } }',
      },
    };
  }
  const resolved = await secrets.resolve(reference);
  if (!resolved.ok) {
    return {
      ok: false,
      fault: {
        type: "entra-app-credential-unreadable",
        setting,
        path,
        // The SecretReferenceError message names the Secret_Reference, never a value.
        message: `${label.charAt(0).toUpperCase()}${label.slice(1)} of ${setting} cannot be read: ${resolved.error.message}`,
      },
    };
  }
  const credential =
    kind === "certificate"
      ? ({ kind, pem: resolved.value } as const)
      : ({ kind, secret: resolved.value } as const);
  return { ok: true, entraApp: { clientId: app.clientId, credential } };
}
