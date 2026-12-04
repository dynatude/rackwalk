// The registration of the AWS Production_Adapter (administration design.md, design choices 2, 12,
// and 13; administration Req 2.1, 2.3, 2.11). `productionAdapterConstructor` gives the adapter the
// Capability_Set that the Provider_Supports of the enabled Extensions cover for `aws`, and checks
// that the adapter exposes exactly it. The AWS Production_Adapter emits no Change_Events: the full
// refreshes keep the Inventory current (Req 2.11; design choice 13).
//
// The read client is built from the Cloud_Connection's credentials, which the adapter factory hands
// over as `context.credentials` and the client reads before each request (Req 2.7). Where the caller
// holds no credentials, the client finds none and its reads fail as an authentication error. The
// client's `AssumeRole` is that of a saved Cloud_Connection, with the deployment's ExternalId from
// `context.deploymentExternalId`, or of a Backend_Configuration one (keyless-connections 2.15).
import type { CloudConnection } from "@rackwalk/contract";
import type { CredentialSource } from "../factory.js";
import { ProductionAdapter } from "../production-adapter.js";
import {
  type ProductionAdapterContext,
  type ProductionAdapterRegistration,
  productionAdapterConstructor,
} from "../provider-support.js";
import { type AwsAssumeRoleInput, AwsClient } from "./client.js";
import { awsOperationClient } from "./operation-client.js";
import { AWS_CLOUD_SIGN_IN } from "./sign-in-flow.js";

/** A credential source that holds no value. */
const NO_CREDENTIALS: CredentialSource = Object.freeze({ current: () => undefined });

/**
 * The origin of the Cloud_Connection's `AssumeRole` (keyless-connections criteria 2.15 and 3.4):
 * saved where it has a Connection_Kind, which exactly the saved AWS and Azure Cloud_Connections
 * have, and configured otherwise. A saved one sends the ExternalIdStore's value.
 */
function assumeRoleOf(
  connection: CloudConnection,
  context: ProductionAdapterContext,
): AwsAssumeRoleInput {
  if (connection.connectionKind === undefined) {
    return { origin: { kind: "configured", id: connection.id } };
  }
  return {
    origin: { kind: "saved", id: connection.id },
    ...(context.deploymentExternalId !== undefined
      ? { deploymentExternalId: context.deploymentExternalId }
      : {}),
  };
}

/**
 * The read source of the Cloud_Connection: for Quick_Connect, the role credentials of its
 * Reading_Cloud_Identity, which `context.readerSources` gives (keyless-connections design
 * choice 7); otherwise the Cloud_Connection's own credentials.
 */
function readSourceOf(
  connection: CloudConnection,
  context: ProductionAdapterContext,
): CredentialSource {
  if (connection.connectionKind === "quick-connect") {
    return context.readerSources?.aws(connection.id) ?? NO_CREDENTIALS;
  }
  return context.credentials ?? NO_CREDENTIALS;
}

/** How administration registers the AWS Production_Adapter. */
export const AWS_ADAPTER_REGISTRATION: ProductionAdapterRegistration = Object.freeze({
  adapterType: "aws",
  changeEvents: false,
  create: (connection: CloudConnection, context: ProductionAdapterContext) =>
    new ProductionAdapter({
      connection,
      context,
      client: new AwsClient({
        credentials: readSourceOf(connection, context),
        clock: context.runtime.clock,
        assumeRole: assumeRoleOf(connection, context),
      }),
      cloudSignIn: AWS_CLOUD_SIGN_IN,
      // Operations sign with the User's Cloud_Identity (vm-operations Req 6.1).
      operationClientFor: (credentials) => awsOperationClient(credentials),
    }),
});

/** The adapter factory's constructor for `aws`. */
export const awsAdapterConstructor = productionAdapterConstructor(AWS_ADAPTER_REGISTRATION);
