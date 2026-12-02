// Unit tests of the Azure reader's virtual-switch derivation (task 14.4): one list of each kind per
// read, every Virtual_Switch in no single zone, `virtualNetworkId` kept through `regionWide` in the
// casing of the Networks so that each subnet gets its uplink, and a refused list reporting nothing,
// derived items included (Req 5.15, 5.21, 14.2, 14.5).
import type {
  AzureNetworkReadClient,
  ComputeItems,
  ProviderId,
  ProviderNetwork,
  ProviderNetworkInterface,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { NETWORK_KINDS } from "../declaration.js";
import { AZURE_NETWORK_READER } from "./azure.js";

const id = (value: string) => value as ProviderId;
const NO_COMPUTE: ComputeItems = { regions: [], availabilityZones: [], entities: [] };

const VNET = id(
  "/subscriptions/s/resourceGroups/rg/providers/Microsoft.Network/virtualNetworks/vn",
);
const SUBNET_A = id(`${VNET}/subnets/a`);
const SUBNET_B = id(`${VNET}/subnets/b`);

// ARM gives the subnets' virtual network id and the interface's ids in another casing.
const NETWORKS: ProviderNetwork[] = [
  { id: VNET, name: "vn", region: "westeurope", kind: "virtual network" },
  {
    id: SUBNET_A,
    name: "a",
    region: "westeurope",
    zone: "1",
    kind: "subnet",
    virtualNetworkId: id(VNET.toUpperCase()),
  },
  {
    id: SUBNET_B,
    name: "b",
    region: "westeurope",
    kind: "subnet",
    virtualNetworkId: id(VNET.toLowerCase()),
  },
];

const INTERFACE: ProviderNetworkInterface = {
  id: id("/subscriptions/s/resourceGroups/rg/providers/Microsoft.Network/networkInterfaces/nic"),
  name: "nic",
  vmProviderId: id(
    "/subscriptions/s/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm",
  ),
  mac: "00:0d:3a:00:00:01",
  ipAddresses: ["10.1.0.4"],
  connectionState: "Connected",
  disconnectMethod: "block",
  subnetId: id(SUBNET_A.toLowerCase()),
  vpcId: id(VNET.toLowerCase()),
};

/** A fake read client that counts the calls of each list. */
function fakeClient(
  interfaces: ProviderNetworkInterface[],
  networks: ProviderNetwork[] | Error,
): AzureNetworkReadClient & { calls: { interfaces: number; networks: number } } {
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

describe("AZURE_NETWORK_READER derivation", () => {
  it("makes one list of each kind per read, whatever the derived output", async () => {
    for (const [interfaces, networks] of [
      [[], []],
      [[INTERFACE], NETWORKS],
    ] as const) {
      const client = fakeClient([...interfaces], [...networks]);
      await AZURE_NETWORK_READER.read({ client, compute: NO_COMPUTE });
      expect(client.calls).toEqual({ interfaces: 1, networks: 1 });
    }
  });

  it("places every Virtual_Switch in no single zone", async () => {
    const client = fakeClient([INTERFACE], NETWORKS);
    const items = await AZURE_NETWORK_READER.read({ client, compute: NO_COMPUTE });
    const switches = (items.entities ?? []).filter((e) => e.kind === NETWORK_KINDS.switch);
    expect(switches).toHaveLength(3);
    for (const entity of switches) {
      expect(entity.availabilityZone).toBe("none");
    }
  });

  it("keeps each subnet's virtual network, so each subnet gets its uplink", async () => {
    const client = fakeClient([INTERFACE], NETWORKS);
    const { links = [] } = await AZURE_NETWORK_READER.read({ client, compute: NO_COMPUTE });
    expect(links.filter((l) => l.kind === NETWORK_KINDS.networkCable)).toHaveLength(2);
    // The interface in another casing still gets its access port and Virtual_Link.
    expect(links.filter((l) => l.kind === NETWORK_KINDS.virtualLink)).toHaveLength(1);
  });

  it("reports no item, derived items included, when a list is refused", async () => {
    const client = fakeClient([INTERFACE], new Error("AuthorizationFailed"));
    await expect(AZURE_NETWORK_READER.read({ client, compute: NO_COMPUTE })).rejects.toThrow(
      "AuthorizationFailed",
    );
  });
});
