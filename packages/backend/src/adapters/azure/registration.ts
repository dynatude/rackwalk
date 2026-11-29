// The registration of the Azure Production_Adapter (administration design.md, design choices 2, 12,
// and 13; administration Req 2.1, 2.3, 2.11). `productionAdapterConstructor` gives the adapter the
// Capability_Set that the Provider_Supports of the enabled Extensions cover for `azure`, and checks
// that the adapter exposes exactly it. The Azure Production_Adapter emits no Change_Events: the full
// refreshes keep the Inventory current (Req 2.11; design choice 13).
//
// The read client is built from the Cloud_Connection's credentials, which the adapter factory hands
// over as `context.credentials` and the client reads at each request, and from the Cloud_Connection's
// endpoint, the public ARM endpoint where unset (Req 2.7; design choice 18). Where the caller holds
// no credentials, the client finds none and its reads fail as an authentication error.
import type { CloudConnection, CloudSignInDescriptor } from "@rackwalk/contract";
import type { CredentialSource } from "../factory.js";
import { ProductionAdapter } from "../production-adapter.js";
import {
  type ProductionAdapterContext,
  type ProductionAdapterRegistration,
  productionAdapterConstructor,
} from "../provider-support.js";
import { AzureClient } from "./client.js";
import { azureOperationClient } from "./operation-client.js";

/**
 * The Cloud_Sign_In of the Azure Production_Adapter (design choice 11). The adapter factory
 * reports the registered flow's descriptor in its place, or none where no flow is registered.
 */
export const AZURE_CLOUD_SIGN_IN: CloudSignInDescriptor = Object.freeze({
  method: "provider",
  displayName: "Microsoft Entra ID",
});

/** A credential source that holds no value. */
const NO_CREDENTIALS: CredentialSource = Object.freeze({ current: () => undefined });

/** How administration registers the Azure Production_Adapter. */
export const AZURE_ADAPTER_REGISTRATION: ProductionAdapterRegistration = Object.freeze({
  adapterType: "azure",
  changeEvents: false,
  create: (connection: CloudConnection, context: ProductionAdapterContext) =>
    new ProductionAdapter({
      connection,
      context,
      client: new AzureClient({
        credentials: context.credentials ?? NO_CREDENTIALS,
        endpoint: connection.endpoint,
        clock: context.runtime.clock,
      }),
      cloudSignIn: AZURE_CLOUD_SIGN_IN,
      // Azure resource ids are case-insensitive (generic-resources design.md, design choice 10).
      providerIdComparison: "case-insensitive",
      // Operations use the User's Cloud_Identity token (vm-operations Req 6.1).
      operationClientFor: (credentials) =>
        azureOperationClient(credentials, {
          endpoint: connection.endpoint,
          clock: context.runtime.clock,
          timers: context.runtime.timers,
        }),
    }),
});

/** The adapter factory's constructor for `azure`. */
export const azureAdapterConstructor = productionAdapterConstructor(AZURE_ADAPTER_REGISTRATION);
