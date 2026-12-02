// Arbitraries of the `ProviderNetworkInterface` and `ProviderNetwork` records that the backend's AWS
// and Azure read clients list, with the values that the table of network-topology Requirement 5
// asks the readers to report for them, and a fake read client that lists them.
//
// Each generated world carries, beside the listed records, what the reader must make of each:
// - for each interface, the MAC address and IP addresses in their text forms (Req 10.11), whether
//   the interface is in the isolation state of the second table of Requirement 8, and the VM,
//   subnet Network, and VPC/virtual-network Network that the Virtual_Interface names;
// - for each Network, its kind and its Availability_Zone;
// - for each reported subnet, the virtual network that its `virtualNetworkId` names, which is its
//   own listed or unlisted virtual network or one that no record lists (Req 5.21).
// The expected values follow from how each record was built, so the test does not run the
// readers' own mapping to find them.
//
// AWS worlds hold primary interfaces (block) that are connected or carry the isolation group, and
// secondary interfaces (detach) that are attached or detached with the record, which names the
// instance (Req 8.17). Azure worlds hold block interfaces only (Req 5.18), name their VMs,
// subnets, and virtual networks in another casing than the compute items and the network list do,
// list some networks twice in another casing, leave some networks unlisted, and hold interfaces of
// VMs that the compute items do not hold.
import type {
  AvailabilityZone,
  AwsNetworkReadClient,
  AzureNetworkReadClient,
  ComputeEntity,
  ComputeItems,
  ProviderId,
  ProviderNetwork,
  ProviderNetworkInterface,
  Region,
} from "@rackwalk/contract";
import { COMPUTE_KINDS } from "@rackwalk/contract";
import fc from "fast-check";

// ---------------------------------------------------------------------------------------------
// Text samples: MAC addresses and IP addresses
// ---------------------------------------------------------------------------------------------

/** A text as the provider gives it, and its text form, or `undefined` where it has none. */
export interface TextSample {
  readonly text: string;
  readonly canonical: string | undefined;
}

const hexByte = (byte: number): string => byte.toString(16).padStart(2, "0");

/** A valid MAC address in either case with colons or dashes, `""`, or text that is no MAC. */
export const arbMac: fc.Arbitrary<TextSample> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc
      .tuple(
        fc.array(fc.integer({ min: 0, max: 255 }), { minLength: 6, maxLength: 6 }),
        fc.constantFrom(":", "-"),
        fc.boolean(),
      )
      .map(([bytes, separator, upper]) => {
        const lower = bytes.map(hexByte);
        const text = lower.join(separator);
        return { text: upper ? text.toUpperCase() : text, canonical: lower.join(":") };
      }),
  },
  { weight: 1, arbitrary: fc.constant<TextSample>({ text: "", canonical: undefined }) },
  {
    weight: 1,
    arbitrary: fc
      .constantFrom(
        "00:11:22:33:44",
        "0g:11:22:33:44:55",
        "00-11:22:33:44:55",
        "001122334455",
        "00:11:22:33:44:55:66",
      )
      .map((text): TextSample => ({ text, canonical: undefined })),
  },
);

const arbIpv4: fc.Arbitrary<TextSample> = fc
  .array(fc.integer({ min: 0, max: 255 }), { minLength: 4, maxLength: 4 })
  .map((octets) => {
    const text = octets.join(".");
    return { text, canonical: text };
  });

/** An IPv6 address of `2001:db8::/32`, short and lowercase, uppercase, or fully written out. */
const arbIpv6: fc.Arbitrary<TextSample> = fc
  .tuple(fc.integer({ min: 1, max: 0xffff }), fc.constantFrom("short", "upper", "expanded"))
  .map(([group, form]) => {
    const hex = group.toString(16);
    const canonical = `2001:db8::${hex}`;
    const text =
      form === "short"
        ? canonical
        : form === "upper"
          ? canonical.toUpperCase()
          : `2001:0DB8:0000:0000:0000:0000:0000:${hex.padStart(4, "0").toUpperCase()}`;
    return { text, canonical };
  });

const arbMalformedIp: fc.Arbitrary<TextSample> = fc
  .constantFrom("10.0.0.256", "10.0.0.1/24", "fe80::1%eth0", "010.0.0.1", "not-an-ip", "")
  .map((text): TextSample => ({ text, canonical: undefined }));

/**
 * The addresses of one interface: one to three private addresses, now and then one that is no IP
 * address, a public IPv4 address or none, and now and then the first address again in uppercase.
 */
export const arbInterfaceAddresses: fc.Arbitrary<readonly TextSample[]> = fc
  .record({
    privates: fc.array(
      fc.oneof(
        { weight: 3, arbitrary: arbIpv4 },
        { weight: 2, arbitrary: arbIpv6 },
        { weight: 1, arbitrary: arbMalformedIp },
      ),
      { minLength: 1, maxLength: 3 },
    ),
    publicAddress: fc.option(arbIpv4, { nil: undefined }),
    repeatFirst: fc.boolean(),
  })
  .map(({ privates, publicAddress, repeatFirst }) => {
    const first = privates[0];
    return [
      ...privates,
      ...(publicAddress === undefined ? [] : [publicAddress]),
      ...(repeatFirst && first !== undefined
        ? [{ text: first.text.toUpperCase(), canonical: first.canonical }]
        : []),
    ];
  });

/** The text forms of the addresses, each once, in the order the provider gives them. */
export function canonicalAddresses(samples: readonly TextSample[]): string[] {
  const addresses: string[] = [];
  for (const { canonical } of samples) {
    if (canonical !== undefined && !addresses.includes(canonical)) {
      addresses.push(canonical);
    }
  }
  return addresses;
}

// ---------------------------------------------------------------------------------------------
// Casing of ARM ids
// ---------------------------------------------------------------------------------------------

/** How an ARM id is written: as given, lowercase, uppercase, or with every letter's case swapped. */
export type Casing = "same" | "lower" | "upper" | "swapped";

export const arbCasing: fc.Arbitrary<Casing> = fc.constantFrom<Casing>(
  "same",
  "lower",
  "upper",
  "swapped",
);

export function recase(text: string, casing: Casing): string {
  switch (casing) {
    case "same":
      return text;
    case "lower":
      return text.toLowerCase();
    case "upper":
      return text.toUpperCase();
    case "swapped":
      return [...text]
        .map((char) => (char === char.toUpperCase() ? char.toLowerCase() : char.toUpperCase()))
        .join("");
  }
}

// ---------------------------------------------------------------------------------------------
// Worlds
// ---------------------------------------------------------------------------------------------

/** One listed interface and what the reader must report for it. */
export interface InterfaceSample {
  readonly record: ProviderNetworkInterface;
  /** The MAC address in its text form, or `undefined` where the field is left out. */
  readonly mac: string | undefined;
  readonly ipAddresses: readonly string[];
  /** Attached to an instance, or detached with the Rackwalk record (AWS secondary only). */
  readonly attachment: "attached" | "detached";
  /** In the isolation state that the second table of Requirement 8 gives for Disconnected. */
  readonly isolated: boolean;
  /** The provider identifier of the VM that the Virtual_Interface belongs to. */
  readonly vm: ProviderId;
  /** The provider identifiers of the subnet Network and of its VPC/virtual-network Network. */
  readonly subnet: ProviderId;
  readonly virtualNetwork: ProviderId;
}

/** One Network that the reader must report. */
export interface ExpectedNetwork {
  readonly id: ProviderId;
  readonly name: string;
  readonly region: string;
  readonly kind: ProviderNetwork["kind"];
  readonly availabilityZone: string;
}

/** The records that a fake read client lists, the compute items, and the expected reports. */
export interface ProviderNetworkWorld {
  readonly compute: ComputeItems;
  readonly interfaces: readonly InterfaceSample[];
  readonly networks: readonly ProviderNetwork[];
  readonly expectedNetworks: readonly ExpectedNetwork[];
  /**
   * From each reported subnet to the virtual network that its record's `virtualNetworkId` names,
   * in the casing of the reported Network where that Network is listed (Req 5.21, 14.7).
   */
  readonly virtualNetworkOf: ReadonlyMap<ProviderId, ProviderId>;
}

/** Where a subnet record's `virtualNetworkId` points: to its own virtual network or an unlisted one. */
export type VirtualNetworkLink = "own" | "unlisted";

const arbVirtualNetworkLink: fc.Arbitrary<VirtualNetworkLink> = fc.oneof(
  { weight: 3, arbitrary: fc.constant<VirtualNetworkLink>("own") },
  { weight: 1, arbitrary: fc.constant<VirtualNetworkLink>("unlisted") },
);

/** A read client that lists the world's records, a fresh copy at each call. */
export function fakeNetworkReadClient(
  world: ProviderNetworkWorld,
): AwsNetworkReadClient & AzureNetworkReadClient {
  return {
    listNetworkInterfaces: () =>
      Promise.resolve(
        world.interfaces.map(({ record }) => ({
          ...record,
          ipAddresses: [...record.ipAddresses],
        })),
      ),
    listNetworks: () => Promise.resolve(world.networks.map((network) => ({ ...network }))),
  };
}

/** Picks an element by a generated number, which may exceed the length. */
function pick<T>(items: readonly T[], index: number): T {
  const item = items[index % items.length];
  if (item === undefined) {
    throw new Error("pick from an empty list");
  }
  return item;
}

function computeOf(vms: readonly ComputeEntity[]): ComputeItems {
  const regions: Region[] = [...new Set(vms.map((vm) => vm.region))].map((name) => ({ name }));
  const zones = new Map<string, AvailabilityZone>();
  for (const vm of vms) {
    const zone = vm.availabilityZone;
    if (zone !== undefined && zone !== "none") {
      zones.set(zone, { name: zone, region: vm.region });
    }
  }
  return { regions, availabilityZones: [...zones.values()], entities: vms };
}

interface InterfacePlan {
  readonly subnet: number;
  /** Isolation group on a primary interface, or detached with the record on a secondary one. */
  readonly disconnected: boolean;
  readonly mac: TextSample;
  readonly addresses: readonly TextSample[];
  readonly named: boolean;
}

const arbInterfacePlan: fc.Arbitrary<InterfacePlan> = fc.record({
  subnet: fc.nat(),
  disconnected: fc.boolean(),
  mac: arbMac,
  addresses: arbInterfaceAddresses,
  named: fc.boolean(),
});

// ---------------------------------------------------------------------------------------------
// AWS
// ---------------------------------------------------------------------------------------------

const AWS_REGIONS = ["us-east-1", "eu-west-1", "ap-south-1"] as const;
const AWS_ACCOUNT = "123456789012";

const arbAwsPlan = fc.record({
  vpcs: fc.array(
    fc.record({
      region: fc.nat(),
      subnets: fc.array(
        fc.record({
          zoneLetter: fc.option(fc.constantFrom("a", "b", "c"), { nil: undefined }),
          link: arbVirtualNetworkLink,
        }),
        { minLength: 1, maxLength: 3 },
      ),
    }),
    { minLength: 1, maxLength: 3 },
  ),
  vms: fc.array(
    fc.record({
      region: fc.nat(),
      zoneLetter: fc.constantFrom("a", "b", "c"),
      interfaces: fc.array(arbInterfacePlan, { maxLength: 3 }),
    }),
    { minLength: 1, maxLength: 5 },
  ),
});

/**
 * An AWS account's interfaces and networks: VPCs with their subnets, in their zone or, rarely, with
 * none, and instances with no, one, or several interfaces. The first interface of an instance is
 * its primary interface (device index 0, block method), connected or carrying only the isolation
 * group; each further one is a secondary interface (detach method), attached or detached with the
 * record that names the instance.
 */
export const arbAwsNetworkWorld: fc.Arbitrary<ProviderNetworkWorld> = arbAwsPlan.map((plan) => {
  const networks: ProviderNetwork[] = [];
  const expectedNetworks: ExpectedNetwork[] = [];
  const subnets: { id: ProviderId; vpcId: ProviderId }[] = [];
  const virtualNetworkOf = new Map<ProviderId, ProviderId>();
  for (const [v, vpcPlan] of plan.vpcs.entries()) {
    const region = pick(AWS_REGIONS, vpcPlan.region);
    const vpcId = `arn:aws:ec2:${region}:${AWS_ACCOUNT}:vpc/vpc-${v.toString(16).padStart(8, "0")}`;
    const vpc: ProviderNetwork = { id: vpcId, name: `vpc-${v}`, region, kind: "virtual network" };
    networks.push(vpc);
    expectedNetworks.push({ ...vpc, availabilityZone: "none" });
    for (const [s, subnetPlan] of vpcPlan.subnets.entries()) {
      const id = `arn:aws:ec2:${region}:${AWS_ACCOUNT}:subnet/subnet-${v}${s}aa`;
      const zone =
        subnetPlan.zoneLetter === undefined ? undefined : `${region}${subnetPlan.zoneLetter}`;
      const virtualNetworkId =
        subnetPlan.link === "own" ? vpcId : `arn:aws:ec2:${region}:${AWS_ACCOUNT}:vpc/vpc-ffffffff`;
      const subnet: ProviderNetwork = {
        id,
        name: `subnet-${v}-${s}`,
        region,
        kind: "subnet",
        ...(zone === undefined ? {} : { zone }),
        virtualNetworkId,
      };
      networks.push(subnet);
      virtualNetworkOf.set(id, virtualNetworkId);
      expectedNetworks.push({
        id,
        name: subnet.name,
        region,
        kind: "subnet",
        availabilityZone: zone ?? "none",
      });
      subnets.push({ id, vpcId });
    }
  }

  const vms: ComputeEntity[] = [];
  const interfaces: InterfaceSample[] = [];
  for (const [i, vmPlan] of plan.vms.entries()) {
    const region = pick(AWS_REGIONS, vmPlan.region);
    const vmId = `arn:aws:ec2:${region}:${AWS_ACCOUNT}:instance/i-${i.toString(16).padStart(17, "0")}`;
    vms.push({
      providerId: vmId,
      kind: COMPUTE_KINDS.vm,
      name: `vm-${i}`,
      region,
      availabilityZone: `${region}${vmPlan.zoneLetter}`,
    });
    for (const [k, interfacePlan] of vmPlan.interfaces.entries()) {
      const primary = k === 0;
      const subnet = pick(subnets, interfacePlan.subnet);
      const eni = `eni-${i}${k}${"0".repeat(15)}`;
      const record: ProviderNetworkInterface = {
        id: `arn:aws:ec2:${region}:${AWS_ACCOUNT}:network-interface/${eni}`,
        name: interfacePlan.named ? `vm-${i}-if-${k}` : eni,
        vmProviderId: vmId,
        mac: interfacePlan.mac.text,
        ipAddresses: interfacePlan.addresses.map(({ text }) => text),
        connectionState: interfacePlan.disconnected ? "Disconnected" : "Connected",
        disconnectMethod: primary ? "block" : "detach",
        subnetId: subnet.id,
        vpcId: subnet.vpcId,
      };
      interfaces.push({
        record,
        mac: interfacePlan.mac.canonical,
        ipAddresses: canonicalAddresses(interfacePlan.addresses),
        attachment: !primary && interfacePlan.disconnected ? "detached" : "attached",
        isolated: interfacePlan.disconnected,
        vm: vmId,
        subnet: subnet.id,
        virtualNetwork: subnet.vpcId,
      });
    }
  }
  return { compute: computeOf(vms), interfaces, networks, expectedNetworks, virtualNetworkOf };
});

// ---------------------------------------------------------------------------------------------
// Azure
// ---------------------------------------------------------------------------------------------

const AZURE_LOCATIONS = ["westeurope", "eastus", "japaneast"] as const;
const AZURE_SUBSCRIPTION = "0b1f6471-1bf0-4dda-aec3-111122223333";

interface AzureNetworkPlan {
  readonly listed: boolean;
  /** The casing of a second listing of the network, or `undefined` where it is listed once. */
  readonly listedAgain: Casing | undefined;
}

const arbAzureNetworkPlan: fc.Arbitrary<AzureNetworkPlan> = fc.record({
  listed: fc.oneof(
    { weight: 4, arbitrary: fc.constant(true) },
    { weight: 1, arbitrary: fc.constant(false) },
  ),
  listedAgain: fc.option(arbCasing, { nil: undefined, freq: 3 }),
});

const arbAzurePlan = fc.record({
  vnets: fc.array(
    fc.record({
      location: fc.nat(),
      network: arbAzureNetworkPlan,
      subnets: fc.array(
        fc.record({
          network: arbAzureNetworkPlan,
          zone: fc.option(fc.constantFrom("1", "2", "3"), { nil: undefined }),
          link: arbVirtualNetworkLink,
          linkCasing: arbCasing,
        }),
        { minLength: 1, maxLength: 3 },
      ),
    }),
    { minLength: 1, maxLength: 3 },
  ),
  vms: fc.array(
    fc.record({
      location: fc.nat(),
      inCompute: fc.oneof(
        { weight: 4, arbitrary: fc.constant(true) },
        { weight: 1, arbitrary: fc.constant(false) },
      ),
      interfaces: fc.array(
        fc.record({
          plan: arbInterfacePlan,
          vmCasing: arbCasing,
          subnetCasing: arbCasing,
          vnetCasing: arbCasing,
        }),
        { maxLength: 3 },
      ),
    }),
    { minLength: 1, maxLength: 5 },
  ),
});

/**
 * An Azure subscription's interfaces and networks: virtual networks with their subnets, some
 * subnets carrying a zone, some networks left out of the list or listed a second time in another
 * casing, and virtual machines with no, one, or several block-method interfaces, connected or
 * carrying only the isolation group. Each interface names its VM, subnet, and virtual network in a
 * generated casing, and some VMs are not among the compute items.
 */
export const arbAzureNetworkWorld: fc.Arbitrary<ProviderNetworkWorld> = arbAzurePlan.map((plan) => {
  const first: ProviderNetwork[] = [];
  const again: ProviderNetwork[] = [];
  const expectedNetworks: ExpectedNetwork[] = [];
  /** Each network's id, and whether the reader finds it in the list. */
  const subnets: { id: ProviderId; listed: boolean; vnetId: ProviderId; vnetListed: boolean }[] =
    [];
  const virtualNetworkOf = new Map<ProviderId, ProviderId>();

  const list = (network: ProviderNetwork, networkPlan: AzureNetworkPlan): void => {
    if (!networkPlan.listed) {
      return;
    }
    first.push(network);
    expectedNetworks.push({
      id: network.id,
      name: network.name,
      region: network.region,
      kind: network.kind,
      availabilityZone: "none",
    });
    if (networkPlan.listedAgain !== undefined) {
      again.push({ ...network, id: recase(network.id, networkPlan.listedAgain) });
    }
  };

  for (const [v, vnetPlan] of plan.vnets.entries()) {
    const location = pick(AZURE_LOCATIONS, vnetPlan.location);
    const vnetId =
      `/subscriptions/${AZURE_SUBSCRIPTION}/resourceGroups/Rg-Net${v}` +
      `/providers/Microsoft.Network/virtualNetworks/VNet-${v}`;
    list(
      { id: vnetId, name: `VNet-${v}`, region: location, kind: "virtual network" },
      vnetPlan.network,
    );
    for (const [s, subnetPlan] of vnetPlan.subnets.entries()) {
      const id = `${vnetId}/subnets/Subnet-${s}`;
      // The subnet's own virtual network in a generated casing, or one that is not listed.
      const virtualNetworkId =
        subnetPlan.link === "own"
          ? recase(vnetId, subnetPlan.linkCasing)
          : `/subscriptions/${AZURE_SUBSCRIPTION}/resourceGroups/Rg-Gone` +
            `/providers/Microsoft.Network/virtualNetworks/VNet-Gone-${v}`;
      list(
        {
          id,
          name: `Subnet-${s}`,
          region: location,
          kind: "subnet",
          ...(subnetPlan.zone === undefined ? {} : { zone: subnetPlan.zone }),
          virtualNetworkId,
        },
        subnetPlan.network,
      );
      if (subnetPlan.network.listed) {
        // The reader names a listed virtual network as the list does (Req 14.7).
        virtualNetworkOf.set(
          id,
          subnetPlan.link === "own" && vnetPlan.network.listed ? vnetId : virtualNetworkId,
        );
      }
      subnets.push({
        id,
        listed: subnetPlan.network.listed,
        vnetId,
        vnetListed: vnetPlan.network.listed,
      });
    }
  }

  const vms: ComputeEntity[] = [];
  const interfaces: InterfaceSample[] = [];
  for (const [i, vmPlan] of plan.vms.entries()) {
    const location = pick(AZURE_LOCATIONS, vmPlan.location);
    const resourceGroup = `/subscriptions/${AZURE_SUBSCRIPTION}/resourceGroups/Rg-App${i}`;
    const vmId = `${resourceGroup}/providers/Microsoft.Compute/virtualMachines/Vm-${i}`;
    if (vmPlan.inCompute) {
      vms.push({
        providerId: vmId,
        kind: COMPUTE_KINDS.vm,
        name: `Vm-${i}`,
        region: location,
        availabilityZone: `${location}-1`,
      });
    }
    for (const [
      k,
      { plan: interfacePlan, vmCasing, subnetCasing, vnetCasing },
    ] of vmPlan.interfaces.entries()) {
      const subnet = pick(subnets, interfacePlan.subnet);
      const nicName = `Vm-${i}-Nic${k}`;
      const record: ProviderNetworkInterface = {
        id: `${resourceGroup}/providers/Microsoft.Network/networkInterfaces/${nicName}`,
        name: nicName,
        vmProviderId: recase(vmId, vmCasing),
        mac: interfacePlan.mac.text,
        ipAddresses: interfacePlan.addresses.map(({ text }) => text),
        connectionState: interfacePlan.disconnected ? "Disconnected" : "Connected",
        disconnectMethod: "block",
        subnetId: recase(subnet.id, subnetCasing),
        vpcId: recase(subnet.vnetId, vnetCasing),
      };
      interfaces.push({
        record,
        mac: interfacePlan.mac.canonical,
        ipAddresses: canonicalAddresses(interfacePlan.addresses),
        attachment: "attached",
        isolated: interfacePlan.disconnected,
        // The VM as the compute items name it, or the interface's own id where they lack the VM.
        vm: vmPlan.inCompute ? vmId : record.vmProviderId,
        // The network as the list names it, or the interface's own id where it is not listed.
        subnet: subnet.listed ? subnet.id : record.subnetId,
        virtualNetwork: subnet.vnetListed ? subnet.vnetId : record.vpcId,
      });
    }
  }
  return {
    compute: computeOf(vms),
    interfaces,
    networks: [...first, ...again],
    expectedNetworks,
    virtualNetworkOf,
  };
});
