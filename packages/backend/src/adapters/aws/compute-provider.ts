// The Compute_Extension's Provider_Support for AWS: the VM reader (administration design.md,
// "Compute_Extension Provider_Supports (backend)" and design choices 13 and 16; administration
// Req 2.2 to 2.6, 2.14, 2.15, 2.19, 2.20, 2.24).
//
// `readAwsVms` lists the account's enabled Regions and reads the instances of each Region through
// the read client of the Cloud_Connection (Req 2.7). Each instance that is no terminated instance
// becomes one `RawVm` through `awsInstanceVm`: its Region, its Availability_Zone through
// `zoneOrRegion` of `@rackwalk/contract`, its Power_State and status through the mappings of
// `power-state.ts` and `status.ts`, `canSuspend` exactly when hibernation is enabled, its `tags`
// from the instance's `Tags` in the `DescribeInstances` response already read, as `name=value`
// entries through `tagEntries` of `@rackwalk/contract` (hall-polish Req 25.2, 25.3), and no
// Hosting_Association.
//
// A failed request rejects the read with the client's `AwsRequestError`, which names the Region
// that it reads, and the Production_Adapter classifies it, a refused read included (Req 2.25).
//
// `AWS_VM_OPERATION_ENTRIES` holds one `ProviderOperationSupport` for each VM Operation of the
// table of Req 2 (design choice 16). vm-operations adds them to `operations` when it declares the
// Operations; until then they are attached nowhere.
// - `run` sends the Operation's EC2 request through the client of the `ProviderOperationContext`,
//   which the Production_Adapter builds from the User's Cloud_Identity (Req 2.8), in the Region
//   that the instance ARN names, and returns the EC2 request id (Req 2.12). AWS reports only that
//   it accepted a request, so every result, Reboot's included, is `accepted` (Req 2.18). A refused
//   or failed request rejects with the SDK's error unchanged.
// - Force_Power_Off on a Suspended VM rejects with `SuspendedPowerOffError` and sends nothing
//   (Req 2.16).
// - `checkPermission` sends each request of the Operation with `DryRun`, which changes no
//   resource: `DryRunOperation` is Permitted, `UnauthorizedOperation` Refused, any other answer
//   Unknown, combined through `aggregatePermission` (Req 2.10, 2.23).
//
// `awsVmConsoleLink` builds the Console_Link of a VM (hall-polish Req 19.7, design choice 20) from
// its instance ARN alone, without a provider request: the EC2 console's instance view,
// `https://console.aws.amazon.com/ec2/home?region=<Region>#InstanceDetails:instanceId=<id>`. A
// provider identifier that is no instance ARN, any other kind, and the instances of the
// Government and China partitions, whose consoles are on other hosts, get none (hall-polish
// decisions item 32).
import {
  type AttachNetworkInterfaceCommand,
  type CreateSecurityGroupCommand,
  type CreateTagsCommand,
  type DeleteTagsCommand,
  type DescribeNetworkInterfacesCommand,
  type DescribeSecurityGroupsCommand,
  type DetachNetworkInterfaceCommand,
  type ModifyNetworkInterfaceAttributeCommand,
  RebootInstancesCommand,
  type RevokeSecurityGroupEgressCommand,
  StartInstancesCommand,
  StopInstancesCommand,
} from "@aws-sdk/client-ec2";
import {
  COMPUTE_KINDS,
  type ConsoleLinkTarget,
  type OperationPermission,
  type ProviderOperationContext,
  type ProviderOperationResult,
  type ProviderOperationSupport,
  type ProviderReadContext,
  type RawExtensionItems,
  type RawVm,
} from "@rackwalk/contract";
import { aggregatePermission } from "../production-adapter.js";
import {
  InvalidVmTargetError,
  isSuspended,
  PRODUCTION_VM_OPERATIONS,
  type ProductionVmOperation,
  SuspendedPowerOffError,
} from "../vm-operation-support.js";
import {
  type AwsClient,
  awsErrorCode,
  awsInstanceVm,
  awsPartition,
  parseAwsInstanceArn,
} from "./client.js";

/** The part of `AwsClient` that the VM reader uses. */
export type AwsVmReadClient = Pick<AwsClient, "regions" | "instances">;

/** Reads every VM of the account's enabled Regions, in Region order. */
export async function readAwsVms(
  context: ProviderReadContext<AwsVmReadClient>,
): Promise<RawExtensionItems> {
  const { client } = context;
  const regions = await client.regions();
  const perRegion = await Promise.all(regions.map((region) => client.instances(region)));
  const entities: RawVm[] = [];
  for (const instances of perRegion) {
    for (const instance of instances) {
      const vm = awsInstanceVm(instance);
      if (vm !== undefined) {
        entities.push(vm);
      }
    }
  }
  return { entities };
}

/**
 * The Console_Link of a VM: the EC2 console's view of the instance that the VM's ARN names
 * (hall-polish Req 19.7, design choice 20), or undefined for any other kind, for an identifier
 * that is no instance ARN, and outside the commercial partition (decisions item 32). Pure.
 */
export function awsVmConsoleLink(target: ConsoleLinkTarget): string | undefined {
  if (target.kind !== COMPUTE_KINDS.vm) return undefined;
  const arn = parseAwsInstanceArn(target.providerId);
  if (arn === undefined || awsPartition(arn.region) !== "aws") return undefined;
  const region = encodeURIComponent(arn.region);
  const instanceId = encodeURIComponent(arn.instanceId);
  return `https://console.aws.amazon.com/ec2/home?region=${region}#InstanceDetails:instanceId=${instanceId}`;
}

// ---------------------------------------------------------------------------------------------
// VM Operations
// ---------------------------------------------------------------------------------------------

/**
 * The EC2 commands that Operations send: the requests of the VM Operations of the table of Req 2,
 * and the requests of the interface Operations of the second table of network-topology
 * Requirement 8 (`interface-operations.ts`).
 */
export type AwsEc2OperationCommand =
  | StartInstancesCommand
  | StopInstancesCommand
  | RebootInstancesCommand
  | DescribeNetworkInterfacesCommand
  | DescribeSecurityGroupsCommand
  | ModifyNetworkInterfaceAttributeCommand
  | CreateTagsCommand
  | DeleteTagsCommand
  | CreateSecurityGroupCommand
  | RevokeSecurityGroupEgressCommand
  | DetachNetworkInterfaceCommand
  | AttachNetworkInterfaceCommand;

/**
 * The client of an AWS VM Operation and its permission check, which the Production_Adapter builds
 * from the requesting User's Cloud_Identity, never from the Cloud_Connection's credentials
 * (Req 2.8). A test passes a fake that answers per command.
 */
export interface AwsOperationClient {
  /** Sends one EC2 request in the Region; rejects with the SDK's error where AWS refuses it. */
  send(
    region: string,
    command: AwsEc2OperationCommand,
  ): Promise<{ readonly $metadata?: { readonly requestId?: string | undefined } | undefined }>;
}

/** One EC2 request of an Operation on one instance, with or without `DryRun`. */
type AwsRequest = (instanceId: string, dryRun: boolean) => AwsEc2OperationCommand;

const start: AwsRequest = (id, dryRun) =>
  new StartInstancesCommand({ InstanceIds: [id], DryRun: dryRun });
const stop: AwsRequest = (id, dryRun) =>
  new StopInstancesCommand({ InstanceIds: [id], DryRun: dryRun });
const forcedStop: AwsRequest = (id, dryRun) =>
  new StopInstancesCommand({ InstanceIds: [id], Force: true, DryRun: dryRun });
const reboot: AwsRequest = (id, dryRun) =>
  new RebootInstancesCommand({ InstanceIds: [id], DryRun: dryRun });
const hibernate: AwsRequest = (id, dryRun) =>
  new StopInstancesCommand({ InstanceIds: [id], Hibernate: true, DryRun: dryRun });

/** The EC2 requests of each VM Operation, as the table of Req 2 gives them. */
const AWS_REQUESTS: Readonly<Record<ProductionVmOperation, readonly AwsRequest[]>> = {
  powerOn: [start],
  powerOff: [stop],
  forcePowerOff: [forcedStop],
  reboot: [reboot],
  suspend: [hibernate],
  resume: [start],
};

/**
 * The AWS answer to a `DryRun` request (Req 2.10, 2.23; network-topology design choice 10):
 * `DryRunOperation` is Permitted, `UnauthorizedOperation` Refused, any other answer Unknown.
 */
export function awsDryRunAnswer(error: unknown): OperationPermission {
  const code = awsErrorCode(error);
  if (code === "DryRunOperation") return "Permitted";
  if (code === "UnauthorizedOperation") return "Refused";
  return "Unknown";
}

function awsEntry(operation: ProductionVmOperation): ProviderOperationSupport<AwsOperationClient> {
  const requests = AWS_REQUESTS[operation];
  return {
    operation: PRODUCTION_VM_OPERATIONS[operation],
    async run({ client, target }: ProviderOperationContext<AwsOperationClient>) {
      const arn = parseAwsInstanceArn(target.providerId);
      if (arn === undefined) {
        throw new InvalidVmTargetError("AWS");
      }
      if (operation === "forcePowerOff" && isSuspended(target.fields)) {
        throw new SuspendedPowerOffError();
      }
      let requestId: string | undefined;
      for (const request of requests) {
        const output = await client.send(arn.region, request(arn.instanceId, false));
        requestId ??= output.$metadata?.requestId;
      }
      const result: ProviderOperationResult = { completion: "accepted" };
      if (requestId !== undefined && requestId !== "") {
        result.requestId = requestId;
      }
      return result;
    },
    async checkPermission({ client, target }: ProviderOperationContext<AwsOperationClient>) {
      const arn = parseAwsInstanceArn(target.providerId);
      if (arn === undefined) {
        return "Unknown";
      }
      const answers = await Promise.all(
        requests.map((request) =>
          client.send(arn.region, request(arn.instanceId, true)).then(
            // A dry run that AWS carries out is no answer; AWS never does so.
            (): OperationPermission => "Unknown",
            awsDryRunAnswer,
          ),
        ),
      );
      return aggregatePermission(answers);
    },
  };
}

/**
 * The AWS entries of the six VM Operations, Power_On to Resume (design choice 16). vm-operations
 * adds them to the AWS Provider_Support's `operations` when it declares the Operations.
 */
export const AWS_VM_OPERATION_ENTRIES: readonly ProviderOperationSupport<AwsOperationClient>[] =
  Object.freeze(
    (Object.keys(AWS_REQUESTS) as ProductionVmOperation[]).map((operation) => awsEntry(operation)),
  );
