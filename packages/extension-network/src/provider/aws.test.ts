// Unit tests of the AWS interface-operation entries (network-topology design.md, "The
// Provider_Supports" and design choice 10; the AWS columns of the second table of Requirement 8),
// through a recording fake of `AwsInterfaceOperationClient` that keeps the interfaces, their
// records, and the isolation groups, and logs every call in order:
// - Disconnect_Interface writes the record before it changes the interface (Req 8.14), and
//   creates the VPC's isolation group on first use and reuses it after (Req 8.16);
// - Connect_Interface restores the recorded security groups or attachment, then removes the
//   record; a block-method Connect with no record rejects and changes nothing (Req 8.15); a
//   refused attach keeps the record and rejects with the provider's error (Req 8.18);
// - `checkPermission` is Permitted only where every dry-run is Permitted, Refused where any is
//   Refused, and Unknown otherwise (Req 8.11).
import type {
  AwsInterfaceOperationClient,
  AwsInterfaceRecord,
  AwsInterfaceRequest,
  AwsNetworkInterfaceDescription,
  OperationPermission,
  ProviderId,
  ProviderOperationContext,
  ProviderOperationSupport,
} from "@rackwalk/contract";
import { beforeEach, describe, expect, it } from "vitest";
import { NETWORK_KINDS } from "../declaration.js";
import { AWS_CONNECT_INTERFACE, AWS_DISCONNECT_INTERFACE } from "./aws.js";
import { InterfaceOperationError } from "./shared.js";

type Attachment = NonNullable<AwsNetworkInterfaceDescription["attachment"]>;

/** The state of one network interface in the fake account. */
interface FakeInterface {
  region: string;
  vpcId: string;
  securityGroupIds: string[];
  attachment: Attachment | undefined;
  record: AwsInterfaceRecord | undefined;
}

/** One logged call of the fake client. */
interface Call {
  method: keyof AwsInterfaceOperationClient;
  args: unknown[];
}

/** The calls that change something at the provider. */
const CHANGING: readonly Call["method"][] = [
  "createIsolationGroup",
  "writeRecord",
  "removeRecord",
  "replaceSecurityGroups",
  "detach",
  "attach",
];

/** A provider error, as the backend's EC2 client rejects with it. */
class FakeEc2Error extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`EC2 refused the request: ${code}`);
    this.code = code;
  }
}

function copyRecord(record: AwsInterfaceRecord): AwsInterfaceRecord {
  return record.method === "block"
    ? { method: "block", securityGroupIds: [...record.securityGroupIds] }
    : { ...record };
}

class RecordingAwsClient implements AwsInterfaceOperationClient {
  readonly calls: Call[] = [];
  readonly interfaces = new Map<ProviderId, FakeInterface>();
  /** The isolation group id of each VPC, by `region/vpcId`. */
  readonly isolationGroups = new Map<string, string>();
  /** The dry-run answer of each step; Permitted where none is set. */
  readonly dryRunAnswers = new Map<AwsInterfaceRequest["step"], OperationPermission>();
  /** Where set, `attach` rejects with this error. */
  attachError: Error | undefined;
  private nextGroup = 1;

  private log(method: Call["method"], ...args: unknown[]): void {
    this.calls.push({ method, args });
  }

  private get(interfaceId: ProviderId): FakeInterface {
    const state = this.interfaces.get(interfaceId);
    if (state === undefined) {
      throw new FakeEc2Error("InvalidNetworkInterfaceID.NotFound");
    }
    return state;
  }

  /** The logged calls that change something at the provider, by method. */
  changes(): Call["method"][] {
    return this.calls.map((call) => call.method).filter((method) => CHANGING.includes(method));
  }

  async describeNetworkInterface(interfaceId: ProviderId): Promise<AwsNetworkInterfaceDescription> {
    this.log("describeNetworkInterface", interfaceId);
    const state = this.get(interfaceId);
    return {
      id: interfaceId,
      region: state.region,
      vpcId: state.vpcId,
      securityGroupIds: [...state.securityGroupIds],
      ...(state.attachment === undefined ? {} : { attachment: { ...state.attachment } }),
      ...(state.record === undefined ? {} : { record: copyRecord(state.record) }),
    };
  }

  async findIsolationGroup(region: string, vpcId: string): Promise<string | undefined> {
    this.log("findIsolationGroup", region, vpcId);
    return this.isolationGroups.get(`${region}/${vpcId}`);
  }

  async createIsolationGroup(region: string, vpcId: string): Promise<string> {
    this.log("createIsolationGroup", region, vpcId);
    const groupId = `sg-isolation-${this.nextGroup++}`;
    this.isolationGroups.set(`${region}/${vpcId}`, groupId);
    return groupId;
  }

  async writeRecord(interfaceId: ProviderId, record: AwsInterfaceRecord): Promise<void> {
    this.log("writeRecord", interfaceId, copyRecord(record));
    this.get(interfaceId).record = copyRecord(record);
  }

  async removeRecord(interfaceId: ProviderId): Promise<void> {
    this.log("removeRecord", interfaceId);
    this.get(interfaceId).record = undefined;
  }

  async replaceSecurityGroups(interfaceId: ProviderId, securityGroupIds: string[]): Promise<void> {
    this.log("replaceSecurityGroups", interfaceId, [...securityGroupIds]);
    this.get(interfaceId).securityGroupIds = [...securityGroupIds];
  }

  async detach(interfaceId: ProviderId, attachmentId: string): Promise<void> {
    this.log("detach", interfaceId, attachmentId);
    const state = this.get(interfaceId);
    if (state.attachment?.attachmentId !== attachmentId) {
      throw new FakeEc2Error("InvalidAttachmentID.NotFound");
    }
    state.attachment = undefined;
  }

  async attach(interfaceId: ProviderId, instanceId: string, deviceIndex: number): Promise<void> {
    this.log("attach", interfaceId, instanceId, deviceIndex);
    if (this.attachError !== undefined) {
      throw this.attachError;
    }
    this.get(interfaceId).attachment = {
      attachmentId: `eni-attach-${instanceId}-${deviceIndex}`,
      instanceId,
      deviceIndex,
    };
  }

  async dryRun(
    interfaceId: ProviderId,
    request: AwsInterfaceRequest,
  ): Promise<OperationPermission> {
    this.log("dryRun", interfaceId, request);
    return this.dryRunAnswers.get(request.step) ?? "Permitted";
  }
}

const REGION = "eu-west-1";
const VPC = "vpc-0aa";
const PRIMARY = "arn:aws:ec2:eu-west-1:111122223333:network-interface/eni-primary";
const PRIMARY_2 = "arn:aws:ec2:eu-west-1:111122223333:network-interface/eni-primary-2";
const SECONDARY = "arn:aws:ec2:eu-west-1:111122223333:network-interface/eni-secondary";

let client: RecordingAwsClient;

beforeEach(() => {
  client = new RecordingAwsClient();
  client.interfaces.set(PRIMARY, {
    region: REGION,
    vpcId: VPC,
    securityGroupIds: ["sg-web", "sg-ssh"],
    attachment: { attachmentId: "eni-attach-1", instanceId: "i-0001", deviceIndex: 0 },
    record: undefined,
  });
  client.interfaces.set(PRIMARY_2, {
    region: REGION,
    vpcId: VPC,
    securityGroupIds: ["sg-db"],
    attachment: { attachmentId: "eni-attach-2", instanceId: "i-0002", deviceIndex: 0 },
    record: undefined,
  });
  client.interfaces.set(SECONDARY, {
    region: REGION,
    vpcId: VPC,
    securityGroupIds: ["sg-backup"],
    attachment: { attachmentId: "eni-attach-3", instanceId: "i-0001", deviceIndex: 1 },
    record: undefined,
  });
});

function context(interfaceId: ProviderId): ProviderOperationContext<AwsInterfaceOperationClient> {
  return {
    client,
    target: {
      kind: NETWORK_KINDS.virtualInterface,
      providerId: interfaceId,
      entityProviderId: "arn:aws:ec2:eu-west-1:111122223333:instance/i-0001",
      fields: {},
    },
  };
}

function checkPermission(
  entry: ProviderOperationSupport<AwsInterfaceOperationClient>,
  interfaceId: ProviderId,
): Promise<OperationPermission> {
  if (entry.checkPermission === undefined) {
    throw new Error(`${entry.operation} states no permission check`);
  }
  return entry.checkPermission(context(interfaceId));
}

function state(interfaceId: ProviderId): FakeInterface {
  const found = client.interfaces.get(interfaceId);
  if (found === undefined) {
    throw new Error(`no interface ${interfaceId}`);
  }
  return found;
}

describe("AWS Disconnect_Interface", () => {
  it("records the security groups before it replaces them with a new isolation group (block)", async () => {
    await expect(AWS_DISCONNECT_INTERFACE.run(context(PRIMARY))).resolves.toEqual({
      completion: "accepted",
    });

    expect(client.changes()).toEqual([
      "createIsolationGroup",
      "writeRecord",
      "replaceSecurityGroups",
    ]);
    const write = client.calls.find((call) => call.method === "writeRecord");
    expect(write?.args).toEqual([
      PRIMARY,
      { method: "block", securityGroupIds: ["sg-web", "sg-ssh"] },
    ]);
    const isolationGroup = client.isolationGroups.get(`${REGION}/${VPC}`);
    expect(isolationGroup).toBeDefined();
    expect(state(PRIMARY).securityGroupIds).toEqual([isolationGroup]);
  });

  it("creates the VPC's isolation group on first use and reuses it after", async () => {
    await AWS_DISCONNECT_INTERFACE.run(context(PRIMARY));
    await AWS_DISCONNECT_INTERFACE.run(context(PRIMARY_2));

    const creations = client.calls.filter((call) => call.method === "createIsolationGroup");
    expect(creations).toEqual([{ method: "createIsolationGroup", args: [REGION, VPC] }]);
    const isolationGroup = client.isolationGroups.get(`${REGION}/${VPC}`);
    expect(state(PRIMARY).securityGroupIds).toEqual([isolationGroup]);
    expect(state(PRIMARY_2).securityGroupIds).toEqual([isolationGroup]);
    expect(state(PRIMARY_2).record).toEqual({ method: "block", securityGroupIds: ["sg-db"] });
  });

  it("records the instance and device index before it detaches a secondary interface", async () => {
    await expect(AWS_DISCONNECT_INTERFACE.run(context(SECONDARY))).resolves.toEqual({
      completion: "accepted",
    });

    expect(client.changes()).toEqual(["writeRecord", "detach"]);
    expect(client.calls.find((call) => call.method === "writeRecord")?.args).toEqual([
      SECONDARY,
      { method: "detach", instanceId: "i-0001", deviceIndex: 1 },
    ]);
    expect(client.calls.find((call) => call.method === "detach")?.args).toEqual([
      SECONDARY,
      "eni-attach-3",
    ]);
    expect(state(SECONDARY).attachment).toBeUndefined();
    expect(state(SECONDARY).securityGroupIds).toEqual(["sg-backup"]);
  });
});

describe("AWS Connect_Interface", () => {
  it("puts the recorded security groups back, then removes the record (block)", async () => {
    await AWS_DISCONNECT_INTERFACE.run(context(PRIMARY));
    client.calls.length = 0;

    await expect(AWS_CONNECT_INTERFACE.run(context(PRIMARY))).resolves.toEqual({
      completion: "accepted",
    });

    expect(client.changes()).toEqual(["replaceSecurityGroups", "removeRecord"]);
    expect(state(PRIMARY).securityGroupIds).toEqual(["sg-web", "sg-ssh"]);
    expect(state(PRIMARY).record).toBeUndefined();
  });

  it("attaches at the recorded instance and device index, then removes the record (detach)", async () => {
    await AWS_DISCONNECT_INTERFACE.run(context(SECONDARY));
    client.calls.length = 0;

    await expect(AWS_CONNECT_INTERFACE.run(context(SECONDARY))).resolves.toEqual({
      completion: "accepted",
    });

    expect(client.changes()).toEqual(["attach", "removeRecord"]);
    expect(client.calls.find((call) => call.method === "attach")?.args).toEqual([
      SECONDARY,
      "i-0001",
      1,
    ]);
    expect(state(SECONDARY).attachment).toMatchObject({ instanceId: "i-0001", deviceIndex: 1 });
    expect(state(SECONDARY).record).toBeUndefined();
  });

  it("rejects a block-method Connect with no record and changes nothing", async () => {
    const run = AWS_CONNECT_INTERFACE.run(context(PRIMARY));

    await expect(run).rejects.toBeInstanceOf(InterfaceOperationError);
    await expect(run).rejects.toMatchObject({
      category: "Conflict",
      message: expect.stringMatching(/earlier traffic rules .* not recorded/),
    });
    expect(client.changes()).toEqual([]);
    expect(state(PRIMARY).securityGroupIds).toEqual(["sg-web", "sg-ssh"]);
  });

  it("keeps the record and rejects with the provider's error when AWS refuses the attach", async () => {
    await AWS_DISCONNECT_INTERFACE.run(context(SECONDARY));
    const refusal = new FakeEc2Error("UnauthorizedOperation");
    client.attachError = refusal;
    client.calls.length = 0;

    await expect(AWS_CONNECT_INTERFACE.run(context(SECONDARY))).rejects.toBe(refusal);

    expect(client.changes()).toEqual(["attach"]);
    expect(state(SECONDARY).record).toEqual({
      method: "detach",
      instanceId: "i-0001",
      deviceIndex: 1,
    });
    expect(state(SECONDARY).attachment).toBeUndefined();
  });
});

describe("AWS checkPermission", () => {
  it("dry-runs the Disconnect requests, with the isolation group's creation where the VPC holds none", async () => {
    await expect(checkPermission(AWS_DISCONNECT_INTERFACE, PRIMARY)).resolves.toBe("Permitted");

    const steps = client.calls
      .filter((call) => call.method === "dryRun")
      .map((call) => (call.args[1] as AwsInterfaceRequest).step);
    expect(steps.sort()).toEqual(["createIsolationGroup", "replaceSecurityGroups", "writeRecord"]);
    expect(client.changes()).toEqual([]);
  });

  it("leaves out the creation once the VPC holds an isolation group", async () => {
    client.isolationGroups.set(`${REGION}/${VPC}`, "sg-isolation-existing");

    await checkPermission(AWS_DISCONNECT_INTERFACE, PRIMARY);

    const requests = client.calls
      .filter((call) => call.method === "dryRun")
      .map((call) => call.args[1] as AwsInterfaceRequest);
    expect(requests.map((request) => request.step).sort()).toEqual([
      "replaceSecurityGroups",
      "writeRecord",
    ]);
    expect(requests).toContainEqual({
      step: "replaceSecurityGroups",
      securityGroupIds: ["sg-isolation-existing"],
    });
  });

  it("dry-runs the detach and the tag for a secondary interface", async () => {
    await expect(checkPermission(AWS_DISCONNECT_INTERFACE, SECONDARY)).resolves.toBe("Permitted");

    const steps = client.calls
      .filter((call) => call.method === "dryRun")
      .map((call) => (call.args[1] as AwsInterfaceRequest).step);
    expect(steps.sort()).toEqual(["detach", "writeRecord"]);
  });

  it("is Refused where any dry-run is Refused", async () => {
    client.dryRunAnswers.set("writeRecord", "Refused");

    await expect(checkPermission(AWS_DISCONNECT_INTERFACE, PRIMARY)).resolves.toBe("Refused");
  });

  it("is Refused where one dry-run is Refused and another Unknown", async () => {
    client.dryRunAnswers.set("replaceSecurityGroups", "Unknown");
    client.dryRunAnswers.set("createIsolationGroup", "Refused");

    await expect(checkPermission(AWS_DISCONNECT_INTERFACE, PRIMARY)).resolves.toBe("Refused");
  });

  it("is Unknown where the dry-runs are Permitted and Unknown", async () => {
    client.dryRunAnswers.set("detach", "Unknown");

    await expect(checkPermission(AWS_DISCONNECT_INTERFACE, SECONDARY)).resolves.toBe("Unknown");
  });

  it("dry-runs the restore and the tag removal for Connect, and changes nothing", async () => {
    await AWS_DISCONNECT_INTERFACE.run(context(SECONDARY));
    client.calls.length = 0;

    await expect(checkPermission(AWS_CONNECT_INTERFACE, SECONDARY)).resolves.toBe("Permitted");

    const requests = client.calls
      .filter((call) => call.method === "dryRun")
      .map((call) => call.args[1] as AwsInterfaceRequest);
    expect(requests).toEqual([
      { step: "attach", instanceId: "i-0001", deviceIndex: 1 },
      { step: "removeRecord" },
    ]);
    expect(client.changes()).toEqual([]);
  });

  it("is Unknown for a Connect with no record, without a dry-run", async () => {
    await expect(checkPermission(AWS_CONNECT_INTERFACE, PRIMARY)).resolves.toBe("Unknown");

    expect(client.calls.filter((call) => call.method === "dryRun")).toEqual([]);
  });
});
