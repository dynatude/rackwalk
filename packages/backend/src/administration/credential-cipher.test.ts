import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decrypt, type EncryptedValue, encrypt, IV_BYTES, TAG_BYTES } from "./credential-cipher.js";

const key = new Uint8Array(randomBytes(32));

function encrypted(value: string): EncryptedValue {
  const result = encrypt(value, key);
  if (!result.ok) {
    throw new Error(`encrypt failed: ${result.reason}`);
  }
  return result.encrypted;
}

function flipFirstByte(bytes: Uint8Array): Uint8Array {
  const copy = new Uint8Array(bytes);
  copy[0] = (copy[0] ?? 0) ^ 0x01;
  return copy;
}

describe("credential cipher", () => {
  it("round-trips empty, ASCII, non-ASCII, and unpaired-surrogate values", () => {
    for (const value of ["", "s3cr3t", "pässwörd-秘密-🔑", "\uD800x", "x".repeat(10_000)]) {
      expect(decrypt(encrypted(value), key)).toEqual({ ok: true, value });
    }
  });

  it("stores a 12-byte IV and a 16-byte tag, fresh for each encryption", () => {
    const a = encrypted("same");
    const b = encrypted("same");
    expect(a.iv.byteLength).toBe(IV_BYTES);
    expect(a.tag.byteLength).toBe(TAG_BYTES);
    expect(Buffer.from(a.iv).equals(Buffer.from(b.iv))).toBe(false);
  });

  it("holds no value in clear", () => {
    const value = "plain-credential-value";
    const e = encrypted(value);
    expect(Buffer.from(e.ciphertext).includes(Buffer.from(value, "utf8"))).toBe(false);
    expect(Buffer.from(e.ciphertext).includes(Buffer.from(value, "utf16le"))).toBe(false);
  });

  it("rejects a key that is not exactly 32 bytes", () => {
    expect(encrypt("v", new Uint8Array(31))).toEqual({ ok: false, reason: "key-length" });
    expect(decrypt(encrypted("v"), new Uint8Array(33))).toEqual({
      ok: false,
      reason: "key-length",
    });
  });

  it("fails on a wrong key", () => {
    const wrong = new Uint8Array(randomBytes(32));
    expect(decrypt(encrypted("v"), wrong)).toEqual({ ok: false, reason: "authentication" });
  });

  it("fails on a changed ciphertext, IV, or tag", () => {
    const e = encrypted("value");
    expect(decrypt({ ...e, ciphertext: flipFirstByte(e.ciphertext) }, key).ok).toBe(false);
    expect(decrypt({ ...e, iv: flipFirstByte(e.iv) }, key).ok).toBe(false);
    expect(decrypt({ ...e, tag: flipFirstByte(e.tag) }, key).ok).toBe(false);
    expect(decrypt({ ...e, ciphertext: e.ciphertext.subarray(1) }, key).ok).toBe(false);
  });

  it("fails on an IV or tag of the wrong length", () => {
    const e = encrypted("value");
    expect(decrypt({ ...e, iv: e.iv.subarray(1) }, key)).toEqual({
      ok: false,
      reason: "iv-length",
    });
    expect(decrypt({ ...e, tag: e.tag.subarray(0, 12) }, key)).toEqual({
      ok: false,
      reason: "tag-length",
    });
  });
});
