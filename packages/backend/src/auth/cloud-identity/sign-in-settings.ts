// The resolved Cloud_Sign_In settings of one Cloud_Connection (access-and-audit design,
// "CloudSignInFlow, the vault, and the Cloud_Identity routes", and design choice 16; Req 3.12).
//
// The Backend_Configuration gives the Cloud_Sign_In settings of a Cloud_Connection as scalar
// options and named secrets, each secret as a Secret_Reference (`CloudSignInSettings` in the
// contract). The Inventory_Service resolves the secrets together with the Cloud_Connection's own
// credentials before each authentication attempt, so an unreadable one marks the Cloud_Connection
// Unavailable like any other credential of it. The resolved form below is what a CloudSignInFlow
// receives in its context (`CloudSignInContext.settings`). It never reaches a Cloud_Adapter.
import type { SecretValue } from "../../config/secrets.js";

/**
 * The Cloud_Sign_In settings of one Cloud_Connection with every secret resolved. Each secret is a
 * SecretValue, which prints as `[redacted]` everywhere except through `reveal()`.
 */
export interface ResolvedCloudSignInSettings {
  /** The scalar options that the Cloud_Sign_In flow of the adapter type reads. */
  readonly options: Readonly<Record<string, string | number | boolean>>;
  /** Each secret among the Cloud_Sign_In settings by its name, resolved. */
  readonly credentials: Readonly<Record<string, SecretValue>>;
}
