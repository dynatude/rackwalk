// A self-signed X.509 certificate made at test time, for the tests that start the Rackwalk_Backend's
// server over TLS (access-and-audit design choice 14; tasks 7.9 and 9.7). `node:crypto` makes the
// key pair and the signature but has no function that writes a certificate, so this file writes
// the DER of a minimal X.509 v3 certificate itself: an ECDSA P-256 key, signed with
// ecdsa-with-SHA256, subject and issuer `CN=localhost`, valid from one day before to one day after
// the time of the call, with a subjectAltName for `localhost` and `127.0.0.1`. It is meant for
// tests only: a client connects with `rejectUnauthorized: false`, or trusts the certificate itself
// through `ca`.
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";

/** The PEM certificate and the PEM PKCS #8 private key of a test server. */
export interface SelfSignedCertificate {
  readonly certificatePem: string;
  readonly privateKeyPem: string;
}

/** One DER length: the short form below 128, else the long form. */
function derLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

/** One DER tag-length-value. */
function tlv(tag: number, ...content: Buffer[]): Buffer {
  const value = Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), derLength(value.length), value]);
}

const sequence = (...content: Buffer[]) => tlv(0x30, ...content);
const set = (...content: Buffer[]) => tlv(0x31, ...content);

/** An OBJECT IDENTIFIER from its dotted arcs. */
function oid(dotted: string): Buffer {
  const [first = 0, second = 0, ...rest] = dotted.split(".").map(Number);
  const bytes = [40 * first + second];
  for (const arc of rest) {
    const groups: number[] = [];
    for (let value = arc; ; value = Math.floor(value / 128)) {
      groups.unshift(value % 128);
      if (value < 128) break;
    }
    bytes.push(...groups.map((group, index) => (index < groups.length - 1 ? group | 0x80 : group)));
  }
  return tlv(0x06, Buffer.from(bytes));
}

/** A UTCTime, `YYMMDDHHMMSSZ`. */
function utcTime(epochMs: number): Buffer {
  const text = new Date(epochMs)
    .toISOString()
    .replace(/[-:T]/g, "")
    .replace(/\.\d{3}Z$/, "Z")
    .slice(2);
  return tlv(0x17, Buffer.from(text, "ascii"));
}

/** The Name `CN=<commonName>`. */
function name(commonName: string): Buffer {
  return sequence(set(sequence(oid("2.5.4.3"), tlv(0x0c, Buffer.from(commonName, "utf8")))));
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Makes a self-signed certificate and its private key (file header). With `keyType` `"rsa"`, the
 * key is RSA 2048 signed with sha256WithRSAEncryption, as an Entra app certificate is
 * (keyless-connections tasks.md, task 4.2).
 */
export function selfSignedCertificate(
  now: number = Date.now(),
  keyType: "ec" | "rsa" = "ec",
): SelfSignedCertificate {
  const { publicKey, privateKey } =
    keyType === "rsa"
      ? generateKeyPairSync("rsa", { modulusLength: 2048 })
      : generateKeyPairSync("ec", { namedCurve: "P-256" });
  const signatureAlgorithm =
    keyType === "rsa"
      ? sequence(oid("1.2.840.113549.1.1.11"), Buffer.from([0x05, 0x00]))
      : sequence(oid("1.2.840.10045.4.3.2"));
  // A positive serial number of 16 bytes whose first byte is not zero.
  const serial = randomBytes(16);
  serial[0] = ((serial[0] ?? 0) & 0x7f) | 0x40;
  const subjectAltName = sequence(
    tlv(0x82, Buffer.from("localhost", "ascii")),
    tlv(0x87, Buffer.from([127, 0, 0, 1])),
  );
  const tbs = sequence(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, serial),
    signatureAlgorithm,
    name("localhost"),
    sequence(utcTime(now - DAY_MS), utcTime(now + DAY_MS)),
    name("localhost"),
    publicKey.export({ type: "spki", format: "der" }),
    tlv(0xa3, sequence(sequence(oid("2.5.29.17"), tlv(0x04, subjectAltName)))),
  );
  const signature = sign("sha256", tbs, privateKey);
  const certificate = sequence(tbs, signatureAlgorithm, tlv(0x03, Buffer.from([0]), signature));
  const base64 = certificate.toString("base64").replace(/(.{64})/g, "$1\n");
  return {
    certificatePem: `-----BEGIN CERTIFICATE-----\n${base64.replace(/\n$/, "")}\n-----END CERTIFICATE-----\n`,
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}
