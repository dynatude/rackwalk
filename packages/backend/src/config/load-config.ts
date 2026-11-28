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
// Comments are removed by `stripJsonComments` below rather than by a dependency such as
// `jsonc-parser`: the file needs `//` and `/* */` comments only, and a scanner that tracks string
// literals and escapes covers that in a few dozen lines with no new package to install and audit.
// It replaces each comment character by a space and keeps line breaks, so the positions in the
// text that `JSON.parse` reads are the positions in the file. Trailing commas stay an error.
//
// No message holds file content. `JSON.parse` messages quote the text around the error, which can
// be a credential written in the file, and often give no position, so a parse fault names the file
// and the line and column that `jsonErrorOffset` finds, and a read fault names the file and the
// error code only.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { ExtensionModule } from "@rackwalk/contract";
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

/**
 * The text with every `//` line comment and `/* *\/` block comment replaced by spaces, line breaks
 * kept, and a leading byte order mark removed (as a space). Comment markers inside string literals
 * are text. A block comment that does not end is a fault at its start, given as an offset.
 */
export function stripJsonComments(
  text: string,
): { readonly ok: true; readonly text: string } | { readonly ok: false; readonly offset: number } {
  const out: string[] = [];
  const blank = (char: string) => (char === "\n" || char === "\r" ? char : " ");
  let index = 0;
  if (text.charCodeAt(0) === 0xfeff) {
    out.push(" ");
    index = 1;
  }
  let inString = false;
  while (index < text.length) {
    const char = text[index] as string;
    if (inString) {
      out.push(char);
      if (char === "\\" && index + 1 < text.length) {
        out.push(text[index + 1] as string);
        index += 2;
        continue;
      }
      if (char === '"') {
        inString = false;
      }
      index += 1;
      continue;
    }
    const next = text[index + 1];
    if (char === "/" && next === "/") {
      while (index < text.length && text[index] !== "\n" && text[index] !== "\r") {
        out.push(" ");
        index += 1;
      }
      continue;
    }
    if (char === "/" && next === "*") {
      const end = text.indexOf("*/", index + 2);
      if (end === -1) {
        return { ok: false, offset: index };
      }
      for (let at = index; at < end + 2; at += 1) {
        out.push(blank(text[at] as string));
      }
      index = end + 2;
      continue;
    }
    if (char === '"') {
      inString = true;
    }
    out.push(char);
    index += 1;
  }
  return { ok: true, text: out.join("") };
}

/** The line and column, both from 1, of an offset in the text. */
function lineAndColumn(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let at = 0; at < offset && at < text.length; at += 1) {
    const char = text[at];
    if (char === "\n" || (char === "\r" && text[at + 1] !== "\n")) {
      line += 1;
      lineStart = at + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}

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

/** Thrown inside `jsonErrorOffset` to stop at the first error. */
class JsonSyntaxError {
  readonly offset: number;
  constructor(offset: number) {
    this.offset = offset;
  }
}

const JSON_NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const JSON_ESCAPES = '"\\/bfnrt';
const HEX4 = /^[0-9A-Fa-f]{4}$/;

/**
 * The offset of the first JSON syntax error in the text, by the grammar of RFC 8259, or the length
 * of the text where the text ends before the value does. Called only for text that `JSON.parse`
 * rejects, so it gives the place that a message names without quoting the text.
 */
export function jsonErrorOffset(text: string): number {
  let at = 0;
  const fail = (): never => {
    throw new JsonSyntaxError(at);
  };
  const space = () => {
    // `charAt` past the end gives "", which `includes` would match.
    while (at < text.length && " \t\n\r".includes(text.charAt(at))) {
      at += 1;
    }
  };
  const expect = (char: string) => {
    if (text.charAt(at) !== char) {
      fail();
    }
    at += 1;
  };
  const string = () => {
    expect('"');
    for (;;) {
      if (at >= text.length) {
        fail();
      }
      const char = text.charAt(at);
      if (char === '"') {
        at += 1;
        return;
      }
      if (char.charCodeAt(0) < 0x20) {
        fail();
      }
      if (char === "\\") {
        at += 1;
        const escaped = text.charAt(at);
        if (escaped === "u") {
          if (!HEX4.test(text.slice(at + 1, at + 5))) {
            fail();
          }
          at += 5;
          continue;
        }
        if (escaped === "" || !JSON_ESCAPES.includes(escaped)) {
          fail();
        }
      }
      at += 1;
    }
  };
  const value = (): void => {
    space();
    const char = text.charAt(at);
    if (char === "{") {
      at += 1;
      space();
      if (text.charAt(at) === "}") {
        at += 1;
        return;
      }
      for (;;) {
        space();
        string();
        space();
        expect(":");
        value();
        space();
        if (text.charAt(at) === ",") {
          at += 1;
          continue;
        }
        expect("}");
        return;
      }
    }
    if (char === "[") {
      at += 1;
      space();
      if (text.charAt(at) === "]") {
        at += 1;
        return;
      }
      for (;;) {
        value();
        space();
        if (text.charAt(at) === ",") {
          at += 1;
          continue;
        }
        expect("]");
        return;
      }
    }
    if (char === '"') {
      string();
      return;
    }
    JSON_NUMBER.lastIndex = at;
    if (JSON_NUMBER.test(text)) {
      at = JSON_NUMBER.lastIndex;
      return;
    }
    for (const literal of ["true", "false", "null"]) {
      if (text.startsWith(literal, at)) {
        at += literal.length;
        return;
      }
    }
    fail();
  };
  try {
    value();
    space();
    if (at < text.length) {
      fail();
    }
  } catch (error) {
    if (error instanceof JsonSyntaxError) {
      return Math.min(error.offset, text.length);
    }
    throw error;
  }
  // The grammar accepts the text; JSON.parse does not reject such text.
  return text.length;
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
