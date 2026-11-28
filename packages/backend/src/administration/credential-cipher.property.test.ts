// Feature: administration, Property 5: Credential encryption round trip.
// For all credential values and 32-byte keys, decrypting the ciphertext of a value under the key
// that encrypted it returns the exact value; the stored ciphertext never equals the plaintext; and
// decrypting under any other key, or after any change to the ciphertext, IV, or tag, fails rather
// than returning a wrong value.
//
// **Validates: Requirements 1.9**
//
// The values come from `arbCredentialValue` of `test/support/arb/admin.ts` (empty, notable, ASCII,
// non-ASCII, long, and with an unpaired surrogate), the keys from `arbKey` and `arbKeyPair` (a
// different key, independent or one bit apart), and the changes from `arbTamper` with
// `applyTamper` (a flipped, dropped, or added byte in the IV, the tag, or the ciphertext).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  applyTamper,
  arbCredentialValue,
  arbKey,
  arbKeyPair,
  arbTamper,
  arbWrongLengthKey,
  sameBytes,
} from "../../test/support/arb/admin.js";
import { decrypt, type EncryptedValue, encrypt } from "./credential-cipher.js";

const RUNS = { numRuns: 200 };

function encrypted(value: string, key: Uint8Array): EncryptedValue {
  const result = encrypt(value, key);
  if (!result.ok) {
    throw new Error(`encrypt failed: ${result.reason}`);
  }
  return result.encrypted;
}

describe("Property 5: Credential encryption round trip", () => {
  it("decrypts to the exact value under the key that encrypted it", () => {
    fc.assert(
      fc.property(arbCredentialValue(), arbKey, (value, key) => {
        expect(decrypt(encrypted(value, key), key)).toEqual({ ok: true, value });
      }),
      RUNS,
    );
  });

  it("stores a ciphertext that never equals the plaintext", () => {
    fc.assert(
      fc.property(arbCredentialValue({ nonEmpty: true }), arbKey, (value, key) => {
        const { ciphertext } = encrypted(value, key);
        expect(sameBytes(ciphertext, new Uint8Array(Buffer.from(value, "utf16le")))).toBe(false);
        expect(sameBytes(ciphertext, new Uint8Array(Buffer.from(value, "utf8")))).toBe(false);
        expect(Buffer.from(ciphertext).toString("utf16le")).not.toBe(value);
      }),
      RUNS,
    );
  });

  it("fails under any other 32-byte key", () => {
    fc.assert(
      fc.property(arbCredentialValue(), arbKeyPair, (value, { key, wrongKey }) => {
        expect(decrypt(encrypted(value, key), wrongKey)).toEqual({
          ok: false,
          reason: "authentication",
        });
      }),
      RUNS,
    );
  });

  it("fails under a key of the wrong length, and refuses to encrypt with one", () => {
    fc.assert(
      fc.property(arbCredentialValue(), arbKey, arbWrongLengthKey, (value, key, badKey) => {
        expect(decrypt(encrypted(value, key), badKey)).toEqual({
          ok: false,
          reason: "key-length",
        });
        expect(encrypt(value, badKey)).toEqual({ ok: false, reason: "key-length" });
      }),
      RUNS,
    );
  });

  it("fails after any change to the ciphertext, the IV, or the tag", () => {
    fc.assert(
      fc.property(arbCredentialValue(), arbKey, arbTamper, (value, key, tamper) => {
        const original = encrypted(value, key);
        const result = decrypt(applyTamper(original, tamper), key);
        expect(result.ok).toBe(false);
        // The tamper leaves the stored value unchanged, which still decrypts.
        expect(decrypt(original, key)).toEqual({ ok: true, value });
      }),
      RUNS,
    );
  });
});
