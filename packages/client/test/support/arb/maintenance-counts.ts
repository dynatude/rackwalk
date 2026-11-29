// Arbitraries for the Enter_Maintenance counts (vm-operations design.md, Property 19).
//
// A `MaintenanceHall` is the part of the hall data that the counts depend on: a few Hosts and the
// VMs of the hall, each VM with the Host that its Hosting_Association names (or none) and its
// Power_State (or none reported). `arbMaintenanceHall` also gives a second snapshot of the same
// VMs, with Hosting_Associations and Power_States changed, for the update while the dialog is open.
import type { EntityKey, PowerState } from "@rackwalk/contract";
import fc from "fast-check";

export interface HallVm {
  key: EntityKey;
  /** The Host that the VM's Hosting_Association names; absent when the VM has none. */
  host?: EntityKey;
  /** Absent when no Power_State is reported. */
  powerState?: PowerState;
}

export interface MaintenanceHall {
  hosts: readonly EntityKey[];
  vms: readonly HallVm[];
}

export interface MaintenanceScenario {
  /** The hall data when the dialog opens. */
  before: MaintenanceHall;
  /** The hall data of a later State_Sync update while the dialog is open. */
  after: MaintenanceHall;
  /** The Host on which Enter_Maintenance is requested. */
  target: EntityKey;
}

const POWER_STATES: readonly PowerState[] = [
  "Running",
  "Stopped",
  "Suspended",
  "Pending",
  "Unknown",
];

const arbPowerState: fc.Arbitrary<PowerState | undefined> = fc.option(
  fc.constantFrom(...POWER_STATES),
  { nil: undefined },
);

function arbVms(vmKeys: readonly EntityKey[], hosts: readonly EntityKey[]): fc.Arbitrary<HallVm[]> {
  const arbHost = fc.option(fc.constantFrom(...hosts), { nil: undefined, freq: 4 });
  return fc.tuple(...vmKeys.map(() => fc.tuple(arbHost, arbPowerState))).map((pairs) =>
    pairs.map(([host, powerState], index) => {
      const vm: HallVm = { key: vmKeys[index] as EntityKey };
      if (host !== undefined) vm.host = host;
      if (powerState !== undefined) vm.powerState = powerState;
      return vm;
    }),
  );
}

/** Hall data with 1 to 4 Hosts and 0 to 40 VMs, before and after an update, and a target Host. */
export const arbMaintenanceScenario: fc.Arbitrary<MaintenanceScenario> = fc
  .record({ hostCount: fc.integer({ min: 1, max: 4 }), vmCount: fc.integer({ min: 0, max: 40 }) })
  .chain(({ hostCount, vmCount }) => {
    const hosts = Array.from({ length: hostCount }, (_, i) => `c1:host:h-${i}` as EntityKey);
    const vmKeys = Array.from({ length: vmCount }, (_, i) => `c1:vm:i-${i}` as EntityKey);
    return fc.record({
      before: arbVms(vmKeys, hosts).map((vms) => ({ hosts, vms })),
      after: arbVms(vmKeys, hosts).map((vms) => ({ hosts, vms })),
      target: fc.constantFrom(...hosts),
    });
  });
