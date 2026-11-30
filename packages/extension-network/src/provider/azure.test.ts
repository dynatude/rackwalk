// Unit tests of the Azure interface-operation entries (network-topology design.md, "The
// Provider_Supports" and design choice 11; the Azure column of the second table of
// Requirement 8), through a recording fake of `AzureInterfaceOperationClient` that keeps the
// interfaces, their records, the isolation groups, and the caller's permitted actions, and logs
// every call in order:
// - Disconnect_Interface records the network security group, or none, before it puts the
//   isolation group in its place (Req 8.14), and creates the isolation group of the subscription
//   and region on first use and reuses it after (Req 8.16);
// - Connect_Interface puts the recorded group, or none, back, then removes the record; with no
//   record it rejects and changes nothing (Req 8.15);
// - `checkPermission` is Permitted only where every needed action is granted at the interface's
//   scope, Refused where any is not, and Unknown where Azure gives no answer (Req 8.11).
import type {
  AzureInterfaceOperationClient,
  AzureInterfaceRecord,
  AzureNetworkInterfaceDescription,
  OperationPermission,
  ProviderId,
  ProviderOperationContext,
  ProviderOperationSupport,
  ProviderPermission,
} from "@rackwalk/contract";
import { beforeEach, describe, expect, it } from "vitest";
import { NETWORK_KINDS } from "../declaration.js";
import { AZURE_CONNECT_INTERFACE, AZURE_DISCONNECT_INTERFACE } from "./azure.js";
import { InterfaceOperationError } from "./shared.js";

/** The state of one network interface in the fake subscription. */
interface FakeInterface {
  subscriptionId: string;
  resourceGroup: string;
  region: string;
  networkSecurityGroupId: ProviderId | undefined;
  record: AzureInterfaceRecord | undefined;
}

/** One logged call of the fake client. */
interface Call {
  method: keyof AzureInterfaceOperationClient;
  args: unknown[];
}

/** The calls that change something at the provider. */
const CHANGING: readonly Call["method"][] = [
  "createIsolationGroup",
  "writeRecord",
  "removeRecord",
  "setNetworkSecurityGroup",
];

class RecordingAzureClient implements AzureInterfaceOperationClient {
  readonly calls: Call[] = [];
  readonly interfaces = new Map<ProviderId, FakeInterface>();
  /** The isolation group id of each subscription and region, by `subscriptionId/region`. */
  readonly isolationGroups = new Map<string, ProviderId>();
  /** The caller's permitted actions at every scope. */
  permissions: readonly ProviderPermission[] = [{ actions: ["Microsoft.Network/*"] }];
  /** Where set, `permissionsForResource` rejects with this error. */
  permissionsError: Error | undefined;

  private log(method: Call["method"], ...args: unknown[]): void {
    this.calls.push({ method, args });
  }

  private get(interfaceId: ProviderId): FakeInterface {
    const state = this.interfaces.get(interfaceId);
    if (state === undefined) {
      throw new Error("ResourceNotFound");
    }
    return state;
  }

  /** The logged calls that change something at the provider, by method. */
  changes(): Call["method"][] {
    return this.calls.map((call) => call.method).filter((method) => CHANGING.includes(method));
  }

  async describeNetworkInterface(
    interfaceId: ProviderId,
  ): Promise<AzureNetworkInterfaceDescription> {
    this.log("describeNetworkInterface", interfaceId);
    const state = this.get(interfaceId);
    return {
      id: interfaceId,
      subscriptionId: state.subscriptionId,
      resourceGroup: state.resourceGroup,
      region: state.region,
      ...(state.networkSecurityGroupId === undefined
        ? {}
        : { networkSecurityGroupId: state.networkSecurityGroupId }),
      ...(state.record === undefined ? {} : { record: { ...state.record } }),
    };
  }

  async findIsolationGroup(
    subscriptionId: string,
    region: string,
  ): Promise<ProviderId | undefined> {
    this.log("findIsolationGroup", subscriptionId, region);
    return this.isolationGroups.get(`${subscriptionId}/${region}`);
  }

  async createIsolationGroup(
    subscriptionId: string,
    resourceGroup: string,
    region: string,
  ): Promise<ProviderId> {
    this.log("createIsolationGroup", subscriptionId, resourceGroup, region);
    const groupId = `/subscriptions/${subscriptionId}/resourceGroups/${resourceGroup}/providers/Microsoft.Network/networkSecurityGroups/rackwalk-isolation-${region}`;
    this.isolationGroups.set(`${subscriptionId}/${region}`, groupId);
    return groupId;
  }

  async writeRecord(interfaceId: ProviderId, record: AzureInterfaceRecord): Promise<void> {
    this.log("writeRecord", interfaceId, { ...record });
    this.get(interfaceId).record = { ...record };
  }

  async removeRecord(interfaceId: ProviderId): Promise<void> {
    this.log("removeRecord", interfaceId);
    this.get(interfaceId).record = undefined;
  }

  async setNetworkSecurityGroup(
    interfaceId: ProviderId,
    networkSecurityGroupId: ProviderId | null,
  ): Promise<void> {
    this.log("setNetworkSecurityGroup", interfaceId, networkSecurityGroupId);
    this.get(interfaceId).networkSecurityGroupId = networkSecurityGroupId ?? undefined;
  }

  async permissionsForResource(scope: ProviderId): Promise<readonly ProviderPermission[]> {
    this.log("permissionsForResource", scope);
    if (this.permissionsError !== undefined) {
      throw this.permissionsError;
    }
    return this.permissions;
  }
}

const SUBSCRIPTION = "00000000-0000-0000-0000-000000000001";
const GROUP = "rg-web";
const NSG_WEB = `/subscriptions/${SUBSCRIPTION}/resourceGroups/${GROUP}/providers/Microsoft.Network/networkSecurityGroups/nsg-web`;

function nic(name: string): ProviderId {
  return `/subscriptions/${SUBSCRIPTION}/resourceGroups/${GROUP}/providers/Microsoft.Network/networkInterfaces/${name}`;
}

const WITH_GROUP = nic("nic-web");
const WITHOUT_GROUP = nic("nic-bare");
const NO_LOCATION = nic("nic-nowhere");

let client: RecordingAzureClient;

beforeEach(() => {
  client = new RecordingAzureClient();
  client.interfaces.set(WITH_GROUP, {
    subscriptionId: SUBSCRIPTION,
    resourceGroup: GROUP,
    region: "westeurope",
    networkSecurityGroupId: NSG_WEB,
    record: undefined,
  });
  client.interfaces.set(WITHOUT_GROUP, {
    subscriptionId: SUBSCRIPTION,
    resourceGroup: GROUP,
    region: "westeurope",
    networkSecurityGroupId: undefined,
    record: undefined,
  });
  client.interfaces.set(NO_LOCATION, {
    subscriptionId: SUBSCRIPTION,
    resourceGroup: GROUP,
    region: "",
    networkSecurityGroupId: NSG_WEB,
    record: undefined,
  });
});

function context(interfaceId: ProviderId): ProviderOperationContext<AzureInterfaceOperationClient> {
  return {
    client,
    target: {
      kind: NETWORK_KINDS.virtualInterface,
      providerId: interfaceId,
      entityProviderId: `/subscriptions/${SUBSCRIPTION}/resourceGroups/${GROUP}/providers/Microsoft.Compute/virtualMachines/vm-web`,
      fields: {},
    },
  };
}

function checkPermission(
  entry: ProviderOperationSupport<AzureInterfaceOperationClient>,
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

function isolationGroup(): ProviderId | undefined {
  return client.isolationGroups.get(`${SUBSCRIPTION}/westeurope`);
}

describe("Azure Disconnect_Interface", () => {
  it("records the network security group before it puts a new isolation group in its place", async () => {
    await expect(AZURE_DISCONNECT_INTERFACE.run(context(WITH_GROUP))).resolves.toEqual({
      completion: "completed",
    });

    expect(client.changes()).toEqual([
      "createIsolationGroup",
      "writeRecord",
      "setNetworkSecurityGroup",
    ]);
    expect(client.calls.find((call) => call.method === "createIsolationGroup")?.args).toEqual([
      SUBSCRIPTION,
      GROUP,
      "westeurope",
    ]);
    expect(client.calls.find((call) => call.method === "writeRecord")?.args).toEqual([
      WITH_GROUP,
      { method: "block", networkSecurityGroupId: NSG_WEB },
    ]);
    expect(isolationGroup()).toBeDefined();
    expect(state(WITH_GROUP).networkSecurityGroupId).toBe(isolationGroup());
  });

  it("records that an interface had no network security group", async () => {
    await AZURE_DISCONNECT_INTERFACE.run(context(WITHOUT_GROUP));

    expect(state(WITHOUT_GROUP).record).toEqual({ method: "block", networkSecurityGroupId: null });
    expect(state(WITHOUT_GROUP).networkSecurityGroupId).toBe(isolationGroup());
  });

  it("creates the isolation group on first use and reuses it after", async () => {
    await AZURE_DISCONNECT_INTERFACE.run(context(WITH_GROUP));
    await AZURE_DISCONNECT_INTERFACE.run(context(WITHOUT_GROUP));

    expect(client.calls.filter((call) => call.method === "createIsolationGroup")).toHaveLength(1);
    expect(state(WITH_GROUP).networkSecurityGroupId).toBe(isolationGroup());
    expect(state(WITHOUT_GROUP).networkSecurityGroupId).toBe(isolationGroup());
  });

  it("refuses an interface with no location before it sends anything", async () => {
    const run = AZURE_DISCONNECT_INTERFACE.run(context(NO_LOCATION));

    await expect(run).rejects.toBeInstanceOf(InterfaceOperationError);
    expect(client.calls.map((call) => call.method)).toEqual(["describeNetworkInterface"]);
  });
});

describe("Azure Connect_Interface", () => {
  it("puts the recorded network security group back, then removes the record", async () => {
    await AZURE_DISCONNECT_INTERFACE.run(context(WITH_GROUP));
    client.calls.length = 0;

    await expect(AZURE_CONNECT_INTERFACE.run(context(WITH_GROUP))).resolves.toEqual({
      completion: "completed",
    });

    expect(client.changes()).toEqual(["setNetworkSecurityGroup", "removeRecord"]);
    expect(state(WITH_GROUP).networkSecurityGroupId).toBe(NSG_WEB);
    expect(state(WITH_GROUP).record).toBeUndefined();
  });

  it("puts no network security group back where the record names none", async () => {
    await AZURE_DISCONNECT_INTERFACE.run(context(WITHOUT_GROUP));
    client.calls.length = 0;

    await AZURE_CONNECT_INTERFACE.run(context(WITHOUT_GROUP));

    expect(client.calls.find((call) => call.method === "setNetworkSecurityGroup")?.args).toEqual([
      WITHOUT_GROUP,
      null,
    ]);
    expect(state(WITHOUT_GROUP).networkSecurityGroupId).toBeUndefined();
    expect(state(WITHOUT_GROUP).record).toBeUndefined();
  });

  it("rejects a Connect with no record and changes nothing", async () => {
    const run = AZURE_CONNECT_INTERFACE.run(context(WITH_GROUP));

    await expect(run).rejects.toBeInstanceOf(InterfaceOperationError);
    await expect(run).rejects.toMatchObject({
      category: "Conflict",
      message: expect.stringMatching(/earlier traffic rules .* not recorded/),
    });
    expect(client.changes()).toEqual([]);
    expect(state(WITH_GROUP).networkSecurityGroupId).toBe(NSG_WEB);
  });
});

describe("Azure checkPermission", () => {
  it("is Permitted where every needed action is granted at the interface's scope", async () => {
    await expect(checkPermission(AZURE_DISCONNECT_INTERFACE, WITH_GROUP)).resolves.toBe(
      "Permitted",
    );

    expect(client.calls.find((call) => call.method === "permissionsForResource")?.args).toEqual([
      WITH_GROUP,
    ]);
    expect(client.changes()).toEqual([]);
  });

  it("is Refused where an action is excluded through notActions", async () => {
    client.permissions = [
      {
        actions: ["Microsoft.Network/*"],
        notActions: ["Microsoft.Network/networkSecurityGroups/join/action"],
      },
    ];

    await expect(checkPermission(AZURE_DISCONNECT_INTERFACE, WITH_GROUP)).resolves.toBe("Refused");
  });

  it("needs the isolation group's creation only where the subscription and region hold none", async () => {
    // Change and use the interface and groups, but not create a network security group.
    client.permissions = [
      {
        actions: [
          "Microsoft.Network/networkInterfaces/write",
          "Microsoft.Network/networkSecurityGroups/join/action",
        ],
      },
    ];

    await expect(checkPermission(AZURE_DISCONNECT_INTERFACE, WITH_GROUP)).resolves.toBe("Refused");

    client.isolationGroups.set(`${SUBSCRIPTION}/westeurope`, `${NSG_WEB}-isolation`);
    await expect(checkPermission(AZURE_DISCONNECT_INTERFACE, WITH_GROUP)).resolves.toBe(
      "Permitted",
    );
  });

  it("needs the join action for Connect only where the record names a group", async () => {
    client.permissions = [{ actions: ["Microsoft.Network/networkInterfaces/write"] }];
    client.interfaces.set(WITH_GROUP, {
      ...state(WITH_GROUP),
      record: { method: "block", networkSecurityGroupId: NSG_WEB },
    });
    client.interfaces.set(WITHOUT_GROUP, {
      ...state(WITHOUT_GROUP),
      record: { method: "block", networkSecurityGroupId: null },
    });

    await expect(checkPermission(AZURE_CONNECT_INTERFACE, WITH_GROUP)).resolves.toBe("Refused");
    await expect(checkPermission(AZURE_CONNECT_INTERFACE, WITHOUT_GROUP)).resolves.toBe(
      "Permitted",
    );
  });

  it("is Unknown for a Connect with no record, without asking Azure", async () => {
    await expect(checkPermission(AZURE_CONNECT_INTERFACE, WITH_GROUP)).resolves.toBe("Unknown");

    expect(client.calls.filter((call) => call.method === "permissionsForResource")).toEqual([]);
  });

  it("is Unknown where Azure gives no permission list", async () => {
    client.permissionsError = new Error("AuthorizationFailed");

    await expect(checkPermission(AZURE_DISCONNECT_INTERFACE, WITH_GROUP)).resolves.toBe("Unknown");
  });
});
