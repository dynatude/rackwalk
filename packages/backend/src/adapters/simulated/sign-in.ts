// The Cloud_Sign_In descriptor of the Simulated_Adapter. It sits in its own module so that the
// simulated Cloud_Sign_In flow (`auth/cloud-identity/simulated-flow.ts`) and the simulated
// Operations, which read that flow's credentials, import each other without a cycle through
// `simulated-adapter.ts`.
import type { CloudSignInDescriptor } from "@rackwalk/contract";

/** The Cloud_Sign_In of the Simulated_Adapter: a simulated Cloud_Identity for each User. */
export const SIMULATED_CLOUD_SIGN_IN: CloudSignInDescriptor = Object.freeze({
  method: "simulated",
  displayName: "Simulated sign-in",
});
