// Feature: network-topology, Property 4: The provider mapping follows the Requirement 5 table.
// For all `ProviderNetworkInterface` and `ProviderNetwork` records, the AWS reader and the Azure
// reader each map every network interface to a Virtual_Interface Component of the interface's VM
// whose `mac`, `ipAddresses`, `connectionState`, and `disconnectMethod` are the record's, with no
// `faultStatus`, and whose group memberships are the interface's subnet Network and that subnet's
// VPC/virtual-network Network; map every subnet to a Network of kind `subnet` and every VPC or
// virtual network to a Network of kind `virtual network`; and report `connectionState`
// Disconnected exactly for an interface in the isolation state the second table of Requirement 8
// names.
//
// **Validates: Requirements 5.2, 5.6, 5.7, 5.18, 5.19, 8.13**
//
// The records come from `test/support/provider-network.ts` through a fake read client. The `mac`
// and `ipAddresses` are the record's in the text forms of Requirement 10, criterion 11: a MAC
// address in either case or with dashes is written lowercase with colons, a MAC that is `""` or
// no MAC address leaves the field out and keeps the interface, and the IP addresses are written in
// their text form, each once, without text that is no IP address. On Azure, the Virtual_Interface
// names its VM, subnet, and virtual network as the compute items and the network list name them,
// whatever casing the interface uses, and each listed network is reported once, in no single zone.
import type { RawExtensionItems } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { NETWORK_FIELDS, NETWORK_KINDS, NETWORK_SIGNALS } from "../src/declaration.js";
import { AWS_NETWORK_READER, AWS_NETWORK_SUPPORT } from "../src/provider/aws.js";
import { AZURE_NETWORK_READER, AZURE_NETWORK_SUPPORT } from "../src/provider/azure.js";
import { NETWORK_READER_KINDS } from "../src/provider/shared.js";
import {
  arbAwsNetworkWorld,
  arbAzureNetworkWorld,
  fakeNetworkReadClient,
  type ProviderNetworkWorld,
} from "./support/provider-network.js";

/** Checks the reader's items against the Requirement 5 table for the world's records. */
function expectTableMapping(items: RawExtensionItems, world: ProviderNetworkWorld): void {
  // Of the Network_Extension's kinds, Virtual_Interfaces, Networks, and their memberships only:
  // no Network_Port, Switch, or Network_Cable (Req 5.15, 5.19).
  expect(items.links ?? []).toEqual([]);
  expect(items.fallbackResources ?? []).toEqual([]);
  expect(items.computeRelationships ?? []).toEqual([]);

  // One Virtual_Interface per listed interface, also where the MAC address is left out (Req 5.2).
  const components = items.components ?? [];
  expect(components).toHaveLength(world.interfaces.length);
  for (const [index, sample] of world.interfaces.entries()) {
    const { record } = sample;
    const component = components[index];
    expect(component).toStrictEqual({
      providerId: record.id,
      kind: NETWORK_KINDS.virtualInterface,
      name: record.name,
      entityProviderId: sample.vm,
      // The Connection_State only: no fault status (Req 5.19).
      healthSignals: [{ name: NETWORK_SIGNALS.connectionState, value: record.connectionState }],
      fields: {
        ...(sample.mac === undefined ? {} : { [NETWORK_FIELDS.mac]: sample.mac }),
        [NETWORK_FIELDS.ipAddresses]: sample.ipAddresses,
        [NETWORK_FIELDS.connectionState]: record.connectionState,
        // The record's disconnect method (Req 5.18).
        [NETWORK_FIELDS.disconnectMethod]: record.disconnectMethod,
      },
      // The subnet Network and that subnet's VPC/virtual-network Network (Req 5.7).
      groupEntities: [sample.subnet, sample.virtualNetwork],
    });
    // Disconnected exactly in the isolation state of the second table of Requirement 8 (Req 8.13).
    expect(component?.fields[NETWORK_FIELDS.connectionState] === "Disconnected").toBe(
      sample.isolated,
    );
  }

  // Each subnet a Network of kind `subnet`, each VPC or virtual network one of kind
  // `virtual network`, without VLAN identifier or fault status (Req 5.6, 5.19).
  const entities = items.entities ?? [];
  expect(entities).toStrictEqual(
    world.expectedNetworks.map((network) => ({
      providerId: network.id,
      kind: NETWORK_KINDS.network,
      name: network.name,
      region: network.region,
      availabilityZone: network.availabilityZone,
      healthSignals: [],
      fields: { [NETWORK_FIELDS.networkKind]: network.kind },
    })),
  );
}

describe("Property 4: The provider mapping follows the Requirement 5 table", () => {
  it("maps the AWS interfaces, subnets, and VPCs by the AWS column", async () => {
    await fc.assert(
      fc.asyncProperty(arbAwsNetworkWorld, async (world) => {
        const items = await AWS_NETWORK_READER.read({
          client: fakeNetworkReadClient(world),
          compute: world.compute,
        });
        expectTableMapping(items, world);
      }),
    );
  });

  it("maps the Azure interfaces, subnets, and virtual networks by the Azure column", async () => {
    await fc.assert(
      fc.asyncProperty(arbAzureNetworkWorld, async (world) => {
        const items = await AZURE_NETWORK_READER.read({
          client: fakeNetworkReadClient(world),
          compute: world.compute,
        });
        expectTableMapping(items, world);
      }),
    );
  });

  it("gives each Provider_Support one reader of the network-interfaces kinds", () => {
    for (const support of [AWS_NETWORK_SUPPORT, AZURE_NETWORK_SUPPORT]) {
      expect(support.readers).toHaveLength(1);
      expect(support.readers[0]?.kinds).toEqual(NETWORK_READER_KINDS);
    }
    expect(AWS_NETWORK_SUPPORT.readers[0]).toBe(AWS_NETWORK_READER);
    expect(AZURE_NETWORK_SUPPORT.readers[0]).toBe(AZURE_NETWORK_READER);
  });
});
