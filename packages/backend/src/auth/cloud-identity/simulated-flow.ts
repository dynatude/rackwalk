// The simulated Cloud_Sign_In of the Simulated_Adapter (access-and-audit design.md, design
// choice 10; Req 3.2, 3.3; vm-operations Requirement 1, criterion 2).
//
// The simulated flow asks the User for nothing: `begin` answers `connected` at once with the
// Cloud_Identity name `Simulated identity of <displayed name>`, no expiry, and credentials that
// carry the User's identity and Identity_Provider groups. vm-operations reads them through
// `simulatedCloudIdentityOf` for its simulated permission rule. The credentials never expire, so
// the flow offers no renewal, and there is nothing at a provider to revoke.
import { SIMULATED_CLOUD_SIGN_IN } from "../../adapters/simulated/simulated-adapter.js";
import { CloudCredentials } from "./credentials.js";
import type {
  CloudSignInContext,
  CloudSignInFlow,
  CloudSignInStep,
  CloudSignInUserIdentity,
} from "./flow.js";

/** What the credentials of a simulated Cloud_Identity carry. */
export interface SimulatedCloudIdentity {
  /** The User who connected the Cloud_Identity. */
  readonly user: CloudSignInUserIdentity;
  /** The User's Identity_Provider groups at sign-in. */
  readonly groups: readonly string[];
}

/** The credentials of a simulated Cloud_Identity; they print as `[redacted]` like every other. */
export class SimulatedCloudCredentials extends CloudCredentials<SimulatedCloudIdentity> {}

/** The User and groups that simulated credentials carry, or none for other credentials. */
export function simulatedCloudIdentityOf(
  credentials: CloudCredentials,
): SimulatedCloudIdentity | undefined {
  return credentials instanceof SimulatedCloudCredentials ? credentials.reveal() : undefined;
}

/** The Cloud_Identity name of the simulated flow for a User with the displayed name given. */
export function simulatedIdentityName(displayName: string): string {
  return `Simulated identity of ${displayName}`;
}

function connectedStep(ctx: CloudSignInContext): CloudSignInStep {
  const identity: SimulatedCloudIdentity = Object.freeze({
    user: Object.freeze({
      issuer: ctx.user.issuer,
      subject: ctx.user.subject,
      displayName: ctx.user.displayName,
    }),
    groups: Object.freeze([...ctx.groups]),
  });
  return {
    kind: "connected",
    identityName: simulatedIdentityName(ctx.user.displayName),
    credentials: new SimulatedCloudCredentials(identity),
    renewable: false,
  };
}

/** The reason of a step that the simulated flow never asks for. */
const NO_PROVIDER_STEP_REASON =
  "The simulated cloud sign-in completes at once and expects no reply from a provider.";

/** The Cloud_Sign_In flow of every Cloud_Connection of the Simulated_Adapter. */
export const SIMULATED_CLOUD_SIGN_IN_FLOW: CloudSignInFlow = Object.freeze({
  descriptor: SIMULATED_CLOUD_SIGN_IN,
  begin(ctx: CloudSignInContext): Promise<CloudSignInStep> {
    return Promise.resolve(connectedStep(ctx));
  },
  callback(): Promise<CloudSignInStep> {
    return Promise.resolve({ kind: "failed", reason: NO_PROVIDER_STEP_REASON });
  },
});
