import { randomBytes } from "node:crypto";
import type { ConnectionId, SecretReference } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { type SecretResolution, SecretResolver } from "../config/secrets.js";
import { SqliteStorage } from "../storage/sqlite-storage.js";
import type { CredentialScope } from "../storage/storage.js";
import { encrypt } from "./credential-cipher.js";
import {
  parseSavedCredentialHandle,
  SavedSecretResolver,
  savedCredentialHandle,
  savedCredentialReference,
} from "./saved-secret-resolver.js";

const CONN = "6f1c2a9e-1b7d-4f0a-9c3e-2d8b5a7e4f10" as ConnectionId;
const SECRET = "s3cr3t-Value/with:odd chars";
const KEY = randomBytes(32);
const KEY_REF: SecretReference = { env: "RACKWALK_CREDENTIAL_KEY" };

function setup(env: Record<string, string | undefined> = {}) {
  const storage = SqliteStorage.open(":memory:");
  const environment: Record<string, string | undefined> = {
    RACKWALK_CREDENTIAL_KEY: KEY.toString("base64"),
    ...env,
  };
  const base = new SecretResolver({ env: environment });
  const resolver = new SavedSecretResolver({ base, storage, credentialKey: KEY_REF });
  const save = (setting: string, value: string, scope: CredentialScope = "credential") => {
    const result = encrypt(value, KEY);
    if (!result.ok) throw new Error(result.reason);
    storage.saveCredential({ connectionId: CONN, scope, setting, ...result.encrypted });
    return savedCredentialReference({ connectionId: CONN, scope, setting });
  };
  return { storage, environment, resolver, save };
}

function revealed(result: SecretResolution): string {
  if (!result.ok) throw new Error(result.error.message);
  return result.value.reveal();
}

function failed(result: SecretResolution) {
  if (result.ok) throw new Error("expected a failure");
  return result.error;
}

/** The failure carries no secret, key, or ciphertext, in its message or anywhere in it. */
function expectNoSecret(result: SecretResolution): void {
  const text = JSON.stringify(result);
  expect(text).not.toContain(SECRET);
  expect(text).not.toContain(KEY.toString("base64"));
}

describe("saved credential handles", () => {
  it("round-trips addresses with separators and percent signs in the parts", () => {
    const address = {
      connectionId: "a/b%c" as ConnectionId,
      scope: "cloud-sign-in" as const,
      setting: "client/secret%",
    };
    const handle = savedCredentialHandle(address);
    expect(handle.split("/")).toHaveLength(3);
    expect(parseSavedCredentialHandle(handle)).toEqual(address);
  });

  it("rejects handles that savedCredentialHandle never builds", () => {
    for (const handle of [
      "",
      "a/credential",
      "a/other/b",
      "a/credential/b/c",
      "/credential/b",
      "a/credential/%zz",
      "a%2fb/credential/x",
    ]) {
      expect(parseSavedCredentialHandle(handle), handle).toBeUndefined();
    }
  });
});

describe("SavedSecretResolver", () => {
  it("decrypts a saved credential and a saved Cloud_Sign_In secret", async () => {
    const { resolver, save, storage } = setup();
    const credential = save("secretAccessKey", SECRET);
    const signIn = save("clientSecret", "sign-in-secret", "cloud-sign-in");
    expect(revealed(await resolver.resolve(credential))).toBe(SECRET);
    expect(revealed(await resolver.resolve(signIn))).toBe("sign-in-secret");
    storage.close();
  });

  it("delegates env and store references to the base resolver", async () => {
    const { resolver, storage } = setup({ OTHER: "env-value" });
    expect(revealed(await resolver.resolve({ env: "OTHER" }))).toBe("env-value");
    expect(failed(await resolver.resolve({ env: "MISSING" })).reason).toBe("env-unset");
    expect(failed(await resolver.resolve({ store: "x" })).reason).toBe("store-not-configured");
    storage.close();
  });

  it("resolves a mix of references through resolveAll, with setting names on failures", async () => {
    const { resolver, save, storage } = setup({ ID: "id-value" });
    const key = save("secretAccessKey", SECRET);
    const missing = savedCredentialReference({
      connectionId: CONN,
      scope: "credential",
      setting: "absent",
    });
    const ok = await resolver.resolveAll({ accessKeyId: { env: "ID" }, secretAccessKey: key });
    expect(ok.ok && ok.values.secretAccessKey?.reveal()).toBe(SECRET);
    const bad = await resolver.resolveAll({ secretAccessKey: key, token: missing });
    expect(bad).toMatchObject({
      ok: false,
      errors: [{ setting: "token", reason: "saved-unreadable", reference: missing }],
    });
    storage.close();
  });

  it("reads the ciphertext again at each call", async () => {
    const { resolver, save, storage } = setup();
    const reference = save("secretAccessKey", "first");
    expect(revealed(await resolver.resolve(reference))).toBe("first");
    save("secretAccessKey", "second");
    expect(revealed(await resolver.resolve(reference))).toBe("second");
    storage.close();
  });

  it("fails without a key, with an unreadable key, and with a malformed key", async () => {
    const { resolver, save, storage, environment } = setup();
    const reference = save("secretAccessKey", SECRET);

    const noKey = new SavedSecretResolver({
      base: new SecretResolver({ env: environment }),
      storage,
      credentialKey: undefined,
    });
    const absent = await noKey.resolve(reference);
    expect(failed(absent).message).toContain("no credential key (storage.credentialKey)");
    expectNoSecret(absent);

    for (const value of [undefined, "", "not base64!", randomBytes(16).toString("base64")]) {
      environment.RACKWALK_CREDENTIAL_KEY = value;
      const result = await resolver.resolve(reference);
      const error = failed(result);
      expect(error).toMatchObject({ reference, reason: "saved-unreadable" });
      expect(error.message).toContain('environment variable "RACKWALK_CREDENTIAL_KEY"');
      expectNoSecret(result);
    }
    storage.close();
  });

  it("fails for a wrong key, a missing row, a tampered row, and a malformed handle", async () => {
    const { resolver, save, storage, environment } = setup();
    const reference = save("secretAccessKey", SECRET);

    environment.RACKWALK_CREDENTIAL_KEY = randomBytes(32).toString("base64");
    const wrong = await resolver.resolve(reference);
    expect(failed(wrong).message).toContain("cannot be decrypted");
    expectNoSecret(wrong);
    environment.RACKWALK_CREDENTIAL_KEY = KEY.toString("base64");

    const stored = storage.loadCredential(CONN, "credential", "secretAccessKey");
    if (stored === undefined) throw new Error("expected a stored row");
    const ciphertext = Uint8Array.from(stored.ciphertext);
    ciphertext[0] = (ciphertext[0] ?? 0) ^ 1;
    storage.saveCredential({
      connectionId: CONN,
      scope: "credential",
      setting: "secretAccessKey",
      iv: stored.iv,
      tag: stored.tag,
      ciphertext,
    });
    expect(failed(await resolver.resolve(reference)).reason).toBe("saved-unreadable");

    storage.deleteCredential(CONN, "credential", "secretAccessKey");
    const missing = failed(await resolver.resolve(reference));
    expect(missing.message).toBe(
      `The Secret_Reference to the saved credential "${reference.saved}" cannot be read because no saved credential is stored for it.`,
    );

    const malformed = failed(await resolver.resolve({ saved: "not-a-handle" }));
    expect(malformed.reason).toBe("saved-unreadable");
    storage.close();
  });

  it("returns a failure when the storage read throws", async () => {
    const { save, storage, environment } = setup();
    const reference = save("secretAccessKey", SECRET);
    const resolver = new SavedSecretResolver({
      base: new SecretResolver({ env: environment }),
      storage: {
        loadCredential: () => {
          throw new Error(`database file C:/secret/path with ${SECRET}`);
        },
      },
      credentialKey: KEY_REF,
    });
    const result = await resolver.resolve(reference);
    expect(failed(result).message).toContain("cannot be read from the storage");
    expectNoSecret(result);
    storage.close();
  });
});
