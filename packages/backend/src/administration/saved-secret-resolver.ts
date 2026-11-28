// SavedSecretResolver (administration design.md, design choice 2, and "Error Handling", "A saved
// credential that cannot be read or decrypted"; Req 1.9, 1.13).
//
// A saved Cloud_Connection holds `saved` Secret_References in its `credentials` and
// `cloudSignIn.credentials`, exactly as a configured one holds `env` or `store` references. This
// resolver wraps the base SecretResolver: it resolves a `saved` reference by decrypting its
// `saved_credential` row under the key that `storage.credentialKey` names, and hands every `env`
// and `store` reference to the base resolver. So the Inventory_Service's `resolveAll` reaches the
// saved values without a special case.
//
// Rules:
// - The handle of a `saved` reference names one `saved_credential` row as
//   `<connection id>/<scope>/<setting>`, the identifier and the setting percent-encoded with
//   `encodeURIComponent`, so the three parts never run together. `savedCredentialHandle` builds it
//   and `parseSavedCredentialHandle` reads it; a handle that does not parse names no row.
// - Every call reads again: the key through the base resolver, and the row from the storage, so a
//   changed key or a replaced ciphertext is used by the next call (hall-model Req 1.24). Nothing is
//   kept between calls.
// - The key is 32 bytes given as standard base64 (design.md, "Backend_Configuration addition").
// - No credential key configured, an unreadable key, a key that is not 32 bytes of base64, a
//   malformed handle, a missing row, a storage read that throws, a failed decryption, and an empty
//   decrypted value are each a `saved-unreadable` failure. That is the same unreadable-
//   Secret_Reference outcome as for every credential, so the Inventory_Service marks the
//   Cloud_Connection Unavailable with a `secret-reference` error (Req 1.13; hall-model Req 1.23).
// - A failure is returned, never thrown. Its message names the saved reference by its handle and
//   the key by its Secret_Reference, never a value, a key, or a ciphertext.
// - This module logs nothing.
import type { ConnectionId, SecretReference } from "@rackwalk/contract";
import {
  type CredentialsResolution,
  describeSecretReference,
  resolveCredentials,
  type SecretResolution,
  type SecretResolver,
  SecretValue,
} from "../config/secrets.js";
import type { CredentialScope, Storage } from "../storage/storage.js";
import { CREDENTIAL_KEY_BYTES, decrypt } from "./credential-cipher.js";

/** The `saved_credential` row that a `saved` reference names. */
export interface SavedCredentialAddress {
  readonly connectionId: ConnectionId;
  readonly scope: CredentialScope;
  readonly setting: string;
}

const SCOPES: readonly CredentialScope[] = ["credential", "cloud-sign-in"];

/** The handle of the `saved` reference to one `saved_credential` row. */
export function savedCredentialHandle(address: SavedCredentialAddress): string {
  return [
    encodeURIComponent(address.connectionId),
    address.scope,
    encodeURIComponent(address.setting),
  ].join("/");
}

/** The `saved` reference to one `saved_credential` row. */
export function savedCredentialReference(address: SavedCredentialAddress): SecretReference {
  return { saved: savedCredentialHandle(address) };
}

/** The row that a handle names, or `undefined` where the handle is not one `savedCredentialHandle` builds. */
export function parseSavedCredentialHandle(handle: string): SavedCredentialAddress | undefined {
  const parts = handle.split("/");
  if (parts.length !== 3) {
    return undefined;
  }
  const [rawConnection, rawScope, rawSetting] = parts as [string, string, string];
  const scope = SCOPES.find((candidate) => candidate === rawScope);
  if (scope === undefined || rawConnection === "" || rawSetting === "") {
    return undefined;
  }
  let connectionId: string;
  let setting: string;
  try {
    connectionId = decodeURIComponent(rawConnection);
    setting = decodeURIComponent(rawSetting);
  } catch {
    return undefined;
  }
  const address: SavedCredentialAddress = {
    connectionId: connectionId as ConnectionId,
    scope,
    setting,
  };
  // Only the canonical spelling names the row, so one row has exactly one handle.
  return savedCredentialHandle(address) === handle ? address : undefined;
}

/** What the SavedSecretResolver reads. */
export interface SavedSecretResolverOptions {
  /** The base resolver for `env` and `store` references and for the credential key. */
  readonly base: Pick<SecretResolver, "resolve">;
  /** The `saved_credential` rows. */
  readonly storage: Pick<Storage, "loadCredential">;
  /**
   * The Secret_Reference of `storage.credentialKey`, or `undefined` where the
   * Backend_Configuration gives no key.
   */
  readonly credentialKey: SecretReference | undefined;
}

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Resolves `saved` references by decryption and every other reference through the base resolver. */
export class SavedSecretResolver {
  readonly #base: Pick<SecretResolver, "resolve">;
  readonly #storage: Pick<Storage, "loadCredential">;
  readonly #credentialKey: SecretReference | undefined;

  constructor(options: SavedSecretResolverOptions) {
    this.#base = options.base;
    this.#storage = options.storage;
    this.#credentialKey = options.credentialKey;
  }

  /** Reads the value that one Secret_Reference names, again at every call. */
  async resolve(reference: SecretReference): Promise<SecretResolution> {
    if (reference.saved === undefined) {
      return this.#base.resolve(reference);
    }
    return this.#resolveSaved(reference, reference.saved);
  }

  /** Reads every credential of one Cloud_Connection by its setting name, as the base resolver does. */
  async resolveAll(
    credentials: Readonly<Record<string, SecretReference>>,
    label = "Credential",
  ): Promise<CredentialsResolution> {
    return resolveCredentials((reference) => this.resolve(reference), credentials, label);
  }

  async #resolveSaved(reference: SecretReference, handle: string): Promise<SecretResolution> {
    const address = parseSavedCredentialHandle(handle);
    if (address === undefined) {
      return unreadable(reference, "does not name a saved credential");
    }
    const keyReference = this.#credentialKey;
    if (keyReference === undefined) {
      return unreadable(
        reference,
        "cannot be read because no credential key (storage.credentialKey) is configured",
      );
    }
    const keyName = `the credential key (storage.credentialKey, the ${describeSecretReference(keyReference)})`;
    // A `saved` key reference would need itself to be read; the base resolver answers it as
    // unreadable, so no recursion is possible.
    const keyResult = await this.#base.resolve(keyReference);
    if (!keyResult.ok) {
      return unreadable(reference, `cannot be read because ${keyName} cannot be read`);
    }
    const key = decodeCredentialKey(keyResult.value);
    if (key === undefined) {
      return unreadable(
        reference,
        `cannot be read because ${keyName} is not ${CREDENTIAL_KEY_BYTES} bytes of base64`,
      );
    }
    let stored: ReturnType<Storage["loadCredential"]>;
    try {
      stored = this.#storage.loadCredential(address.connectionId, address.scope, address.setting);
    } catch {
      return unreadable(reference, "cannot be read from the storage");
    }
    if (stored === undefined) {
      return unreadable(reference, "cannot be read because no saved credential is stored for it");
    }
    const decrypted = decrypt(stored, key);
    if (!decrypted.ok) {
      return unreadable(reference, `cannot be decrypted with ${keyName}`);
    }
    if (decrypted.value === "") {
      return unreadable(reference, "is empty");
    }
    return { ok: true, value: new SecretValue(decrypted.value) };
  }
}

/**
 * The 32 key bytes of a base64 credential key, or `undefined` where the text is not exactly that.
 * The AdministrationService decodes the key of a save with it too, so both read one format.
 */
export function decodeCredentialKey(value: SecretValue): Uint8Array | undefined {
  const text = value.reveal();
  if (!BASE64.test(text)) {
    return undefined;
  }
  const bytes = Buffer.from(text, "base64");
  return bytes.byteLength === CREDENTIAL_KEY_BYTES ? new Uint8Array(bytes) : undefined;
}

function unreadable(reference: SecretReference, text: string): SecretResolution {
  return {
    ok: false,
    error: {
      reference,
      reason: "saved-unreadable",
      message: `The Secret_Reference to the ${describeSecretReference(reference)} ${text}.`,
    },
  };
}
