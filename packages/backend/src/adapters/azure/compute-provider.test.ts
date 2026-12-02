import type { OperationTarget, ProviderOperationSupport } from "@rackwalk/contract";
import {
  COMPUTE_KINDS,
  type ComputeItems,
  type ProviderId,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  AZURE_MOCK_SUBSCRIPTION,
  azureVmId,
  mockAzureApis,
} from "../../../test/support/mock-azure-client.js";
import { SecretValue } from "../../config/secrets.js";
import type { CredentialSource } from "../factory.js";
import { SuspendedPowerOffError } from "../vm-operation-support.js";
import {
  AzureClient,
  type AzureVirtualMachine,
  type AzureVmRecord,
  type AzureVmSize,
} from "./client.js";
import {
  AZURE_VM_OPERATION_ENTRIES,
  type AzureOperationClient,
  type AzurePermission,
  type AzureVmAction,
  type AzureVmReadClient,
  azureGrants,
  azureVmOperationEntries,
  readAzureVms,
} from "./compute-provider.js";
import { AzurePendingTransitions } from "./pending-transitions.js";
import type { AzureStatusInput } from "./status.js";

const EMPTY: ComputeItems = { regions: [], availabilityZones: [], entities: [] };

const vmId = (name: string) =>
  `/subscriptions/s/resourceGroups/RG/providers/Microsoft.Compute/virtualMachines/${name}` as ProviderId;

function record(overrides: Partial<AzureVmRecord> & Pick<AzureVmRecord, "name">): AzureVmRecord {
  return {
    id: vmId(overrides.name),
    location: "westeurope",
    zone: "1",
    vmSize: "Standard_D2s_v5",
    vcpusAvailable: undefined,
    hibernationEnabled: false,
    statusCodes: ["ProvisioningState/succeeded", "PowerState/running"],
    statusTime: 1_000,
    timeCreated: undefined,
    ...overrides,
  };
}

function client(input: {
  vms: AzureVmRecord[];
  availability?: Record<string, AzureStatusInput>;
  sizes?: Record<string, Record<string, AzureVmSize>>;
  pending?: ReadonlySet<string>;
}): AzureVmReadClient & { sizeReads: string[] } {
  const sizeReads: string[] = [];
  return {
    sizeReads,
    listVirtualMachines: async () => {
      const byLocation = new Map<string, AzureVmRecord[]>();
      for (const vm of input.vms) {
        byLocation.set(vm.location, [...(byLocation.get(vm.location) ?? []), vm]);
      }
      return byLocation;
    },
    listAvailabilityStatuses: async () => new Map(Object.entries(input.availability ?? {})),
    vmSizes: async (location) => {
      sizeReads.push(location);
      return new Map(Object.entries(input.sizes?.[location] ?? {}));
    },
    isTransitionPending: (id) => input.pending?.has(id.toLowerCase()) === true,
  };
}

describe("readAzureVms", () => {
  it("reports each virtual machine as a VM with its location, zone, status, size, and hibernation", async () => {
    const fake = client({
      vms: [
        record({ name: "web", hibernationEnabled: true }),
        record({
          name: "db",
          location: "eastus",
          zone: undefined,
          statusCodes: ["PowerState/deallocated", "HibernationState/Hibernated"],
        }),
        record({ name: "batch", location: "northeurope", vmSize: undefined }),
      ],
      availability: {
        [vmId("db").toLowerCase()]: { availabilityState: "Unavailable", reasonType: "Unplanned" },
      },
      sizes: {
        westeurope: { standard_d2s_v5: { vcpuCount: 2, memoryBytes: 8 * 1024 ** 3 } },
      },
    });
    const { entities = [] } = await readAzureVms({ client: fake, compute: EMPTY });
    // A location without a sized machine reads no sizes.
    expect(fake.sizeReads.sort()).toEqual(["eastus", "westeurope"]);
    expect(entities.map((vm) => vm.name)).toEqual(["web", "db", "batch"]);
    const [web, db, batch] = entities;
    expect(web).toMatchObject({
      providerId: vmId("web"),
      kind: COMPUTE_KINDS.vm,
      region: "westeurope",
      availabilityZone: "1",
      healthSignals: [{ name: STATUS_SIGNAL, value: "ok" }],
      fields: { powerState: "Running", vcpuCount: 2, memoryBytes: 8 * 1024 ** 3, canSuspend: true },
    });
    // No zone: one Availability_Zone named after the Region (Req 2.5).
    expect(db).toMatchObject({
      region: "eastus",
      availabilityZone: "eastus",
      healthSignals: [{ name: STATUS_SIGNAL, value: "fault" }],
      fields: { powerState: "Suspended", vcpuCount: 0, memoryBytes: 0, canSuspend: false },
    });
    expect(batch).toMatchObject({ region: "northeurope", availabilityZone: "1" });
    for (const vm of entities) {
      expect(vm.pairAssociations?.[COMPUTE_KINDS.hostingAssociation]).toBeUndefined();
    }
  });

  it("rejects with the error of a failed read", async () => {
    const failure = new Error("refused");
    const fake: AzureVmReadClient = {
      ...client({ vms: [record({ name: "web" })] }),
      listAvailabilityStatuses: async () => {
        throw failure;
      },
    };
    await expect(readAzureVms({ client: fake, compute: EMPTY })).rejects.toBe(failure);
  });
});

describe("readAzureVms with a pending transition", () => {
  it("reports Pending for a machine that a VM Operation is between its requests", async () => {
    const fake = client({
      vms: [
        record({ name: "web", statusCodes: ["PowerState/stopped"] }),
        record({ name: "db", statusCodes: ["PowerState/stopped"] }),
      ],
      pending: new Set([vmId("web").toLowerCase()]),
    });
    const { entities = [] } = await readAzureVms({ client: fake, compute: EMPTY });
    expect(entities.map((vm) => vm.fields.powerState)).toEqual(["Pending", "Stopped"]);
  });
});

describe("readAzureVms tags through the mocked ARM (hall-polish Req 25.2, 25.4)", () => {
  const machine = (name: string, tags?: Record<string, string>): AzureVirtualMachine => ({
    id: azureVmId("RG", name),
    name,
    location: "westeurope",
    zones: ["1"],
    instanceView: { statuses: [{ code: "PowerState/running" }] },
    ...(tags !== undefined ? { tags } : {}),
  });

  async function read(vms: AzureVirtualMachine[]) {
    const arm = mockAzureApis({ vms });
    const credentials: CredentialSource = {
      current: () => ({
        tenantId: new SecretValue("tenant"),
        clientId: new SecretValue("client"),
        clientSecret: new SecretValue("connection-read-secret"),
        subscriptionId: new SecretValue(AZURE_MOCK_SUBSCRIPTION),
      }),
    };
    const azureClient = new AzureClient({ credentials, createApis: arm.createApis });
    const { entities = [] } = await readAzureVms({ client: azureClient, compute: EMPTY });
    return { arm, entities };
  }

  it("reports each VM's tags as name=value entries in the order of the names", async () => {
    const { entities } = await read([
      machine("web", { team: "web", env: "prod", Owner: "ops", backup: "" }),
      machine("empty", {}),
      machine("bare"),
    ]);
    const tagsOf = new Map(entities.map((vm) => [vm.name, vm.fields.tags]));
    // By UTF-16 code units: upper case before lower case.
    expect(tagsOf.get("web")).toEqual(["Owner=ops", "backup=", "env=prod", "team=web"]);
    expect(tagsOf.get("empty")).toEqual([]);
    expect(tagsOf.get("bare")).toEqual([]);
  });

  it("makes the same requests as a read of untagged machines, of today's request types only", async () => {
    const tagged = await read([machine("web", { env: "prod" }), machine("bare")]);
    const untagged = await read([machine("web"), machine("bare")]);
    expect(tagged.arm.requests).toEqual(untagged.arm.requests);
    expect(tagged.arm.requestsOf("virtualMachines.listAll").length).toBeGreaterThan(0);
    const today = [
      "getToken",
      "virtualMachines.listAll",
      "virtualMachines.get",
      "virtualMachineSizes.list",
      "availabilityStatuses.listBySubscriptionId",
      "availabilityStatuses.getByResource",
    ];
    for (const { api } of tagged.arm.requests) {
      expect(today).toContain(api);
    }
  });
});

/** A fake operation client that records each action and answers through `answer`. */
function operationClient(
  input: {
    answer?: (action: AzureVmAction, index: number) => Promise<{ operationId?: string }>;
    /** The async operation id of each request's 202, before its answer; no 202 where absent. */
    accept?: (index: number) => string | undefined;
    permissions?: readonly AzurePermission[] | Error;
    pending?: AzurePendingTransitions;
  } = {},
) {
  const actions: AzureVmAction[] = [];
  const pendingDuring: boolean[] = [];
  const fake: AzureOperationClient = {
    runVmAction: async (id, action, onAccepted) => {
      actions.push(action);
      pendingDuring.push(input.pending?.has(id) === true);
      if (input.accept !== undefined) onAccepted?.(input.accept(actions.length - 1));
      return (await input.answer?.(action, actions.length - 1)) ?? {};
    },
    permissionsForResource: async () => {
      if (input.permissions instanceof Error) throw input.permissions;
      return input.permissions ?? [];
    },
  };
  return { fake, actions, pendingDuring };
}

function entry(
  entries: readonly ProviderOperationSupport<AzureOperationClient>[],
  name: string,
): ProviderOperationSupport<AzureOperationClient> {
  const found = entries.find((candidate) => candidate.operation === name);
  if (found === undefined) throw new Error(`No entry ${name}`);
  return found;
}

const target = (powerState = "Running"): OperationTarget => ({
  kind: COMPUTE_KINDS.vm,
  providerId: vmId("web"),
  fields: { powerState },
});

describe("AZURE_VM_OPERATION_ENTRIES", () => {
  it("holds one entry for each of the six VM Operations", () => {
    expect(AZURE_VM_OPERATION_ENTRIES.map((e) => e.operation)).toEqual([
      "Power_On",
      "Power_Off",
      "Force_Power_Off",
      "Reboot",
      "Suspend",
      "Resume",
    ]);
  });

  it("sends the request of the table and returns the async operation id, completed", async () => {
    const cases: [string, AzureVmAction[]][] = [
      ["Power_On", [{ action: "start" }]],
      ["Power_Off", [{ action: "deallocate", hibernate: false }]],
      ["Reboot", [{ action: "restart" }]],
      ["Suspend", [{ action: "deallocate", hibernate: true }]],
      ["Resume", [{ action: "start" }]],
    ];
    for (const [name, expected] of cases) {
      const { fake, actions } = operationClient({ answer: async () => ({ operationId: "op-1" }) });
      const result = await entry(AZURE_VM_OPERATION_ENTRIES, name).run({
        client: fake,
        target: target(name === "Power_On" || name === "Resume" ? "Stopped" : "Running"),
      });
      expect(actions).toEqual(expected);
      expect(result).toEqual({ requestId: "op-1", completion: "completed" });
    }
  });

  it("sends Force_Power_Off's deallocate only after the power off completed, Pending in between", async () => {
    const pending = new AzurePendingTransitions();
    const entries = azureVmOperationEntries(pending);
    let releaseFirst: () => void = () => {};
    const { fake, actions, pendingDuring } = operationClient({
      pending,
      answer: (_action, index) =>
        index === 0
          ? new Promise((resolve) => {
              releaseFirst = () => resolve({ operationId: "op-power-off" });
            })
          : Promise.resolve({ operationId: "op-deallocate" }),
    });
    const run = entry(entries, "Force_Power_Off").run({ client: fake, target: target() });
    await Promise.resolve();
    expect(actions).toEqual([{ action: "powerOff", skipShutdown: true }]);
    expect(pending.has(vmId("web"))).toBe(true);
    releaseFirst();
    const result = await run;
    expect(actions).toEqual([
      { action: "powerOff", skipShutdown: true },
      { action: "deallocate", hibernate: false },
    ]);
    expect(pendingDuring).toEqual([true, true]);
    expect(pending.has(vmId("web"))).toBe(false);
    expect(result).toEqual({ requestId: "op-power-off", completion: "completed" });
  });

  it("calls accepted on the 202 of the first request, before the completion (design choice 3)", async () => {
    let releaseFirst: () => void = () => {};
    const { fake } = operationClient({
      accept: (index) => (index === 0 ? "op-power-off" : "op-deallocate"),
      answer: (_action, index) =>
        index === 0
          ? new Promise((resolve) => {
              releaseFirst = () => resolve({ operationId: "op-power-off" });
            })
          : Promise.resolve({ operationId: "op-deallocate" }),
    });
    const acknowledgements: (string | undefined)[] = [];
    let settled = false;
    const run = entry(AZURE_VM_OPERATION_ENTRIES, "Force_Power_Off")
      .run({ client: fake, target: target(), accepted: (id) => acknowledgements.push(id) })
      .finally(() => {
        settled = true;
      });
    await Promise.resolve();
    expect(acknowledgements).toEqual(["op-power-off"]);
    expect(settled).toBe(false);
    releaseFirst();
    expect(await run).toEqual({ requestId: "op-power-off", completion: "completed" });
    expect(acknowledgements).toEqual(["op-power-off"]);
  });

  it("calls Power_Off's accepted once, before completion, even where the 202 is reported twice", async () => {
    const request = held();
    const actions: AzureVmAction[] = [];
    const fake: AzureOperationClient = {
      runVmAction: async (_id, action, onAccepted) => {
        actions.push(action);
        onAccepted?.("op-deallocate");
        onAccepted?.("op-deallocate");
        return request.answer;
      },
      permissionsForResource: async () => [],
    };
    const acknowledgements: (string | undefined)[] = [];
    let settled = false;
    const run = entry(AZURE_VM_OPERATION_ENTRIES, "Power_Off")
      .run({ client: fake, target: target(), accepted: (id) => acknowledgements.push(id) })
      .finally(() => {
        settled = true;
      });
    await Promise.resolve();
    // Graceful: a deallocate, which shuts the guest down, and no power off without shutdown.
    expect(actions).toEqual([{ action: "deallocate", hibernate: false }]);
    expect(acknowledgements).toEqual(["op-deallocate"]);
    expect(settled).toBe(false);
    request.release({ operationId: "op-deallocate" });
    expect(await run).toEqual({ requestId: "op-deallocate", completion: "completed" });
    expect(acknowledgements).toEqual(["op-deallocate"]);
  });

  it("calls accepted without an id where the 202 gives none, and not at all without a 202", async () => {
    const withoutId: (string | undefined)[] = [];
    const accepting = operationClient({ accept: () => "" });
    await entry(AZURE_VM_OPERATION_ENTRIES, "Reboot").run({
      client: accepting.fake,
      target: target(),
      accepted: (id) => withoutId.push(id),
    });
    expect(withoutId).toEqual([undefined]);

    const none: (string | undefined)[] = [];
    const silent = operationClient();
    await entry(AZURE_VM_OPERATION_ENTRIES, "Reboot").run({
      client: silent.fake,
      target: target(),
      accepted: (id) => none.push(id),
    });
    expect(none).toEqual([]);
  });

  it("rejects with ARM's error where the second request fails, and ends the Pending mark", async () => {
    const pending = new AzurePendingTransitions();
    const failure = Object.assign(new Error("failed"), { statusCode: 409, code: "Conflict" });
    const { fake, actions } = operationClient({
      pending,
      answer: async (_action, index) => {
        if (index === 1) throw failure;
        return {};
      },
    });
    await expect(
      entry(azureVmOperationEntries(pending), "Force_Power_Off").run({
        client: fake,
        target: target(),
      }),
    ).rejects.toBe(failure);
    expect(actions).toHaveLength(2);
    expect(pending.has(vmId("web"))).toBe(false);
  });

  it("sends no second request where ARM refuses the first, and ends the Pending mark", async () => {
    const pending = new AzurePendingTransitions();
    const refused = Object.assign(new Error("refused"), {
      statusCode: 403,
      code: "AuthorizationFailed",
    });
    const { fake, actions } = operationClient({
      pending,
      answer: async () => {
        throw refused;
      },
    });
    await expect(
      entry(azureVmOperationEntries(pending), "Force_Power_Off").run({
        client: fake,
        target: target(),
      }),
    ).rejects.toBe(refused);
    expect(actions).toHaveLength(1);
    expect(pending.has(vmId("web"))).toBe(false);
  });

  it("rejects Force_Power_Off on a Suspended VM and sends no request", async () => {
    const { fake, actions } = operationClient();
    await expect(
      entry(AZURE_VM_OPERATION_ENTRIES, "Force_Power_Off").run({
        client: fake,
        target: target("Suspended"),
      }),
    ).rejects.toBeInstanceOf(SuspendedPowerOffError);
    expect(actions).toEqual([]);
  });

  it("checks the actions and notActions of every request of the Operation", async () => {
    const check = (name: string, permissions: readonly AzurePermission[] | Error) =>
      entry(AZURE_VM_OPERATION_ENTRIES, name).checkPermission?.({
        client: operationClient({ permissions }).fake,
        target: target(),
      });
    const all = [{ actions: ["Microsoft.Compute/virtualMachines/*"] }];
    expect(await check("Force_Power_Off", all)).toBe("Permitted");
    expect(await check("Reboot", [{ actions: ["*"] }])).toBe("Permitted");
    // Power off granted, deallocate excluded: one of the two requests is refused.
    expect(
      await check("Force_Power_Off", [
        {
          actions: ["Microsoft.Compute/virtualMachines/*"],
          notActions: ["microsoft.compute/virtualMachines/deallocate/action"],
        },
      ]),
    ).toBe("Refused");
    expect(await check("Power_On", [{ actions: ["Microsoft.Compute/virtualMachines/read"] }])).toBe(
      "Refused",
    );
    expect(await check("Power_On", new Error("no answer"))).toBe("Unknown");
  });
});

describe("azureGrants", () => {
  it("grants through another permission than the one that excludes the action", () => {
    const action = "Microsoft.Compute/virtualMachines/start/action";
    expect(
      azureGrants(
        [{ actions: ["*"], notActions: ["Microsoft.Compute/*"] }, { actions: [action] }],
        action,
      ),
    ).toBe(true);
    expect(azureGrants([{ actions: ["*"], notActions: ["Microsoft.Compute/*"] }], action)).toBe(
      false,
    );
  });
});

const WEB_ID = azureVmId("RG", "web") as ProviderId;

const webTarget = (powerState = "Running"): OperationTarget => ({
  kind: COMPUTE_KINDS.vm,
  providerId: WEB_ID,
  fields: { powerState },
});

/** The Cloud_Connection's read client over a mocked ARM that holds one running machine. */
function readClient(pending: AzurePendingTransitions) {
  const held = {
    tenantId: new SecretValue("tenant"),
    clientId: new SecretValue("client"),
    clientSecret: new SecretValue("connection-read-secret"),
    subscriptionId: new SecretValue(AZURE_MOCK_SUBSCRIPTION),
  };
  const credentials: CredentialSource = { current: () => held };
  const arm = mockAzureApis({
    vms: [
      {
        id: WEB_ID,
        name: "web",
        location: "westeurope",
        zones: ["1"],
        additionalCapabilities: { hibernationEnabled: true },
        instanceView: { statuses: [{ code: "PowerState/running" }] },
      },
    ],
  });
  const client = new AzureClient({
    credentials,
    createApis: arm.createApis,
    pendingTransitions: pending,
  });
  const powerState = async () => {
    const { entities = [] } = await readAzureVms({ client, compute: EMPTY });
    return entities.map((vm) => vm.fields.powerState);
  };
  return { arm, powerState };
}

/** An answer that the test releases, for holding one ARM request open. */
function held(): {
  answer: Promise<{ operationId?: string }>;
  release: (value: { operationId?: string }) => void;
} {
  let release: (value: { operationId?: string }) => void = () => {};
  const answer = new Promise<{ operationId?: string }>((resolve) => {
    release = resolve;
  });
  return { answer, release };
}

describe("AZURE_VM_OPERATION_ENTRIES with the Cloud_Connection's read client", () => {
  it("sends each Operation and its permission check with the Operation client only", async () => {
    const pending = new AzurePendingTransitions();
    const read = readClient(pending);
    // A read through the read client is recorded, so the recording shows any request it sends.
    await read.powerState();
    const readRequests = read.arm.requests.length;
    expect(readRequests).toBeGreaterThan(0);
    const expected: Record<string, AzureVmAction[]> = {
      Power_On: [{ action: "start" }],
      Power_Off: [{ action: "deallocate", hibernate: false }],
      Force_Power_Off: [
        { action: "powerOff", skipShutdown: true },
        { action: "deallocate", hibernate: false },
      ],
      Reboot: [{ action: "restart" }],
      Suspend: [{ action: "deallocate", hibernate: true }],
      Resume: [{ action: "start" }],
    };
    for (const operation of azureVmOperationEntries(pending)) {
      const ran = operationClient();
      await operation.run({ client: ran.fake, target: webTarget() });
      expect(ran.actions).toEqual(expected[operation.operation]);
      // The permission check reads permissions and sends no action, so it changes no resource.
      const checked = operationClient({ permissions: [{ actions: ["*"] }] });
      expect(await operation.checkPermission?.({ client: checked.fake, target: webTarget() })).toBe(
        "Permitted",
      );
      expect(checked.actions).toEqual([]);
    }
    expect(read.arm.requests).toHaveLength(readRequests);
  });

  it("reads Suspend's VM as Pending until the hibernation ends", async () => {
    const pending = new AzurePendingTransitions();
    const read = readClient(pending);
    const request = held();
    const { fake } = operationClient({ answer: () => request.answer });
    const run = entry(azureVmOperationEntries(pending), "Suspend").run({
      client: fake,
      target: webTarget(),
    });
    expect(await read.powerState()).toEqual(["Pending"]);
    request.release({ operationId: "op-hibernate" });
    expect(await run).toEqual({ requestId: "op-hibernate", completion: "completed" });
    expect(await read.powerState()).toEqual(["Running"]);
  });

  it("reports Reboot completed only once the restart request completes", async () => {
    const request = held();
    const { fake } = operationClient({ answer: () => request.answer });
    let settled = false;
    const run = entry(AZURE_VM_OPERATION_ENTRIES, "Reboot")
      .run({ client: fake, target: webTarget() })
      .finally(() => {
        settled = true;
      });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe(false);
    request.release({});
    // No async operation id from ARM: the result carries no request identifier.
    expect(await run).toEqual({ completion: "completed" });
  });
});
