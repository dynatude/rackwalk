// The Production_Adapters of the build (administration design.md, design choices 2, 10, and 11;
// administration Req 2.1, 2.9). `PRODUCTION_ADAPTER_CONSTRUCTORS` holds the constructors of `aws`
// and `azure`, which the entry point passes to `createBackend` beside
// `DEFAULT_ADAPTER_CONSTRUCTORS`, so that a Backend_Configuration can name both.
// `DEFAULT_ADAPTER_CONSTRUCTORS` keeps the Simulated_Adapter only, so a caller that passes no
// constructors gets no Production_Adapter. `PRODUCTION_CLOUD_SIGN_IN_FLOWS` holds the Cloud_Sign_In
// flows of `aws` and `azure`, which the entry point passes to `createBackend` beside
// `DEFAULT_CLOUD_SIGN_IN_FLOWS`.
//
// Where the Backend_Configuration names the Rackwalk_Entra_App (keyless-connections design
// choices 4, 12, and 13), `createBackend` resolves its credential at startup and replaces the
// `azure` constructor and flow with those of `entraAppProductionAdapters`: Always_On reads through
// the app's client credentials, and every Azure Cloud_Sign_In runs through the app.

import type { ResolvedEntraApp } from "../config/load-config.js";
import { awsAdapterConstructor } from "./aws/registration.js";
import { AWS_CLOUD_SIGN_IN_FLOW } from "./aws/sign-in-flow.js";
import { EntraAppCredentials } from "./azure/entra-app.js";
import { azureAdapterConstructor, azureAdapterRegistration } from "./azure/registration.js";
import { AZURE_CLOUD_SIGN_IN_FLOW, createAzureCloudSignInFlow } from "./azure/sign-in-flow.js";
import type { AdapterConstructors, CloudSignInFlows } from "./factory.js";
import { productionAdapterConstructor } from "./provider-support.js";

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

/** The `azure` constructor and flow that run through one Rackwalk_Entra_App. */
export interface EntraAppProductionAdapters {
  readonly constructors: AdapterConstructors;
  readonly cloudSignInFlows: CloudSignInFlows;
}

/**
 * The `azure` constructor and Cloud_Sign_In flow over the resolved Rackwalk_Entra_App
 * (keyless-connections design choices 12 and 13), which `createBackend` merges over the ones it
 * was given.
 */
export function entraAppProductionAdapters(app: ResolvedEntraApp): EntraAppProductionAdapters {
  const credentials = new EntraAppCredentials(app);
  return Object.freeze({
    constructors: Object.freeze({
      azure: productionAdapterConstructor(azureAdapterRegistration({ entraApp: credentials })),
    }),
    cloudSignInFlows: Object.freeze({ azure: createAzureCloudSignInFlow({ entraApp: app }) }),
  });
}
