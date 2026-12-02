import type { Instance } from "@aws-sdk/client-ec2";
import {
  COMPUTE_KINDS,
  type ComputeItems,
  type OperationTarget,
  type ProviderId,
  type ProviderOperationSupport,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { ec2Error, mockAwsSdk } from "../../../test/support/mock-aws-client.js";
import { SecretValue } from "../../config/secrets.js";
import type { CredentialSource } from "../factory.js";
import { SuspendedPowerOffError } from "../vm-operation-support.js";
import { AwsClient, type AwsInstance } from "./client.js";
import {
  AWS_VM_OPERATION_ENTRIES,
  type AwsEc2OperationCommand,
  type AwsOperationClient,
  type AwsVmReadClient,
  readAwsVms,
} from "./compute-provider.js";

const EMPTY: ComputeItems = { regions: [], availabilityZones: [], entities: [] };

function instance(overrides: Partial<AwsInstance> & Pick<AwsInstance, "instanceId">): AwsInstance {
  return {
    region: "eu-west-1",
    accountId: "123456789012",
    name: undefined,
    zone: "eu-west-1a",
    stateName: "running",
    stateReasonCode: undefined,
    hibernationConfigured: false,
    vcpuCount: 2,
    memoryBytes: 4 * 1024 ** 3,
    ipAddresses: [],
    lastStateChange: 0,
    status: { instanceCheck: "ok", systemCheck: "ok", events: [] },
    ...overrides,
  };
}

function client(byRegion: Record<string, AwsInstance[]>): AwsVmReadClient & { read: string[] } {
  const read: string[] = [];
  return {
    read,
    regions: async () => Object.keys(byRegion),
    instances: async (region) => {
      read.push(region);
      return byRegion[region] ?? [];
    },
  };
}

describe("readAwsVms", () => {
  it("reads every enabled Region and reports each instance that is not terminated as a VM", async () => {
    const fake = client({
      "eu-west-1": [
        instance({ instanceId: "i-1", name: "web", hibernationConfigured: true }),
        instance({ instanceId: "i-2", stateName: "terminated" }),
      ],
      "us-east-1": [
        instance({
          instanceId: "i-3",
          region: "us-east-1",
          zone: undefined,
          stateName: "stopped",
          stateReasonCode: "Client.UserInitiatedHibernate",
          status: { instanceCheck: "impaired" },
        }),
      ],
    });
    const { entities = [] } = await readAwsVms({ client: fake, compute: EMPTY });
    expect(fake.read.sort()).toEqual(["eu-west-1", "us-east-1"]);
    expect(entities.map((vm) => vm.providerId)).toEqual([
      "arn:aws:ec2:eu-west-1:123456789012:instance/i-1",
      "arn:aws:ec2:us-east-1:123456789012:instance/i-3",
    ]);
    const [web, hibernated] = entities;
    expect(web).toMatchObject({
      kind: COMPUTE_KINDS.vm,
      name: "web",
      region: "eu-west-1",
      availabilityZone: "eu-west-1a",
      healthSignals: [{ name: STATUS_SIGNAL, value: "ok" }],
      fields: { powerState: "Running", canSuspend: true },
    });
    // No zone: one Availability_Zone named after the Region (Req 2.5).
    expect(hibernated).toMatchObject({
      name: "i-3",
      region: "us-east-1",
      availabilityZone: "us-east-1",
      healthSignals: [{ name: STATUS_SIGNAL, value: "fault" }],
      fields: { powerState: "Suspended", canSuspend: false },
    });
    for (const vm of entities) {
      expect(vm.pairAssociations?.[COMPUTE_KINDS.hostingAssociation]).toBeUndefined();
    }
  });

  it("rejects with the error of a failed Region read", async () => {
    const failure = new Error("refused");
    const fake: AwsVmReadClient = {
      regions: async () => ["eu-west-1"],
      instances: async () => {
        throw failure;
      },
    };
    await expect(readAwsVms({ client: fake, compute: EMPTY })).rejects.toBe(failure);
  });
});

describe("readAwsVms tags through the mocked SDK (hall-polish Req 25.2, 25.3)", () => {
  const TAGGED: Instance = {
    InstanceId: "i-0tag",
    InstanceType: "t3.small",
    State: { Name: "running" },
    Placement: { AvailabilityZone: "eu-west-1a" },
    Tags: [
      { Key: "team", Value: "web" },
      { Key: "Name", Value: "web-1" },
      { Key: "env", Value: "prod" },
      { Key: "backup" },
    ],
  };
  const UNTAGGED: Instance = {
    InstanceId: "i-0bare",
    InstanceType: "t3.small",
    State: { Name: "stopped" },
    Placement: { AvailabilityZone: "eu-west-1b" },
  };
  const served = (instances: readonly Instance[]) =>
    mockAwsSdk({ instances: instances.map((instance) => ({ region: "eu-west-1", instance })) });

  async function read(mock: ReturnType<typeof mockAwsSdk>) {
    const awsClient = new AwsClient({ credentials: readCredentials(), sdk: mock.sdk });
    const { entities = [] } = await readAwsVms({ client: awsClient, compute: EMPTY });
    return entities;
  }

  it("reports each VM's tags as name=value entries in the order of the names", async () => {
    const entities = await read(served([TAGGED, UNTAGGED]));
    const tagsOf = new Map(entities.map((vm) => [vm.name, vm.fields.tags]));
    // By UTF-16 code units: upper case before lower case; a tag without a value gives "".
    expect(tagsOf.get("web-1")).toEqual(["Name=web-1", "backup=", "env=prod", "team=web"]);
    expect(tagsOf.get("i-0bare")).toEqual([]);
  });

  it("sends the same requests as a read of untagged instances, of today's request types only", async () => {
    const tagged = served([TAGGED, UNTAGGED]);
    await read(tagged);
    const untagged = served([{ ...TAGGED, Tags: [{ Key: "Name", Value: "web-1" }] }, UNTAGGED]);
    await read(untagged);
    const shape = (mock: ReturnType<typeof mockAwsSdk>) =>
      mock.requests.map(({ service, region, operation, input }) => ({
        service,
        region,
        operation,
        input,
      }));
    expect(shape(tagged)).toEqual(shape(untagged));
    const today = [
      "DescribeRegions",
      "DescribeInstances",
      "DescribeInstanceStatus",
      "DescribeInstanceTypes",
    ];
    expect(tagged.requestsOf("DescribeInstances").length).toBeGreaterThan(0);
    for (const { operation } of tagged.requests) {
      expect(today).toContain(operation);
    }
  });
});

const ARN = "arn:aws:ec2:eu-west-1:123456789012:instance/i-0abc" as ProviderId;

const target = (powerState = "Running"): OperationTarget => ({
  kind: COMPUTE_KINDS.vm,
  providerId: ARN,
  fields: { powerState },
});

/** A fake operation client that records each request and answers through `answer`. */
function operationClient(answer: (command: AwsEc2OperationCommand) => Promise<object> | object) {
  const sent: { region: string; name: string; input: object }[] = [];
  const fake: AwsOperationClient = {
    send: async (region, command) => {
      sent.push({ region, name: command.constructor.name, input: command.input });
      return answer(command);
    },
  };
  return { fake, sent };
}

function awsEntry(name: string): ProviderOperationSupport<AwsOperationClient> {
  const found = AWS_VM_OPERATION_ENTRIES.find((candidate) => candidate.operation === name);
  if (found === undefined) throw new Error(`No entry ${name}`);
  return found;
}

describe("AWS_VM_OPERATION_ENTRIES", () => {
  it("holds one entry for each of the six VM Operations", () => {
    expect(AWS_VM_OPERATION_ENTRIES.map((e) => e.operation)).toEqual([
      "Power_On",
      "Power_Off",
      "Force_Power_Off",
      "Reboot",
      "Suspend",
      "Resume",
    ]);
  });

  it("sends the EC2 request of the table in the instance's Region and returns the request id", async () => {
    const id = { InstanceIds: ["i-0abc"], DryRun: false };
    const cases: [string, string, object][] = [
      ["Power_On", "StartInstancesCommand", id],
      ["Power_Off", "StopInstancesCommand", id],
      ["Force_Power_Off", "StopInstancesCommand", { ...id, Force: true }],
      ["Reboot", "RebootInstancesCommand", id],
      ["Suspend", "StopInstancesCommand", { ...id, Hibernate: true }],
      ["Resume", "StartInstancesCommand", id],
    ];
    for (const [operation, command, input] of cases) {
      const { fake, sent } = operationClient(() => ({ $metadata: { requestId: "req-1" } }));
      const result = await awsEntry(operation).run({ client: fake, target: target() });
      expect(sent).toEqual([{ region: "eu-west-1", name: command, input }]);
      // AWS reports only that it accepted the request, Reboot included (Req 2.18).
      expect(result).toEqual({ requestId: "req-1", completion: "accepted" });
    }
  });

  it("rejects with the SDK's error where AWS refuses the request", async () => {
    const refused = ec2Error("UnauthorizedOperation");
    const { fake } = operationClient(() => Promise.reject(refused));
    await expect(awsEntry("Power_On").run({ client: fake, target: target() })).rejects.toBe(
      refused,
    );
  });

  it("rejects Force_Power_Off on a Suspended VM and sends no request", async () => {
    const { fake, sent } = operationClient(() => ({}));
    await expect(
      awsEntry("Force_Power_Off").run({ client: fake, target: target("Suspended") }),
    ).rejects.toBeInstanceOf(SuspendedPowerOffError);
    expect(sent).toEqual([]);
  });

  it("checks the permission with a DryRun of the Operation's request", async () => {
    const check = async (code: string) => {
      const { fake, sent } = operationClient(() => Promise.reject(ec2Error(code)));
      const answer = await awsEntry("Suspend").checkPermission?.({
        client: fake,
        target: target(),
      });
      expect(sent).toEqual([
        {
          region: "eu-west-1",
          name: "StopInstancesCommand",
          input: { InstanceIds: ["i-0abc"], Hibernate: true, DryRun: true },
        },
      ]);
      return answer;
    };
    expect(await check("DryRunOperation")).toBe("Permitted");
    expect(await check("UnauthorizedOperation")).toBe("Refused");
    expect(await check("RequestLimitExceeded")).toBe("Unknown");
  });
});

/** The read credentials of the Cloud_Connection, which no Operation may use (Req 2.7, 2.8). */
function readCredentials(): CredentialSource {
  const held = {
    accessKeyId: new SecretValue("AKIA-connection-read"),
    secretAccessKey: new SecretValue("connection-read-secret"),
  };
  return { current: () => held };
}

describe("AWS_VM_OPERATION_ENTRIES with the Cloud_Connection's read client", () => {
  it("sends each Operation and its permission check with the Operation client only", async () => {
    // The read client of the Cloud_Connection over a mocked SDK that records every request.
    const read = mockAwsSdk({ instances: [] });
    const readClient = new AwsClient({ credentials: readCredentials(), sdk: read.sdk });
    // A read through it is recorded, so the recording shows any request that it sends.
    await readClient.regions();
    const readRequests = read.requests.length;
    expect(readRequests).toBeGreaterThan(0);
    const requests: Record<string, [string, object]> = {
      Power_On: ["StartInstancesCommand", {}],
      Power_Off: ["StopInstancesCommand", {}],
      Force_Power_Off: ["StopInstancesCommand", { Force: true }],
      Reboot: ["RebootInstancesCommand", {}],
      Suspend: ["StopInstancesCommand", { Hibernate: true }],
      Resume: ["StartInstancesCommand", {}],
    };
    for (const entry of AWS_VM_OPERATION_ENTRIES) {
      const [name, extra] = requests[entry.operation] ?? ["", {}];
      const ran = operationClient(() => ({ $metadata: { requestId: "req-1" } }));
      await entry.run({ client: ran.fake, target: target() });
      expect(ran.sent).toEqual([
        { region: "eu-west-1", name, input: { InstanceIds: ["i-0abc"], ...extra, DryRun: false } },
      ]);
      // The check sends the same request with DryRun, which changes no resource (Req 2.23).
      const checked = operationClient(() => Promise.reject(ec2Error("DryRunOperation")));
      expect(await entry.checkPermission?.({ client: checked.fake, target: target() })).toBe(
        "Permitted",
      );
      expect(checked.sent).toEqual([
        { region: "eu-west-1", name, input: { InstanceIds: ["i-0abc"], ...extra, DryRun: true } },
      ]);
    }
    expect(read.requests).toHaveLength(readRequests);
  });

  it("returns no request identifier where AWS gives none", async () => {
    const { fake } = operationClient(() => ({ $metadata: {} }));
    expect(await awsEntry("Reboot").run({ client: fake, target: target() })).toEqual({
      completion: "accepted",
    });
  });
});
