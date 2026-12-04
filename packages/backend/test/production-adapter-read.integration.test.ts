// Production_Adapter read integration test (administration tasks.md, task 12.6; design.md,
// "ProductionAdapter (backend)" and Testing Strategy; Req 1.18, 2.1, 2.2, 2.4, 2.5, 2.6, 2.19,
// 2.20, 2.24, 2.25).
//
// The whole backend runs in-process through `createSignedInBackend`, with two Cloud_Connections of
// the provider under test: one whose reads the provider answers and one whose VM read the provider
// refuses for lack of permission. The adapter types `aws` and `azure` are the registrations of
// `adapters/aws/registration.ts` and `adapters/azure/registration.ts`, through the adapter
// factory's `productionAdapterConstructor`, with one change: the read client gets the fake SDK of
// `test/support/mock-aws-client.ts` or the fake ARM APIs of `test/support/mock-azure-client.ts`,
// so no request leaves the process. The credentials come from the Backend_Configuration's
// Secret_References through the factory's credential source, as in production.
//
// Covered, after the first full refresh: the Inventory holds the provider's VMs with their Regions
// and zones (one named after the Region where the provider gives none), no Host and no
// Hosting_Association, the mapped status and Power_State (Unknown for a state of no table row),
// and only the Regions that hold an entity, which are the Data_Halls; the reads used the
// Cloud_Connection's credentials; the refused read completes without making the Cloud_Connection
// Unavailable, leaves out the items of the refused request, and gives one incomplete-data record
// with the Cloud_Connection, the VM kind, and, where the refused request reads one Region, that
// Region, which `GET /api/admin/records` shows to an Administrator.
import {
  type AdminRecordsResponse,
  COMPUTE_KINDS,
  type ConnectionId,
  type Entity,
  type HealthStatus,
  type PowerState,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import { GENERIC_KINDS } from "@rackwalk/extension-generic";
import { afterEach, describe, expect, it } from "vitest";
import { AwsClient } from "../src/adapters/aws/client.js";
import { AWS_ADAPTER_REGISTRATION } from "../src/adapters/aws/registration.js";
import { AWS_CLOUD_SIGN_IN } from "../src/adapters/aws/sign-in-flow.js";
import { AzureClient } from "../src/adapters/azure/client.js";
import {
  AZURE_ADAPTER_REGISTRATION,
  AZURE_CLOUD_SIGN_IN,
} from "../src/adapters/azure/registration.js";
import type { AdapterConstructors, CredentialSource } from "../src/adapters/factory.js";
import { ProductionAdapter } from "../src/adapters/production-adapter.js";
import { productionAdapterConstructor } from "../src/adapters/provider-support.js";
import { SYSTEM_CLOCK } from "../src/adapters/runtime.js";
import { ADMIN_ROUTES } from "../src/administration/routes.js";
import type { BackendProblem } from "../src/backend.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
import {
  type ProviderInstance,
  toAwsMockInstances,
  toAzureMockWorld,
} from "./support/arb/provider.js";
import { type MockAwsSdk, mockAwsSdk, refuseOperations } from "./support/mock-aws-client.js";
import {
  AZURE_MOCK_SUBSCRIPTION,
  type MockAzureApis,
  mockAzureApis,
  refuseApis,
} from "./support/mock-azure-client.js";
import { createSignedInBackend, type SignedInBackend } from "./support/signed-in-backend.js";

const READABLE = "readable" as ConnectionId;
const REFUSED = "refused" as ConnectionId;

/** The Region whose VM read the provider refuses on the AWS connection `REFUSED`. */
const REFUSED_REGION = "westeurope";

/** The credential values that the environment holds for the Secret_References. */
const ENV: Readonly<Record<string, string>> = {
  AWS_KEY_ID: "AKIA-integration-12-6",
  AWS_SECRET_KEY: "aws-secret-integration-12-6",
  AZURE_TENANT: "00000000-0000-4000-8000-000000000126",
  AZURE_CLIENT: "rackwalk-reader",
  AZURE_SECRET: "azure-secret-integration-12-6",
  AZURE_SUBSCRIPTION: AZURE_MOCK_SUBSCRIPTION,
};

const NO_CREDENTIALS: CredentialSource = { current: () => undefined };

// ---------------------------------------------------------------------------------------------
// The machines, as both providers report them
// ---------------------------------------------------------------------------------------------

/** What the Inventory holds for one machine. */
interface Expected {
  readonly region: string;
  readonly zone: string;
  readonly powerState: PowerState;
  readonly status: HealthStatus;
  readonly canSuspend: boolean;
}

interface Machine {
  readonly instance: ProviderInstance;
  /** Per provider; `undefined` where the provider's report is no VM. */
  readonly aws: Expected | undefined;
  readonly azure: Expected;
}

function machine(
  index: number,
  region: string,
  zone: ProviderInstance["zone"],
  hibernationEnabled: boolean,
  aws: Omit<ProviderInstance["aws"], "instanceId">,
  azure: Omit<ProviderInstance["azure"], "resourceGroup" | "name">,
  expected: {
    readonly aws: Omit<Expected, "region" | "canSuspend"> | undefined;
    readonly azure: Omit<Expected, "region" | "canSuspend">;
  },
): Machine {
  const complete = (part: Omit<Expected, "region" | "canSuspend">): Expected => ({
    ...part,
    region,
    canSuspend: hibernationEnabled,
  });
  return {
    instance: {
      region,
      zone,
      hibernationEnabled,
      aws: { ...aws, instanceId: `i-${index.toString(16).padStart(17, "0")}` },
      azure: { ...azure, resourceGroup: "rg-integration", name: `vm-${index}` },
    },
    aws: expected.aws === undefined ? undefined : complete(expected.aws),
    azure: complete(expected.azure),
  };
}

const MACHINES: readonly Machine[] = [
  // Running, healthy, in a zone, with hibernation enabled.
  machine(
    0,
    "eu-west-1",
    { aws: "eu-west-1a", azure: "1" },
    true,
    {
      stateName: "running",
      stateReasonCode: undefined,
      status: { instanceCheck: "ok", systemCheck: "ok", ebsCheck: "ok", events: [] },
    },
    {
      powerStateCode: "PowerState/running",
      hibernated: false,
      availability: { availabilityState: "Available" },
    },
    {
      aws: { zone: "eu-west-1a", powerState: "Running", status: "ok" },
      azure: { zone: "1", powerState: "Running", status: "ok" },
    },
  ),
  // Hibernated, with a failed check or an unplanned outage.
  machine(
    1,
    "eu-west-1",
    { aws: "eu-west-1b", azure: "2" },
    true,
    {
      stateName: "stopped",
      stateReasonCode: "Client.UserInitiatedHibernate",
      status: { instanceCheck: "impaired", systemCheck: "ok", events: [] },
    },
    {
      powerStateCode: "PowerState/deallocated",
      hibernated: true,
      availability: { availabilityState: "Unavailable", reasonType: "Unplanned" },
    },
    {
      aws: { zone: "eu-west-1b", powerState: "Suspended", status: "fault" },
      azure: { zone: "2", powerState: "Suspended", status: "fault" },
    },
  ),
  // In transition, in no zone, with a scheduled event or a degraded status.
  machine(
    2,
    REFUSED_REGION,
    undefined,
    false,
    {
      stateName: "pending",
      stateReasonCode: undefined,
      status: { events: [{ code: "system-reboot", description: "Scheduled reboot" }] },
    },
    {
      powerStateCode: "PowerState/starting",
      hibernated: false,
      availability: { availabilityState: "Degraded" },
    },
    {
      aws: { zone: REFUSED_REGION, powerState: "Pending", status: "warning" },
      azure: { zone: REFUSED_REGION, powerState: "Pending", status: "warning" },
    },
  ),
  // Stopped by the customer, in no zone, without a status record or unavailable through a
  // customer action.
  machine(
    3,
    REFUSED_REGION,
    undefined,
    false,
    { stateName: "stopped", stateReasonCode: "Client.UserInitiatedShutdown", status: undefined },
    {
      powerStateCode: "PowerState/stopped",
      hibernated: false,
      availability: { availabilityState: "Unavailable", reasonType: "UserInitiated" },
    },
    {
      aws: { zone: REFUSED_REGION, powerState: "Stopped", status: "ok" },
      azure: { zone: REFUSED_REGION, powerState: "Stopped", status: "ok" },
    },
  ),
  // A power state of no table row, and no status at all.
  machine(
    4,
    REFUSED_REGION,
    { aws: "westeuropea", azure: "3" },
    false,
    { stateName: "rebooting-in-place", stateReasonCode: undefined, status: undefined },
    { powerStateCode: "PowerState/sleeping", hibernated: false, availability: undefined },
    {
      aws: { zone: "westeuropea", powerState: "Unknown", status: "ok" },
      azure: { zone: "3", powerState: "Unknown", status: "ok" },
    },
  ),
  // A terminated EC2 instance is no VM; the Azure machine is deallocated without hibernation.
  machine(
    5,
    "eu-west-1",
    { aws: "eu-west-1a", azure: "1" },
    false,
    { stateName: "terminated", stateReasonCode: undefined, status: undefined },
    { powerStateCode: "PowerState/deallocated", hibernated: false, availability: undefined },
    {
      aws: undefined,
      azure: { zone: "1", powerState: "Stopped", status: "ok" },
    },
  ),
];

const INSTANCES = MACHINES.map(({ instance }) => instance);

// ---------------------------------------------------------------------------------------------
// The providers
// ---------------------------------------------------------------------------------------------

interface Provider {
  readonly adapterType: "aws" | "azure";
  readonly credentials: Readonly<Record<string, { secretRef: { env: string } }>>;
  /** The adapter constructor over one fake per Cloud_Connection, and the fakes' request logs. */
  constructors(): { constructors: AdapterConstructors; fakes: Record<string, Fake> };
  /** The name under which the provider reports the machine. */
  nameOf(instance: ProviderInstance): string;
  expectedOf(entry: Machine): Expected | undefined;
  /** The Region that the refused request reads, where it reads one. */
  readonly refusedRegion: string | undefined;
  /** The credential values that the fake received from the Cloud_Connection. */
  credentialsUsed(fake: Fake): string[];
}

type Fake =
  | { readonly kind: "aws"; mock: MockAwsSdk }
  | { readonly kind: "azure"; mock: MockAzureApis };

const AWS: Provider = {
  adapterType: "aws",
  credentials: {
    accessKeyId: { secretRef: { env: "AWS_KEY_ID" } },
    secretAccessKey: { secretRef: { env: "AWS_SECRET_KEY" } },
  },
  constructors() {
    const fakes: Record<string, Fake> = {
      [READABLE]: { kind: "aws", mock: mockAwsSdk({ instances: toAwsMockInstances(INSTANCES) }) },
      [REFUSED]: {
        kind: "aws",
        mock: mockAwsSdk({
          instances: toAwsMockInstances(INSTANCES),
          refuse: refuseOperations(["DescribeInstances"], [REFUSED_REGION]),
        }),
      },
    };
    const aws = productionAdapterConstructor({
      ...AWS_ADAPTER_REGISTRATION,
      create: (connection, context) => {
        const fake = fakes[connection.id];
        if (fake?.kind !== "aws") throw new Error(`no AWS fake for ${connection.id}`);
        return new ProductionAdapter({
          connection,
          context,
          client: new AwsClient({
            credentials: context.credentials ?? NO_CREDENTIALS,
            sdk: fake.mock.sdk,
            clock: context.runtime.clock,
          }),
          cloudSignIn: AWS_CLOUD_SIGN_IN,
        });
      },
    });
    return { constructors: { aws }, fakes };
  },
  nameOf: (instance) => instance.aws.instanceId,
  expectedOf: (entry) => entry.aws,
  refusedRegion: REFUSED_REGION,
  credentialsUsed: (fake) =>
    fake.kind === "aws"
      ? fake.mock.requests.flatMap(({ credentials }) =>
          credentials === undefined ? [] : [credentials.accessKeyId, credentials.secretAccessKey],
        )
      : [],
};

const AZURE: Provider = {
  adapterType: "azure",
  credentials: {
    tenantId: { secretRef: { env: "AZURE_TENANT" } },
    clientId: { secretRef: { env: "AZURE_CLIENT" } },
    clientSecret: { secretRef: { env: "AZURE_SECRET" } },
    subscriptionId: { secretRef: { env: "AZURE_SUBSCRIPTION" } },
  },
  constructors() {
    const fakes: Record<string, Fake> = {
      [READABLE]: { kind: "azure", mock: mockAzureApis(toAzureMockWorld(INSTANCES)) },
      [REFUSED]: {
        kind: "azure",
        mock: mockAzureApis({
          ...toAzureMockWorld(INSTANCES),
          refuse: refuseApis(["virtualMachines.listAll"]),
        }),
      },
    };
    const azure = productionAdapterConstructor({
      ...AZURE_ADAPTER_REGISTRATION,
      create: (connection, context) => {
        const fake = fakes[connection.id];
        if (fake?.kind !== "azure") throw new Error(`no Azure fake for ${connection.id}`);
        return new ProductionAdapter({
          connection,
          context,
          client: new AzureClient({
            credentials: context.credentials ?? NO_CREDENTIALS,
            endpoint: connection.endpoint,
            createApis: fake.mock.createApis,
            servicePrincipalCredential: fake.mock.servicePrincipalCredential,
            clock: context.runtime.clock,
          }),
          cloudSignIn: AZURE_CLOUD_SIGN_IN,
        });
      },
    });
    return { constructors: { azure }, fakes };
  },
  nameOf: (instance) => instance.azure.name,
  expectedOf: (entry) => entry.azure,
  // The subscription-wide listing reads no single Region.
  refusedRegion: undefined,
  credentialsUsed: (fake) =>
    fake.kind === "azure"
      ? [
          ...fake.mock.servicePrincipals.flatMap((sp) => [
            sp.tenantId,
            sp.clientId,
            sp.clientSecret,
          ]),
          ...fake.mock.built.map((input) => input.subscriptionId),
        ]
      : [],
};

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const running: SignedInBackend[] = [];

afterEach(async () => {
  for (const signed of running.splice(0)) await signed.backend.stop();
});

/** Waits, on real time, until the condition holds; fails after `timeoutMs`. */
async function until(condition: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const begin = Date.now();
  while (!condition()) {
    if (Date.now() - begin > timeoutMs) throw new Error(`Timed out waiting until ${what}.`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

interface Run {
  readonly signed: SignedInBackend;
  readonly url: string;
  readonly fakes: Record<string, Fake>;
  readonly problems: BackendProblem[];
}

async function started(provider: Provider): Promise<Run> {
  const { constructors, fakes } = provider.constructors();
  const connection = (id: ConnectionId, name: string) => ({
    id,
    name,
    adapterType: provider.adapterType,
    credentials: provider.credentials,
  });
  const problems: BackendProblem[] = [];
  const signed = await createSignedInBackend(
    {
      storage: { sqlitePath: ":memory:" },
      cloudConnections: [
        connection(READABLE, `${provider.adapterType} readable`),
        connection(REFUSED, `${provider.adapterType} refused`),
      ],
    },
    EXTENSION_MODULES,
    SYSTEM_CLOCK,
    {
      listen: { host: "127.0.0.1", port: 0 },
      env: ENV,
      adapterConstructors: constructors,
      onProblem: (problem) => problems.push(problem),
    },
  );
  running.push(signed);
  const { url } = await signed.start();
  const { sync } = signed.backend;
  await until(
    () =>
      [READABLE, REFUSED].every(
        (id) => (sync.state(id)?.connectionStatus.lastSuccessfulRefresh ?? null) !== null,
      ),
    "both Cloud_Connections completed a full refresh",
  );
  return { signed, url, fakes, problems };
}

function inventoryOf(run: Run, id: ConnectionId) {
  const state = run.signed.backend.sync.state(id);
  if (state === undefined) throw new Error(`no WorldState for ${id}`);
  return state;
}

function statusOf(entity: Entity): unknown {
  return entity.healthSignals.find(({ name }) => name === STATUS_SIGNAL)?.value;
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe.each([AWS, AZURE])(
  "the $adapterType Production_Adapter's reads (task 12.6)",
  (provider) => {
    it("reads the VMs into the Inventory and records a refused read for Administrators", async () => {
      const run = await started(provider);

      // The readable Cloud_Connection: every VM of the provider, with its Region, zone, status,
      // and Power_State as the table gives (Req 2.2, 2.5, 2.6, 2.19, 2.20).
      const readable = inventoryOf(run, READABLE);
      // The Generic_Extension of the default modules adds the provider's other resources as
      // Generic_Resources; this test checks the VMs (generic-resources tests cover the rest).
      const entities = readable.inventory.entities.filter(
        ({ kind }) => kind !== GENERIC_KINDS.resource,
      );
      const expected = MACHINES.flatMap((entry) => {
        const vm = provider.expectedOf(entry);
        return vm === undefined ? [] : [{ name: provider.nameOf(entry.instance), ...vm }];
      });
      expect(entities.map(({ name }) => name).sort()).toEqual(
        expected.map(({ name }) => name).sort(),
      );
      for (const vm of expected) {
        const entity = entities.find(({ name }) => name === vm.name);
        expect(entity, vm.name).toBeDefined();
        if (entity === undefined) continue;
        expect(entity.kind, vm.name).toBe(COMPUTE_KINDS.vm);
        expect(entity.region, vm.name).toBe(vm.region);
        expect(entity.availabilityZone, vm.name).toBe(vm.zone);
        expect(statusOf(entity), vm.name).toBe(vm.status);
        expect(entity.fields, vm.name).toMatchObject({
          powerState: vm.powerState,
          canSuspend: vm.canSuspend,
        });
        // No Hosting_Association (Req 2.4).
        expect(entity.pairAssociations?.[COMPUTE_KINDS.hostingAssociation] ?? [], vm.name).toEqual(
          [],
        );
      }
      // No Host (Req 2.4).
      expect(entities.filter(({ kind }) => kind === COMPUTE_KINDS.host)).toEqual([]);

      // Exactly the Regions and zones of the VMs and of the Generic_Resources, which are the
      // Data_Halls (Req 2.24).
      const located = [
        ...expected,
        ...readable.inventory.entities
          .filter(({ kind }) => kind === GENERIC_KINDS.resource)
          .map(({ region, availabilityZone }) => ({ region, zone: availabilityZone })),
      ];
      const regions = [...new Set(located.map(({ region }) => region))].sort();
      const zones = [
        ...new Set(
          located
            .filter(({ zone }) => zone !== undefined && zone !== "none")
            .map(({ region, zone }) => `${region}/${zone}`),
        ),
      ].sort();
      expect(readable.inventory.regions.map(({ name }) => name).sort()).toEqual(regions);
      expect(
        readable.inventory.availabilityZones.map(({ region, name }) => `${region}/${name}`).sort(),
      ).toEqual(zones);
      expect(readable.layout.dataHalls.map(({ regionName }) => regionName).sort()).toEqual(regions);

      // The reads used the Cloud_Connection's credentials from its Secret_References (Req 2.2).
      const used = new Set(provider.credentialsUsed(run.fakes[READABLE] as Fake));
      for (const [, reference] of Object.entries(provider.credentials)) {
        expect(used.has(ENV[reference.secretRef.env] ?? "")).toBe(true);
      }

      // The refused Cloud_Connection: the retrieval completed, the refused request's items are left
      // out, and the Cloud_Connection is not Unavailable (Req 2.25).
      const refused = inventoryOf(run, REFUSED);
      const refusedVms = refused.inventory.entities.filter(
        (entity) =>
          entity.kind === COMPUTE_KINDS.vm &&
          (provider.refusedRegion === undefined || entity.region === provider.refusedRegion),
      );
      expect(refusedVms).toEqual([]);
      expect(refused.connectionStatus).toMatchObject({
        unavailable: false,
        readRequestsFailing: false,
      });
      expect(readable.connectionStatus).toMatchObject({
        unavailable: false,
        readRequestsFailing: false,
      });

      // The records route shows the incomplete-data record to an Administrator (Req 1.18, 2.25).
      const admin = await run.signed.signIn("Administrator");
      const response = await fetch(`${run.url}${ADMIN_ROUTES.records}`, {
        headers: { cookie: admin.cookie },
      });
      expect(response.status).toBe(200);
      const text = await response.text();
      const body = JSON.parse(text) as AdminRecordsResponse;
      const recordsOf = (id: ConnectionId) =>
        body.byConnection.find(({ connectionId }) => connectionId === id)?.records ?? [];

      const incomplete = recordsOf(REFUSED).filter(
        (record) => record.source === "inventory" && record.problem.kind === "incomplete-data",
      );
      expect(incomplete).toHaveLength(1);
      const [record] = incomplete;
      expect(record?.problem).toMatchObject({
        kind: "incomplete-data",
        connectionId: REFUSED,
        itemKind: COMPUTE_KINDS.vm,
        problem: expect.any(String),
      });
      if (provider.refusedRegion === undefined) {
        expect(record?.problem).not.toHaveProperty("region");
      } else {
        expect(record?.problem).toHaveProperty("region", provider.refusedRegion);
      }
      const kindsOf = (id: ConnectionId) =>
        recordsOf(id).flatMap((entry) =>
          entry.source === "inventory" ? [entry.problem.kind] : [],
        );
      expect(kindsOf(REFUSED)).not.toContain("connection-error");
      expect(kindsOf(READABLE)).not.toContain("incomplete-data");
      expect(kindsOf(READABLE)).not.toContain("connection-error");

      // No credential value reaches the records.
      for (const value of Object.values(ENV)) {
        if (value !== AZURE_MOCK_SUBSCRIPTION) expect(text).not.toContain(value);
      }
    }, 30_000);
  },
);
