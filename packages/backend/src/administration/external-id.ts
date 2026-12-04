// The ExternalIdStore (keyless-connections design choice 10; criterion 2.17): the deployment's
// ExternalId, which every `AssumeRole` of an AWS Cloud_Connection sends and which the account owner
// puts in the trust policy of the Rackwalk_AWS_Role.
//
// - The value is 32 random bytes as base64url, 43 characters, which STS accepts (2 to 1,224
//   characters of `[\w+=,.@:\/-]`).
// - It is generated at the first `get()` and kept in the `deployment_value` table under
//   `aws-external-id`. `Storage.ensureDeploymentValue` inserts and reads in one transaction, so two
//   first reads, also from two storages over one file, give one value, and every later read and a
//   restart over the same file return that value.
// - It is not a secret, but this module logs nothing and callers do not log it.
import { randomBytes } from "node:crypto";
import type { Clock } from "../adapters/runtime.js";
import type { Storage } from "../storage/storage.js";

/** The name of the ExternalId in the `deployment_value` table. */
export const EXTERNAL_ID_NAME = "aws-external-id";

/** The number of random bytes of the ExternalId. */
export const EXTERNAL_ID_BYTES = 32;

export interface ExternalIdStoreOptions {
  readonly storage: Pick<Storage, "loadDeploymentValue" | "ensureDeploymentValue">;
  readonly clock: Clock;
  /** Draws the random bytes of the value; `crypto.randomBytes` by default. */
  readonly randomBytes?: (size: number) => Buffer;
}

export class ExternalIdStore {
  readonly #storage: ExternalIdStoreOptions["storage"];
  readonly #clock: Clock;
  readonly #randomBytes: (size: number) => Buffer;
  #value: string | undefined;

  constructor(options: ExternalIdStoreOptions) {
    this.#storage = options.storage;
    this.#clock = options.clock;
    this.#randomBytes = options.randomBytes ?? randomBytes;
  }

  /** The deployment's ExternalId, generated and stored at the first call. */
  get(): string {
    if (this.#value !== undefined) {
      return this.#value;
    }
    const stored =
      this.#storage.loadDeploymentValue(EXTERNAL_ID_NAME) ??
      this.#storage.ensureDeploymentValue(
        EXTERNAL_ID_NAME,
        this.#randomBytes(EXTERNAL_ID_BYTES).toString("base64url"),
        this.#clock.now(),
      );
    this.#value = stored;
    return stored;
  }
}
