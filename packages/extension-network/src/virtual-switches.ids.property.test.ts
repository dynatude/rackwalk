// Property 13: Derived identifiers are stable, distinct, and never a provider's.
// **Validates: Requirements 14.9**
import {
  DERIVED_ID_PREFIX,
  NETWORK_STATE,
  type RawComponent,
  type RawEntity,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { virtualSwitchSourceArb } from "../test/support/virtual-switch-source.js";
import { NETWORK_FIELDS, NETWORK_SIGNALS } from "./declaration.js";
import { type DerivedNetworkItems, deriveVirtualSwitches } from "./virtual-switches.js";

function firstById<T extends { providerId: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of items) {
    if (!seen.has(item.providerId)) {
      seen.add(item.providerId);
      result.push(item);
    }
  }
  return result;
}

function ids(items: DerivedNetworkItems): string[] {
  return [...items.entities, ...items.components, ...items.links].map((item) => item.providerId);
}

const permutation = <T>(items: readonly T[]): fc.Arbitrary<T[]> =>
  fc.shuffledSubarray([...items], { minLength: items.length, maxLength: items.length });

const CONNECTION_STATES = Object.values(NETWORK_STATE.connectionState);

describe("Property 13: Derived identifiers are stable, distinct, and never a provider's", () => {
  it("prefixes, distinctness, no clash with inputs, and stability under reordering and changes", () => {
    const scenario = virtualSwitchSourceArb.chain((source) => {
      // The same items: one item per identifier, so that reordering does not change which repeat wins.
      const networks = firstById(source.networks);
      const interfaces = firstById(source.interfaces);
      return fc.record({
        source: fc.constant({ ...source, networks, interfaces }),
        networks: permutation(networks).chain((list) =>
          fc.tuple(
            ...list.map((n) =>
              fc.string({ maxLength: 6 }).map((name): RawEntity => ({ ...n, name })),
            ),
          ),
        ),
        interfaces: permutation(interfaces).chain((list) =>
          fc.tuple(
            ...list.map((v) =>
              fc
                .record({
                  name: fc.string({ maxLength: 6 }),
                  connection: fc.option(fc.constantFrom(...CONNECTION_STATES), { nil: undefined }),
                  fault: fc.constantFrom("no-fault", "fault"),
                })
                .map(({ name, connection, fault }): RawComponent => {
                  const { [NETWORK_FIELDS.connectionState]: _old, ...rest } = v.fields;
                  const fields =
                    connection === undefined
                      ? rest
                      : { ...rest, [NETWORK_FIELDS.connectionState]: connection };
                  return {
                    ...v,
                    name,
                    fields,
                    healthSignals: [{ name: NETWORK_SIGNALS.faultStatus, value: fault }],
                  };
                }),
            ),
          ),
        ),
        pairs: permutation([...source.virtualNetworkOf]),
      });
    });

    fc.assert(
      fc.property(scenario, ({ source, networks, interfaces, pairs }) => {
        const first = ids(deriveVirtualSwitches(source));
        const inputIds = new Set([
          ...source.networks.map((n) => n.providerId),
          ...source.interfaces.map((v) => v.providerId),
        ]);
        for (const id of first) {
          expect(id.startsWith(DERIVED_ID_PREFIX)).toBe(true);
          expect(inputIds.has(id)).toBe(false);
        }
        expect(new Set(first).size).toBe(first.length);

        const second = ids(
          deriveVirtualSwitches({ networks, interfaces, virtualNetworkOf: new Map(pairs) }),
        );
        expect(new Set(second)).toEqual(new Set(first));
      }),
      { numRuns: 200 },
    );
  });
});
