// The Production_Adapters of the build (administration design.md, design choices 2, 10, and 11;
// administration Req 2.1, 2.9). `PRODUCTION_ADAPTER_CONSTRUCTORS` holds the constructors of `aws`
// and `azure`, which the entry point passes to `createBackend` beside
// `DEFAULT_ADAPTER_CONSTRUCTORS`, so that a Backend_Configuration can name both.
// `DEFAULT_ADAPTER_CONSTRUCTORS` keeps the Simulated_Adapter only, so a caller that passes no
// constructors gets no Production_Adapter. `PRODUCTION_CLOUD_SIGN_IN_FLOWS` holds the Cloud_Sign_In
// flows of `aws` and `azure`, which the entry point passes to `createBackend` beside
// `DEFAULT_CLOUD_SIGN_IN_FLOWS`.

import { awsAdapterConstructor } from "./aws/registration.js";
import { AWS_CLOUD_SIGN_IN_FLOW } from "./aws/sign-in-flow.js";
import { azureAdapterConstructor } from "./azure/registration.js";
import { AZURE_CLOUD_SIGN_IN_FLOW } from "./azure/sign-in-flow.js";
import type { AdapterConstructors, CloudSignInFlows } from "./factory.js";

/** The constructors of the AWS and Azure Production_Adapters. */
export const PRODUCTION_ADAPTER_CONSTRUCTORS: AdapterConstructors = Object.freeze({
  aws: awsAdapterConstructor,
  azure: azureAdapterConstructor,
});

/** The Cloud_Sign_In flows of the AWS and Azure Production_Adapters. */
export const PRODUCTION_CLOUD_SIGN_IN_FLOWS: CloudSignInFlows = Object.freeze({
  aws: AWS_CLOUD_SIGN_IN_FLOW,
  azure: AZURE_CLOUD_SIGN_IN_FLOW,
});
