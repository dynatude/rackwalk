// The input of the `AssumeRole` that the AWS client sends for a Cloud_Connection with a `roleArn`
// (keyless-connections design choices 10 and 11; criteria 2.15 and 3.4).
//
// - A saved Cloud_Connection, of any Connection_Kind, sends the deployment's ExternalId and a role
//   session name that holds its identifier, so the connected account's CloudTrail can tell the
//   Cloud_Connections apart and its trust policy can require the ExternalId.
// - A Backend_Configuration Cloud_Connection keeps its input: the session name `rackwalk-read`, and
//   an ExternalId only where its credentials name an `externalId` Secret_Reference.
//
// Pure, apart from the deployment's ExternalId, which it asks for only for a saved Cloud_Connection,
// so that a configured Cloud_Connection never makes the ExternalIdStore generate the value.
import { createHash } from "node:crypto";
import type { ConnectionId } from "@rackwalk/contract";
import type { SecretValue } from "../../config/secrets.js";

/** The role session name of every Backend_Configuration Cloud_Connection. */
export const CONFIGURED_ROLE_SESSION_NAME = "rackwalk-read";

/** The prefix of the role session name of a saved Cloud_Connection. */
const SESSION_PREFIX = "rackwalk-";

/** The role session names that STS accepts. */
const SESSION_NAME_PATTERN = /^[\w+=,.@-]{2,64}$/;

/** A character that STS does not accept in a role session name. */
const SESSION_NAME_OTHER = /[^\w+=,.@-]/;

/** How many characters of the identifier a shortened session name keeps. */
const KEPT_CHARACTERS = 42;

/** How many hex digits of SHA-256(identifier) a shortened session name ends with. */
const HASH_DIGITS = 12;

/** Where a Cloud_Connection comes from: saved through administration, or the Backend_Configuration. */
export type AssumeRoleOrigin =
  | { readonly kind: "saved"; readonly id: ConnectionId }
  | { readonly kind: "configured"; readonly id: ConnectionId };

/** The fields of the `AssumeRoleCommand` input that Rackwalk sets. */
export interface AssumeRoleInput {
  readonly RoleArn: string;
  readonly RoleSessionName: string;
  readonly ExternalId?: string;
}

/**
 * The role session name of a saved Cloud_Connection: `rackwalk-<id>` where that matches
 * `[\w+=,.@-]{2,64}`, and otherwise `rackwalk-<the first 42 characters of id, each character that
 * STS does not accept replaced by "-">-<the first 12 hex digits of SHA-256(id)>`, at most 64
 * characters.
 */
export function roleSessionName(id: string): string {
  const plain = `${SESSION_PREFIX}${id}`;
  if (SESSION_NAME_PATTERN.test(plain)) return plain;
  const kept = Array.from(id)
    .slice(0, KEPT_CHARACTERS)
    .map((character) => (SESSION_NAME_OTHER.test(character) ? "-" : character))
    .join("");
  const hash = createHash("sha256").update(id, "utf8").digest("hex").slice(0, HASH_DIGITS);
  return `${SESSION_PREFIX}${kept}-${hash}`;
}

/**
 * The `AssumeRoleCommand` input of a Cloud_Connection, or `undefined` where its credentials name no
 * `roleArn`. `deploymentExternalId` is called only for a saved Cloud_Connection, and a saved
 * Cloud_Connection without it is a wiring error.
 */
export function assumeRoleInput(
  origin: AssumeRoleOrigin,
  values: Readonly<Record<string, SecretValue>>,
  deploymentExternalId: (() => string) | undefined,
): AssumeRoleInput | undefined {
  const roleArn = values.roleArn?.reveal();
  if (roleArn === undefined) return undefined;
  if (origin.kind === "saved") {
    if (deploymentExternalId === undefined) {
      throw new Error("A saved AWS Cloud_Connection needs the deployment's ExternalId.");
    }
    return {
      RoleArn: roleArn,
      RoleSessionName: roleSessionName(origin.id),
      ExternalId: deploymentExternalId(),
    };
  }
  const externalId = values.externalId?.reveal();
  return {
    RoleArn: roleArn,
    RoleSessionName: CONFIGURED_ROLE_SESSION_NAME,
    ...(externalId !== undefined ? { ExternalId: externalId } : {}),
  };
}
