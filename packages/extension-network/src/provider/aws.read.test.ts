// Unit tests of the AWS reader's virtual-switch derivation (task 14.4): one list of each kind per
// read, subnet Virtual_Switches in the subnet's zone and VPC Virtual_Switches in none, and a
// refused list reporting nothing, derived items included (Req 5.15, 5.21, 14.2, 14.5).
import type {
  AwsNetworkReadClient,
  ComputeItems,
  ProviderId,
  ProviderNetwork,
  ProviderNetworkInterface,
  RawEntity,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { NETWORK_KINDS } from "../declaration.js";
import { AWS_NETWORK_READER } from "./aws.js";

const id = (value: string) => value as ProviderId;
const NO_COMPUTE: ComputeItems = { regions: [], availabilityZones: [], entities: [] };

const VPC = id("arn:aws:ec2:eu-west-1:111:vpc/vpc-1");
const SUBNET_A = id("arn:aws:ec2:eu-west-1:111:subnet/subnet-a");
const SUBNET_B = id("arn:aws:ec2:eu-west-1:111:subnet/subnet-b");

const NETWORKS: ProviderNetwork[] = [
  { id: VPC, name: "main", region: "eu-west-1", kind: "virtual network" },
  {
    id: SUBNET_A,
    name: "a",
    region: "eu-west-1",
    zone: "eu-west-1a",
    kind: "subnet",
    virtualNetworkId: VPC,
  },
  {
    id: SUBNET_B,
    name: "b",
    region: "eu-west-1",
    zone: "eu-west-1b",
    kind: "subnet",
    virtualNetworkId: VPC,
  },
];

const INTERFACE: ProviderNetworkInterface = {
  id: id("arn:aws:ec2:eu-west-1:111:network-interface/eni-1"),
  name: "eni-1",
  vmProviderId: id("arn:aws:ec2:eu-west-1:111:instance/i-1"),
  mac: "02:00:00:00:00:01",
  ipAddresses: ["10.0.0.5"],
  connectionState: "Connected",
  disconnectMethod: "block",
  subnetId: SUBNET_A,
  vpcId: VPC,
};

/** A fake read client that counts the calls of each list. */
function fakeClient(
  interfaces: ProviderNetworkInterface[],
  networks: ProviderNetwork[] | Error,
): AwsNetworkReadClient & { calls: { interfaces: number; networks: number } } {
  const calls = { interfaces: 0, networks: 0 };
  return {
    calls,
    async listNetworkInterfaces() {
      calls.interfaces += 1;
      return interfaces;
    },
    async listNetworks() {
      calls.networks += 1;
      if (networks instanceof Error) throw networks;
      return networks;
    },
  };
}

const switchOf = (entities: readonly RawEntity[], network: ProviderId) =>
  entities.find((e) => e.kind === NETWORK_KINDS.switch && e.groupEntities?.includes(network));

describe("AWS_NETWORK_READER derivation", () => {
  it("makes one list of each kind per read, whatever the derived output", async () => {
    for (const [interfaces, networks] of [
      [[], []],
      [[INTERFACE], NETWORKS],
    ] as const) {
      const client = fakeClient([...interfaces], [...networks]);
      await AWS_NETWORK_READER.read({ client, compute: NO_COMPUTE });
      expect(client.calls).toEqual({ interfaces: 1, networks: 1 });
    }
  });

  it("places subnet Virtual_Switches in the subnet's zone and the VPC's in none", async () => {
    const client = fakeClient([INTERFACE], NETWORKS);
    const { entities = [], links = [] } = await AWS_NETWORK_READER.read({
      client,
      compute: NO_COMPUTE,
    });
    expect(switchOf(entities, SUBNET_A)?.availabilityZone).toBe("eu-west-1a");
    expect(switchOf(entities, SUBNET_B)?.availabilityZone).toBe("eu-west-1b");
    expect(switchOf(entities, VPC)?.availabilityZone).toBe("none");
    // One uplink per subnet and one Virtual_Link for the interface.
    expect(links.filter((l) => l.kind === NETWORK_KINDS.networkCable)).toHaveLength(2);
    expect(links.filter((l) => l.kind === NETWORK_KINDS.virtualLink)).toHaveLength(1);
  });

  it("reports no item, derived items included, when a list is refused", async () => {
    const client = fakeClient([INTERFACE], new Error("UnauthorizedOperation"));
    await expect(AWS_NETWORK_READER.read({ client, compute: NO_COMPUTE })).rejects.toThrow(
      "UnauthorizedOperation",
    );
  });
});
