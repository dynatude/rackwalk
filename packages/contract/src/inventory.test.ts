import { describe, expect, it } from "vitest";
import {
  COMPUTE_KIND_NAMES,
  COMPUTE_KINDS,
  type Entity,
  hostKeyOf,
  isHost,
  isVm,
  type VM,
} from "./inventory.js";
import type { EntityKey, KindName, ProviderId } from "./keys.js";

const entityKey = (key: string) => key as EntityKey;

const vm: VM = {
  key: entityKey("sim:vm-1"),
  providerId: "vm-1" as ProviderId,
  kind: COMPUTE_KINDS.vm,
  name: "web-1",
  region: "region-1",
  availabilityZone: "zone-a",
  healthSignals: [{ name: "status", value: "ok", reportedAt: 1 }],
  fields: {
    powerState: "Running",
    vcpuCount: 2,
    memoryBytes: 4_294_967_296,
    ipAddresses: ["10.0.0.5"],
    lastPowerChange: 0,
  },
  pairAssociations: { [COMPUTE_KINDS.hostingAssociation]: [entityKey("sim:host-1")] },
};

const host: Entity = {
  key: entityKey("sim:host-1"),
  providerId: "host-1" as ProviderId,
  kind: COMPUTE_KINDS.host,
  name: "esx-1",
  region: "region-1",
  availabilityZone: "zone-a",
  healthSignals: [{ name: "status", value: "ok", reportedAt: 1 }],
  fields: { maintenanceMode: false },
};

const disk: Entity = {
  key: entityKey("aws:arn:aws:ec2:eu-west-1:123456789012:volume/vol-1"),
  providerId: "arn:aws:ec2:eu-west-1:123456789012:volume/vol-1" as ProviderId,
  kind: "Generic_Resource" as KindName,
  name: "vol-1",
  region: "eu-west-1",
  availabilityZone: "none",
  healthSignals: [],
  fields: { providerType: "ec2:volume" },
};

describe("kinds of the Compute_Extension", () => {
  it("are the kinds that the hall-model Introduction names", () => {
    expect([...COMPUTE_KIND_NAMES].sort()).toEqual(
      [
        "Host",
        "VM",
        "Host_Server",
        "VM_Server",
        "Host_Rack",
        "VM_Rack",
        "Hosting_Association",
      ].sort(),
    );
  });

  it("list each name once, as COMPUTE_KINDS names them", () => {
    expect(new Set(COMPUTE_KIND_NAMES).size).toBe(COMPUTE_KIND_NAMES.length);
    expect(COMPUTE_KIND_NAMES).toEqual(Object.values(COMPUTE_KINDS));
  });
});

describe("entity kinds", () => {
  it("tell VMs, Hosts, and Extension entities apart by kind alone", () => {
    const entities: Entity[] = [vm, host, disk];
    expect(entities.filter(isVm).map((entity) => entity.name)).toEqual(["web-1"]);
    expect(entities.filter(isHost).map((entity) => entity.name)).toEqual(["esx-1"]);
  });

  it("allow an Inventory whose entities hold no VM and no Host", () => {
    const entities: Entity[] = [disk];
    expect(entities.filter(isVm)).toEqual([]);
    expect(entities.filter(isHost)).toEqual([]);
  });
});

describe("hostKeyOf", () => {
  it("returns the Host of the VM's Hosting_Association", () => {
    expect(hostKeyOf(vm)).toBe("sim:host-1");
  });

  it("returns undefined for a VM without a Hosting_Association", () => {
    const { pairAssociations: _ignored, ...withoutHost } = vm;
    expect(hostKeyOf(withoutHost)).toBeUndefined();
    expect(hostKeyOf({ ...vm, pairAssociations: {} })).toBeUndefined();
  });
});
