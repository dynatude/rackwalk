import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inspect } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  describeSecretReference,
  REDACTED,
  type SecretResolution,
  SecretResolver,
  SecretValue,
} from "./secrets.js";

const SECRET = "s3cr3t-credential-value";
const STORE = resolve("/rackwalk-secrets");

/** A readFile over a map of absolute paths; a missing path fails as the file system does. */
function fakeFiles(files: Record<string, string | Error>) {
  return async (path: string): Promise<string> => {
    const content = files[path];
    if (content === undefined) {
      throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), {
        code: "ENOENT",
      });
    }
    if (content instanceof Error) {
      throw content;
    }
    return content;
  };
}

function revealed(result: SecretResolution): string {
  if (!result.ok) {
    throw new Error(`expected a value, got: ${result.error.message}`);
  }
  return result.value.reveal();
}

function failed(result: SecretResolution) {
  if (result.ok) {
    throw new Error("expected a failure");
  }
  return result.error;
}

describe("SecretValue", () => {
  const value = new SecretValue(SECRET);

  it("returns the value through reveal() only", () => {
    expect(value.reveal()).toBe(SECRET);
  });

  it("is redacted by String, template literals, JSON.stringify, and util.inspect", () => {
    expect(String(value)).toBe(REDACTED);
    expect(`${value}`).toBe(REDACTED);
    expect(JSON.stringify({ credentials: { key: value } })).toBe(
      `{"credentials":{"key":"${REDACTED}"}}`,
    );
    expect(inspect(value)).toBe(REDACTED);
    expect(inspect({ nested: [value] }, { depth: 10, showHidden: true })).not.toContain(SECRET);
    expect(Object.keys(value)).toEqual([]);
  });
});

describe("SecretResolver, env references", () => {
  it("reads the named variable verbatim", async () => {
    const resolver = new SecretResolver({ env: { AWS_KEY: ` ${SECRET}\n` } });
    expect(revealed(await resolver.resolve({ env: "AWS_KEY" }))).toBe(` ${SECRET}\n`);
  });

  it("fails for an unset or empty variable, naming the variable", async () => {
    const resolver = new SecretResolver({ env: { EMPTY: "" } });
    const unset = failed(await resolver.resolve({ env: "MISSING" }));
    expect(unset).toMatchObject({ reference: { env: "MISSING" }, reason: "env-unset" });
    expect(unset.message).toBe(
      'The Secret_Reference to the environment variable "MISSING" is not set.',
    );
    const empty = failed(await resolver.resolve({ env: "EMPTY" }));
    expect(empty).toMatchObject({ reference: { env: "EMPTY" }, reason: "env-empty" });
    expect(empty.message).toContain('"EMPTY"');
  });

  it("reads the environment again at each call", async () => {
    const env: Record<string, string | undefined> = {};
    const resolver = new SecretResolver({ env });
    expect(failed(await resolver.resolve({ env: "KEY" })).reason).toBe("env-unset");
    env.KEY = "first";
    expect(revealed(await resolver.resolve({ env: "KEY" }))).toBe("first");
    env.KEY = "second";
    expect(revealed(await resolver.resolve({ env: "KEY" }))).toBe("second");
  });
});

describe("SecretResolver, saved references", () => {
  it("answers a saved reference as unreadable, naming its handle only", async () => {
    let reads = 0;
    const resolver = new SecretResolver({
      env: { "cred-1": SECRET },
      storeDirectory: STORE,
      readFile: async () => {
        reads += 1;
        return SECRET;
      },
    });
    const error = failed(await resolver.resolve({ saved: "cred-1" }));
    expect(error).toMatchObject({ reference: { saved: "cred-1" }, reason: "saved-unreadable" });
    expect(error.message).toBe(
      'The Secret_Reference to the saved credential "cred-1" cannot be read because no saved credentials are available.',
    );
    expect(JSON.stringify(error)).not.toContain(SECRET);
    expect(reads).toBe(0);
  });

  it("describes a saved reference by its handle", () => {
    expect(describeSecretReference({ saved: "h-42" })).toBe('saved credential "h-42"');
    expect(describeSecretReference({ env: "K" })).toBe('environment variable "K"');
    expect(describeSecretReference({ store: "a/b" })).toBe('secret store entry "a/b"');
  });
});

describe("SecretResolver, store references", () => {
  it("reads the named file in the store directory, removing a BOM and trailing line breaks", async () => {
    const resolver = new SecretResolver({
      env: {},
      storeDirectory: STORE,
      readFile: fakeFiles({
        [join(STORE, "aws", "key")]: `\uFEFF ${SECRET}\t\r\n\n`,
      }),
    });
    expect(revealed(await resolver.resolve({ store: "aws/key" }))).toBe(` ${SECRET}\t`);
  });

  it("fails for a missing, unreadable, or empty file, naming the entry and never a value", async () => {
    const resolver = new SecretResolver({
      env: {},
      storeDirectory: STORE,
      readFile: fakeFiles({
        [join(STORE, "denied")]: Object.assign(new Error(`EACCES ${SECRET}`), { code: "EACCES" }),
        [join(STORE, "odd")]: new Error(SECRET),
        [join(STORE, "blank")]: "\r\n",
      }),
    });
    const missing = failed(await resolver.resolve({ store: "missing" }));
    expect(missing).toMatchObject({ reference: { store: "missing" }, reason: "store-unreadable" });
    expect(missing.message).toBe(
      'The Secret_Reference to the secret store entry "missing" cannot be read (ENOENT).',
    );
    const denied = failed(await resolver.resolve({ store: "denied" }));
    expect(denied.message).toContain("(EACCES)");
    const odd = failed(await resolver.resolve({ store: "odd" }));
    expect(odd.message).toBe(
      'The Secret_Reference to the secret store entry "odd" cannot be read.',
    );
    expect(failed(await resolver.resolve({ store: "blank" })).reason).toBe("store-empty");
    for (const error of [missing, denied, odd]) {
      expect(JSON.stringify(error)).not.toContain(SECRET);
      expect(error.message).not.toContain(STORE);
    }
  });

  it("refuses entries outside the store directory without reading them", async () => {
    const reads: string[] = [];
    const resolver = new SecretResolver({
      env: {},
      storeDirectory: STORE,
      readFile: async (path) => {
        reads.push(path);
        return SECRET;
      },
    });
    for (const entry of ["../outside", "a/../../outside", ".", resolve("/etc/passwd")]) {
      expect(failed(await resolver.resolve({ store: entry })).reason).toBe("store-entry-invalid");
    }
    expect(reads).toEqual([]);
    expect(revealed(await resolver.resolve({ store: "..dots" }))).toBe(SECRET);
  });

  it("fails when no store directory is configured", async () => {
    const resolver = new SecretResolver({ env: {}, readFile: fakeFiles({}) });
    expect(failed(await resolver.resolve({ store: "key" })).reason).toBe("store-not-configured");
  });

  describe("on the real file system", () => {
    let directory: string;

    beforeAll(async () => {
      directory = await mkdtemp(join(tmpdir(), "rackwalk-secrets-"));
    });

    afterAll(async () => {
      await rm(directory, { recursive: true, force: true });
    });

    it("reads a file, reads it again after it changes, and reports a missing one", async () => {
      const resolver = new SecretResolver({ env: {}, storeDirectory: directory });
      await writeFile(join(directory, "token"), "first\n");
      expect(revealed(await resolver.resolve({ store: "token" }))).toBe("first");
      await writeFile(join(directory, "token"), "second\n");
      expect(revealed(await resolver.resolve({ store: "token" }))).toBe("second");
      const missing = failed(await resolver.resolve({ store: "absent" }));
      expect(missing.message).toContain('"absent"');
      expect(missing.message).toContain("ENOENT");
    });
  });
});

describe("SecretResolver.resolveAll", () => {
  it("returns every value by its setting name", async () => {
    const resolver = new SecretResolver({
      env: { ID: "id-value" },
      storeDirectory: STORE,
      readFile: fakeFiles({ [join(STORE, "key")]: SECRET }),
    });
    const result = await resolver.resolveAll({
      accessKeyId: { env: "ID" },
      secretAccessKey: { store: "key" },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.values.accessKeyId?.reveal()).toBe("id-value");
      expect(result.values.secretAccessKey?.reveal()).toBe(SECRET);
      expect(JSON.stringify(result)).not.toContain(SECRET);
    }
  });

  it("returns every failure with its setting name and no value", async () => {
    const resolver = new SecretResolver({ env: { ID: SECRET } });
    const result = await resolver.resolveAll({
      accessKeyId: { env: "ID" },
      secretAccessKey: { env: "MISSING" },
      sessionToken: { store: "token" },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.map((error) => [error.setting, error.reason])).toEqual([
        ["secretAccessKey", "env-unset"],
        ["sessionToken", "store-not-configured"],
      ]);
      expect(result.errors[0]?.message).toBe(
        'Credential "secretAccessKey": The Secret_Reference to the environment variable "MISSING" is not set.',
      );
      expect(JSON.stringify(result)).not.toContain(SECRET);
    }
  });
});
