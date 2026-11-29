// An Inventory_Service over one AWS or Azure Cloud_Connection whose Production_Adapter reads from
// the fake SDK of `mock-aws-client.ts` or the fake ARM APIs of `mock-azure-client.ts`
// (generic-resources tasks.md, task 7.7).
//
// The adapter type is registered through `productionAdapterConstructor` with the registration of
// `adapters/aws/registration.ts` or `adapters/azure/registration.ts`, and with the registration's
// `create` replaced by one that builds the same Production_Adapter, Azure's case-insensitive
// provider-id comparison included, over the fake instead of the real SDK. The Backend_Configuration
// loads through `validateConfig` with the default Extension modules, and the credentials come from
// the Cloud_Connection's Secret_References through the environment, as in production. The service
// runs on the system time sources; `tick` makes one full read.
import type { ConnectionId } from "@rackwalk/contract";
import { AwsClient } from "../../src/adapters/aws/client.js";
import { AWS_ADAPTER_REGISTRATION } from "../../src/adapters/aws/registration.js";
import { AWS_CLOUD_SIGN_IN } from "../../src/adapters/aws/sign-in-flow.js";
import { AzureClient } from "../../src/adapters/azure/client.js";
import {
  AZURE_ADAPTER_REGISTRATION,
  AZURE_CLOUD_SIGN_IN,
} from "../../src/adapters/azure/registration.js";
import type { AdapterConstructors, CredentialSource } from "../../src/adapters/factory.js";
import { ProductionAdapter } from "../../src/adapters/production-adapter.js";
import { productionAdapterConstructor } from "../../src/adapters/provider-support.js";
import { systemAdapterRuntime } from "../../src/adapters/runtime.js";
import { SecretResolver } from "../../src/config/secrets.js";
import { startupFaultReport, validateConfig } from "../../src/config/validate-config.js";
import { EXTENSION_MODULES } from "../../src/extensions/modules.js";
import { InventoryService } from "../../src/inventory/inventory-service.js";
import { withAccessAndAudit } from "./access-config.js";
import type { MockAwsSdk } from "./mock-aws-client.js";
import { AZURE_MOCK_SUBSCRIPTION, type MockAzureApis } from "./mock-azure-client.js";

/** The identifier of the one Cloud_Connection. */
export const PRODUCTION_CONNECTION = "production" as ConnectionId;

/** The credential values that the environment holds for the Secret_References. */
const ENV: Readonly<Record<string, string>> = {
  AWS_KEY_ID: "AKIA-generic-resources-7-7",
  AWS_SECRET_KEY: "aws-secret-generic-resources-7-7",
  AZURE_TENANT: "00000000-0000-4000-8000-000000000077",
  AZURE_CLIENT: "rackwalk-reader",
  AZURE_SECRET: "azure-secret-generic-resources-7-7",
  AZURE_SUBSCRIPTION: AZURE_MOCK_SUBSCRIPTION,
};

const CREDENTIALS = {
  aws: {
    accessKeyId: { secretRef: { env: "AWS_KEY_ID" } },
    secretAccessKey: { secretRef: { env: "AWS_SECRET_KEY" } },
  },
  azure: {
    tenantId: { secretRef: { env: "AZURE_TENANT" } },
    clientId: { secretRef: { env: "AZURE_CLIENT" } },
    clientSecret: { secretRef: { env: "AZURE_SECRET" } },
    subscriptionId: { secretRef: { env: "AZURE_SUBSCRIPTION" } },
  },
} as const;

const NO_CREDENTIALS: CredentialSource = { current: () => undefined };

/** The fake that the Production_Adapter reads from. */
export type ProductionFake =
  | { readonly adapterType: "aws"; readonly mock: MockAwsSdk }
  | { readonly adapterType: "azure"; readonly mock: MockAzureApis };

function constructorsOf(fake: ProductionFake): AdapterConstructors {
  if (fake.adapterType === "aws") {
    return {
      aws: productionAdapterConstructor({
        ...AWS_ADAPTER_REGISTRATION,
        create: (connection, context) =>
          new ProductionAdapter({
            connection,
            context,
            client: new AwsClient({
              credentials: context.credentials ?? NO_CREDENTIALS,
              sdk: fake.mock.sdk,
              clock: context.runtime.clock,
            }),
            cloudSignIn: AWS_CLOUD_SIGN_IN,
          }),
      }),
    };
  }
  return {
    azure: productionAdapterConstructor({
      ...AZURE_ADAPTER_REGISTRATION,
      create: (connection, context) =>
        new ProductionAdapter({
          connection,
          context,
          client: new AzureClient({
            credentials: context.credentials ?? NO_CREDENTIALS,
            endpoint: connection.endpoint,
            createApis: fake.mock.createApis,
            clock: context.runtime.clock,
          }),
          cloudSignIn: AZURE_CLOUD_SIGN_IN,
          // As the Azure registration does (generic-resources design choice 10).
          providerIdComparison: "case-insensitive",
        }),
    }),
  };
}

/**
 * A loaded Inventory_Service with the one Cloud_Connection `PRODUCTION_CONNECTION` of the fake's
 * adapter type, which leaves out the given resource types.
 */
export async function productionInventory(
  fake: ProductionFake,
  excludedResourceTypes: readonly string[] = [],
): Promise<InventoryService> {
  const result = validateConfig(
    withAccessAndAudit({
      cloudConnections: [
        {
          id: PRODUCTION_CONNECTION,
          name: `${fake.adapterType} production`,
          adapterType: fake.adapterType,
          credentials: CREDENTIALS[fake.adapterType],
          excludedResourceTypes,
        },
      ],
    }),
    EXTENSION_MODULES,
    { plainHttpForTests: true },
  );
  if (!result.ok) {
    throw new Error(`expected the configuration to load:\n${startupFaultReport(result.faults)}`);
  }
  const service = new InventoryService({
    registry: result.config.registry,
    runtime: systemAdapterRuntime(),
    secrets: new SecretResolver({ env: ENV }),
    constructors: constructorsOf(fake),
  });
  const loaded = await service.load(result.config.cloudConnections);
  if (!loaded.ok) {
    throw new Error(`expected the Cloud_Connection to load:\n${startupFaultReport(loaded.faults)}`);
  }
  return service;
}
