// The `VirtualSwitchSource` arbitrary of Properties 12 and 13: Networks of all five kinds with and
// without zones, interfaces with zero, one, or several memberships and any Connection_State and
// fault status, and subnet relations to reported, unreported, and non-virtual-network identifiers.
// Identifiers come from small pools, so repeated identifiers occur.
import { NETWORK_STATE, type RawComponent, type RawEntity } from "@rackwalk/contract";
import fc from "fast-check";
import { NETWORK_KINDS } from "../../src/declaration.js";
import type { VirtualSwitchSource } from "../../src/virtual-switches.js";

const NETWORK_IDS = ["n0", "n1", "n2", "n3", "n4", "n5", "n6", "n7"];
const KINDS = Object.values(NETWORK_STATE.networkKind);

const networkArb: fc.Arbitrary<RawEntity> = fc
  .record({
    providerId: fc.constantFrom(...NETWORK_IDS),
    kind: fc.constant(NETWORK_KINDS.network),
    name: fc.string({ maxLength: 6 }),
    region: fc.constantFrom("r1", "r2"),
    availabilityZone: fc.option(fc.constantFrom("z1", "z2", "none", ""), { nil: undefined }),
    fields: fc.record({ networkKind: fc.constantFrom(...KINDS) }),
  })
  .map(({ availabilityZone, ...n }): RawEntity => {
    const rest: RawEntity = { ...n, healthSignals: [] };
    return availabilityZone === undefined ? rest : { ...rest, availabilityZone };
  });

const interfaceArb: fc.Arbitrary<RawComponent> = fc
  .record({
    providerId: fc.constantFrom("v0", "v1", "v2", "v3", "v4", "v5"),
    name: fc.string({ maxLength: 6 }),
    connection: fc.option(fc.constantFrom(...Object.values(NETWORK_STATE.connectionState)), {
      nil: undefined,
    }),
    fault: fc.constantFrom("no-fault", "fault"),
    groups: fc.option(fc.array(fc.constantFrom(...NETWORK_IDS, "unreported"), { maxLength: 3 }), {
      nil: undefined,
    }),
  })
  .map(({ providerId, name, connection, fault, groups }) => ({
    providerId,
    kind: NETWORK_KINDS.virtualInterface,
    name,
    entityProviderId: "vm",
    healthSignals: [{ name: "faultStatus", value: fault }],
    fields: connection === undefined ? {} : { connectionState: connection },
    ...(groups === undefined ? {} : { groupEntities: groups }),
  }));

export const virtualSwitchSourceArb: fc.Arbitrary<VirtualSwitchSource> = fc.record({
  networks: fc.array(networkArb, { maxLength: 10 }),
  interfaces: fc.array(interfaceArb, { maxLength: 8 }),
  virtualNetworkOf: fc
    .array(
      fc.tuple(fc.constantFrom(...NETWORK_IDS), fc.constantFrom(...NETWORK_IDS, "unreported")),
      {
        maxLength: 8,
      },
    )
    .map((pairs) => new Map(pairs)),
});
