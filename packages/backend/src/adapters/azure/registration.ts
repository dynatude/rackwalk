// The registration of the Azure Production_Adapter (administration design.md, design choices 2, 12,
// and 13; administration Req 2.1, 2.3, 2.11). `productionAdapterConstructor` gives the adapter the
// Capability_Set that the Provider_Supports of the enabled Extensions cover for `azure`, and checks
// that the adapter exposes exactly it. The Azure Production_Adapter emits no Change_Events: the full
// refreshes keep the Inventory current (Req 2.11; design choice 13).
//
// The read mode follows the Connection_Kind (keyless-connections design choice 12; criteria 2.18,
// 3.13). An Always_On Cloud_Connection reads through the Rackwalk_Entra_App in the tenant and
// subscription of its `cloudSignIn.options`. A Stored_Key Cloud_Connection and a Backend_Configuration
// Cloud_Connection, which has no Connection_Kind, read with their service principal: the
// credentials that the adapter factory hands over as `context.credentials` and the client reads at
// each request (Req 2.7; design choice 18). Where the caller holds no credentials, the client finds
// none and its reads fail as an authentication error. A Quick_Connect Cloud_Connection reads the
// saved subscription with the token credential of its Reading_Cloud_Identity, which
// `context.readerSources` gives (design choice 7). The client talks to the Cloud_Connection's
// endpoint, the public ARM endpoint where unset.
import type { CloudConnection, CloudSignInDescriptor } from "@rackwalk/contract";
import type { CredentialSource, ReaderTokenCredential } from "../factory.js";
import { ProductionAdapter } from "../production-adapter.js";
import {
  type ProductionAdapterContext,
  type ProductionAdapterRegistration,
  productionAdapterConstructor,
} from "../provider-support.js";
import { AzureClient, type AzureReadAuth } from "./client.js";
import type { EntraAppCredentials } from "./entra-app.js";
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

/** The reader credential where the caller gives no reader sources: it gives no token. */
const NO_READER: ReaderTokenCredential = Object.freeze({
  getToken: async () => null,
  subscribe: () => () => {},
});

/** What the Azure registration is built from. */
export interface AzureAdapterOptions {
  /** The Rackwalk_Entra_App, where the Backend_Configuration names one. */
  readonly entraApp?: EntraAppCredentials | undefined;
}

/** A text option of the Cloud_Sign_In settings, where it is a non-empty string. */
function textOption(connection: CloudConnection, name: string): string | undefined {
  const value = connection.cloudSignIn?.options[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/**
 * The read mode of an Azure Cloud_Connection (keyless-connections design choice 12): the
 * Rackwalk_Entra_App in the saved tenant and subscription for Always_On, the service principal of
 * the Cloud_Connection's credentials otherwise.
 */
export function azureReadAuth(
  connection: CloudConnection,
  context: Pick<ProductionAdapterContext, "credentials" | "readerSources">,
  options: AzureAdapterOptions = {},
): AzureReadAuth {
  if (connection.connectionKind === "always-on") {
    // The tenant and subscription are saved as read credentials (design choice 3); the
    // Cloud_Sign_In options can name them as well.
    return {
      kind: "entra-app",
      app: options.entraApp,
      tenantId: textOption(connection, "tenantId"),
      subscriptionId: textOption(connection, "subscriptionId"),
      ...(context.credentials !== undefined ? { credentials: context.credentials } : {}),
    };
  }
  if (connection.connectionKind === "quick-connect") {
    // The Reading_Cloud_Identity's ARM token, asked for at each call (design choice 7).
    const credential = context.readerSources?.azure(connection.id) ?? NO_READER;
    return {
      kind: "reader",
      credential,
      subscriptionId: textOption(connection, "subscriptionId") ?? "",
      subscribe: (listener) => credential.subscribe(listener),
    };
  }
  return { kind: "service-principal", credentials: context.credentials ?? NO_CREDENTIALS };
}

/** How administration registers the Azure Production_Adapter with the deployment's settings. */
export function azureAdapterRegistration(
  options: AzureAdapterOptions = {},
): ProductionAdapterRegistration {
  return Object.freeze({
    adapterType: "azure",
    changeEvents: false,
    create: (connection: CloudConnection, context: ProductionAdapterContext) =>
      new ProductionAdapter({
        connection,
        context,
        client: new AzureClient({
          auth: azureReadAuth(connection, context, options),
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
}

/** How administration registers the Azure Production_Adapter without a Rackwalk_Entra_App. */
export const AZURE_ADAPTER_REGISTRATION: ProductionAdapterRegistration = azureAdapterRegistration();

/** The adapter factory's constructor for `azure`, without a Rackwalk_Entra_App. */
export const azureAdapterConstructor = productionAdapterConstructor(AZURE_ADAPTER_REGISTRATION);
