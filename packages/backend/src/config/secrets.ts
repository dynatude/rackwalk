// Secret_Reference resolution (design.md, "ConfigLoader and Storage" and design choice 1;
// Req 1.17, 1.23, 1.24).
//
// A credential of a Cloud_Connection is given as a Secret_Reference: an `env` reference names an
// environment variable, and a `store` reference names a file in the configured secret store
// directory. The SecretResolver reads the value that a reference names and hands it back wrapped
// in a SecretValue, which prints as a redacted marker everywhere except through `reveal()`. A
// `saved` reference names an encrypted credential of a saved Cloud_Connection (administration
// design choice 2); this resolver answers it as unreadable, and the SavedSecretResolver, which
// wraps this one, resolves it.
//
// Rules:
// - Every call reads again. The resolver keeps no value between calls, and the environment record
//   is read at the time of the call, so a changed variable or file is picked up by the next call
//   (Req 1.24: the Inventory_Service reads each Secret_Reference again before each authentication
//   attempt of an Unavailable Cloud_Connection).
// - An `env` value is used exactly as the environment gives it, without trimming.
// - A `store` file is read as UTF-8. A leading byte order mark and every trailing line break
//   (`\n` or `\r`) are removed, because files written with `echo` or by Windows editors carry
//   them and no credential ends in a line break. Other whitespace is kept.
// - An empty value fails: an unset or empty variable, and a file that is empty after the removals
//   above. An empty credential can never authenticate, and reporting the Secret_Reference names
//   the misconfiguration, where an authentication error would hide it.
// - A `store` entry is a relative path inside the secret store directory. An absolute entry, an
//   entry that leaves the directory (such as `../x`), and an entry that names the directory
//   itself fail without reading anything. Symbolic links inside the directory are followed; the
//   directory is under the Administrator's control. A `store` reference fails when the
//   Backend_Configuration configures no secret store directory.
// - A failure is returned, never thrown. Its message names the Secret_Reference, by the variable
//   or the store entry, and holds no value: a read error contributes its error code (such as
//   `ENOENT`) only, never its message.
// - This module logs nothing.
import { readFile as fsReadFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { SecretReference } from "@rackwalk/contract";

/** The text that a SecretValue shows in place of its value. */
export const REDACTED = "[redacted]";

const inspectCustom = Symbol.for("nodejs.util.inspect.custom");

/**
 * A resolved credential value. `String()`, template literals, `JSON.stringify`, `util.inspect`,
 * and `console.log` show `[redacted]`; only `reveal()` returns the value. The value is held in a
 * private field, so it is no enumerable property and `structuredClone` does not copy it.
 */
export class SecretValue {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  /** The credential value. Call it only where the value is handed to a provider client. */
  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return REDACTED;
  }

  toJSON(): string {
    return REDACTED;
  }

  [inspectCustom](): string {
    return REDACTED;
  }
}

/**
 * A secret text that the Rackwalk_Backend holds but that no Secret_Reference names, such as an
 * ID token or a PKCE code verifier (access-and-audit design, "IdentityProviderClient"). Like
 * SecretValue, `String()`, template literals, `JSON.stringify`, `util.inspect`, and `console.log`
 * show `[redacted]`, and only `reveal()` returns the text, which a private field holds. It is a
 * class of its own, so a SecretText cannot be passed where a resolved credential is expected.
 */
export class SecretText {
  readonly #text: string;

  constructor(text: string) {
    this.#text = text;
  }

  /** The text. Call it only where the text is handed to the Identity_Provider or a provider. */
  reveal(): string {
    return this.#text;
  }

  toString(): string {
    return REDACTED;
  }

  toJSON(): string {
    return REDACTED;
  }

  [inspectCustom](): string {
    return REDACTED;
  }
}

/** Why a Secret_Reference could not be read. */
export type SecretFailureReason =
  | "env-unset"
  | "env-empty"
  | "store-not-configured"
  | "store-entry-invalid"
  | "store-unreadable"
  | "store-empty"
  | "saved-unreadable";

/**
 * A Secret_Reference that could not be read (Req 1.23). It names the reference and holds no
 * credential value, so it can go into a CloudConnectionError as it is.
 */
export interface SecretReferenceError {
  readonly reference: SecretReference;
  readonly reason: SecretFailureReason;
  /** The credential's setting name, where the failure comes from `resolveAll`. */
  readonly setting?: string;
  /** A human-readable description that names the reference and holds no value. */
  readonly message: string;
}

/** The result of resolving one Secret_Reference. */
export type SecretResolution =
  | { readonly ok: true; readonly value: SecretValue }
  | { readonly ok: false; readonly error: SecretReferenceError };

/** The result of resolving every credential of one Cloud_Connection. */
export type CredentialsResolution =
  | { readonly ok: true; readonly values: Readonly<Record<string, SecretValue>> }
  | { readonly ok: false; readonly errors: readonly SecretReferenceError[] };

/** Where the SecretResolver reads. Inject the sources in tests instead of the real process. */
export interface SecretSources {
  /** The environment; read at each call. Default `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** The secret store directory of the Backend_Configuration, where one is configured. */
  readonly storeDirectory?: string | undefined;
  /** Reads a file as UTF-8 text. Default `fs.promises.readFile(path, "utf8")`. */
  readonly readFile?: (path: string) => Promise<string>;
}

/**
 * Names a Secret_Reference for messages: by its variable, its store entry, or its saved handle,
 * never a value or a ciphertext.
 */
export function describeSecretReference(reference: SecretReference): string {
  if (reference.env !== undefined) {
    return `environment variable "${reference.env}"`;
  }
  if (reference.store !== undefined) {
    return `secret store entry "${reference.store}"`;
  }
  return `saved credential "${reference.saved}"`;
}

/** Reads the values that Secret_References name. Holds no value between calls. */
export class SecretResolver {
  readonly #env: Readonly<Record<string, string | undefined>>;
  readonly #storeDirectory: string | undefined;
  readonly #readFile: (path: string) => Promise<string>;

  constructor(sources: SecretSources = {}) {
    this.#env = sources.env ?? process.env;
    this.#storeDirectory =
      sources.storeDirectory === undefined ? undefined : resolve(sources.storeDirectory);
    this.#readFile = sources.readFile ?? ((path) => fsReadFile(path, "utf8"));
  }

  /**
   * Reads the value that one Secret_Reference names, again at every call. A `saved` reference is
   * unreadable here: only the SavedSecretResolver (administration design choice 2) holds the key
   * and the ciphertexts that resolve it.
   */
  async resolve(reference: SecretReference): Promise<SecretResolution> {
    if (reference.env !== undefined) {
      return this.#resolveEnv(reference, reference.env);
    }
    if (reference.store !== undefined) {
      return this.#resolveStore(reference, reference.store);
    }
    return failure(
      reference,
      "saved-unreadable",
      "cannot be read because no saved credentials are available",
    );
  }

  /**
   * Reads every credential of one Cloud_Connection by its setting name. Every failure is
   * returned, each with its setting name, so one record can name all unreadable references.
   * `label` starts each failure message, such as `Credential "key": ...`; the Inventory_Service
   * passes `Cloud_Sign_In credential` for the secrets among the Cloud_Sign_In settings.
   */
  async resolveAll(
    credentials: Readonly<Record<string, SecretReference>>,
    label = "Credential",
  ): Promise<CredentialsResolution> {
    return resolveCredentials((reference) => this.resolve(reference), credentials, label);
  }

  #resolveEnv(reference: SecretReference, name: string): SecretResolution {
    const value = this.#env[name];
    if (value === undefined) {
      return failure(reference, "env-unset", "is not set");
    }
    if (value === "") {
      return failure(reference, "env-empty", "is empty");
    }
    return { ok: true, value: new SecretValue(value) };
  }

  async #resolveStore(reference: SecretReference, entry: string): Promise<SecretResolution> {
    const directory = this.#storeDirectory;
    if (directory === undefined) {
      return failure(
        reference,
        "store-not-configured",
        "cannot be read because no secret store directory is configured",
      );
    }
    const path = storeEntryPath(directory, entry);
    if (path === undefined) {
      return failure(
        reference,
        "store-entry-invalid",
        "is not a relative path of a file inside the secret store directory",
      );
    }
    let text: string;
    try {
      text = await this.#readFile(path);
    } catch (cause) {
      const code = errorCode(cause);
      return failure(
        reference,
        "store-unreadable",
        code === undefined ? "cannot be read" : `cannot be read (${code})`,
      );
    }
    const value = text.replace(/^\uFEFF/, "").replace(/[\r\n]+$/, "");
    if (value === "") {
      return failure(reference, "store-empty", "is empty");
    }
    return { ok: true, value: new SecretValue(value) };
  }
}

/**
 * Resolves every credential of one Cloud_Connection by its setting name through `resolve`, as
 * `SecretResolver.resolveAll` does; the SavedSecretResolver uses it with its own `resolve`.
 */
export async function resolveCredentials(
  resolve: (reference: SecretReference) => Promise<SecretResolution>,
  credentials: Readonly<Record<string, SecretReference>>,
  label = "Credential",
): Promise<CredentialsResolution> {
  const values: Record<string, SecretValue> = {};
  const errors: SecretReferenceError[] = [];
  for (const [setting, reference] of Object.entries(credentials)) {
    const result = await resolve(reference);
    if (result.ok) {
      values[setting] = result.value;
    } else {
      errors.push({
        ...result.error,
        setting,
        message: `${label} "${setting}": ${result.error.message}`,
      });
    }
  }
  return errors.length === 0 ? { ok: true, values } : { ok: false, errors };
}

function failure(
  reference: SecretReference,
  reason: SecretFailureReason,
  text: string,
): SecretResolution {
  return {
    ok: false,
    error: {
      reference,
      reason,
      message: `The Secret_Reference to the ${describeSecretReference(reference)} ${text}.`,
    },
  };
}

/** The file of a store entry, or undefined where the entry does not name a file in the directory. */
function storeEntryPath(directory: string, entry: string): string | undefined {
  if (entry === "" || isAbsolute(entry)) {
    return undefined;
  }
  const path = resolve(directory, entry);
  const inside = relative(directory, path);
  if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    return undefined;
  }
  return path;
}

/** The code of a file system error, such as `ENOENT`; never its message, which names paths. */
function errorCode(cause: unknown): string | undefined {
  if (typeof cause === "object" && cause !== null && "code" in cause) {
    const { code } = cause;
    if (typeof code === "string" && /^E[A-Z0-9]+$/.test(code)) {
      return code;
    }
  }
  return undefined;
}
