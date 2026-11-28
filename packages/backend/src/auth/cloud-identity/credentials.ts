// The credentials of one Cloud_Identity (access-and-audit design.md, design choice 11;
// Req 3.4, 3.14, 4.9).
//
// A Cloud_Sign_In flow wraps what the provider hands back, such as temporary access keys, an
// access token, or, for the simulated flow, the User identity and groups, in a CloudCredentials.
// The CloudIdentityVault holds it in memory, and only the flow that issued it and the
// Operation_Service (vm-operations Requirement 6) unwrap it, through `reveal()`.
//
// Like SecretValue and SecretText in `config/secrets.ts`, a CloudCredentials prints as
// `[redacted]` through `String()`, template literals, `JSON.stringify`, `util.inspect`, and
// `console.log`. The value sits in a private field, so it is no enumerable property: object
// spread, `Object.keys`, `Object.entries`, and `structuredClone` do not reach it. A
// CloudCredentials that slips into a client response, a log line, or an Audit_Entry therefore
// carries no credential (Req 3.4, 4.9). This module stores nothing outside memory (Req 3.14).
import { REDACTED } from "../../config/secrets.js";

const inspectCustom = Symbol.for("nodejs.util.inspect.custom");

/**
 * The credentials of one Cloud_Identity. `T` is the provider-specific shape that the issuing
 * Cloud_Sign_In flow chooses; code that does not unwrap the credentials, such as the vault, uses
 * the default `unknown`. Only `reveal()` returns the value.
 */
export class CloudCredentials<T = unknown> {
  readonly #value: T;

  constructor(value: T) {
    this.#value = value;
  }

  /**
   * The provider-specific credential value. Call it only where the value is handed to the
   * provider: in the flow's renewal and revocation, and in the Operations and permission checks
   * of the User who connected the Cloud_Identity (Req 3.5).
   */
  reveal(): T {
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
