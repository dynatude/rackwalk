// Credential cipher (administration design.md, design choice 1, and "SavedConnectionStore,
// DefinitionStore, and the cipher"; Req 1.9).
//
// A credential or Cloud_Sign_In secret that an Administrator enters for a saved Cloud_Connection
// is stored only as a ciphertext. The cipher is AES-256-GCM through `node:crypto` under a key of
// exactly 32 bytes, which the Secret_Reference `storage.credentialKey` names.
//
// Rules:
// - Each `encrypt` draws a fresh random 12-byte IV, so two encryptions of one value differ. The
//   IV and the 16-byte authentication tag are kept with the ciphertext, matching the `iv`, `tag`,
//   and `ciphertext` columns of the `saved_credential` table.
// - `decrypt` fails on a wrong key and on any change to the ciphertext, the IV, or the tag,
//   because GCM authenticates all three. It also fails on an IV or tag of the wrong length.
// - The value is encoded as UTF-16LE, which maps every JavaScript string, including one with an
//   unpaired surrogate, to bytes and back exactly, so `decrypt(encrypt(v))` returns `v` for every
//   string `v`, the empty string included.
// - A failure is returned, never thrown, and names no value and no key.
// - Apart from the random IV, the functions have no I/O and keep no state. This module logs
//   nothing.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** The length of a credential key in bytes (AES-256). */
export const CREDENTIAL_KEY_BYTES = 32;
/** The length of the random IV of each ciphertext in bytes. */
export const IV_BYTES = 12;
/** The length of the GCM authentication tag of each ciphertext in bytes. */
export const TAG_BYTES = 16;

const ALGORITHM = "aes-256-gcm";
const VALUE_ENCODING = "utf16le";

/** One encrypted value, as the `saved_credential` table stores it. */
export interface EncryptedValue {
  readonly iv: Uint8Array;
  readonly tag: Uint8Array;
  readonly ciphertext: Uint8Array;
}

/** Why an encryption or a decryption failed. Names no value and no key. */
export type CipherFailureReason = "key-length" | "iv-length" | "tag-length" | "authentication";

export type EncryptResult =
  | { readonly ok: true; readonly encrypted: EncryptedValue }
  | { readonly ok: false; readonly reason: CipherFailureReason };

export type DecryptResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly reason: CipherFailureReason };

/** Encrypts one credential value under a 32-byte key with a fresh random IV. */
export function encrypt(value: string, key: Uint8Array): EncryptResult {
  if (key.byteLength !== CREDENTIAL_KEY_BYTES) {
    return { ok: false, reason: "key-length" };
  }
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(value, VALUE_ENCODING)),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return {
    ok: true,
    encrypted: {
      iv: new Uint8Array(iv),
      tag: new Uint8Array(tag),
      ciphertext: new Uint8Array(ciphertext),
    },
  };
}

/**
 * Decrypts one encrypted value under a 32-byte key. Fails on a wrong key and on any change to
 * the ciphertext, the IV, or the tag.
 */
export function decrypt(encrypted: EncryptedValue, key: Uint8Array): DecryptResult {
  if (key.byteLength !== CREDENTIAL_KEY_BYTES) {
    return { ok: false, reason: "key-length" };
  }
  if (encrypted.iv.byteLength !== IV_BYTES) {
    return { ok: false, reason: "iv-length" };
  }
  if (encrypted.tag.byteLength !== TAG_BYTES) {
    return { ok: false, reason: "tag-length" };
  }
  try {
    const decipher = createDecipheriv(ALGORITHM, key, encrypted.iv, {
      authTagLength: TAG_BYTES,
    });
    decipher.setAuthTag(encrypted.tag);
    const plain = Buffer.concat([decipher.update(encrypted.ciphertext), decipher.final()]);
    return { ok: true, value: plain.toString(VALUE_ENCODING) };
  } catch {
    return { ok: false, reason: "authentication" };
  }
}
