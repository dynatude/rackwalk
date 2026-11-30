// Feature: network-topology, Property 3: The Port_Error_Threshold decides the Degraded boundary.
// For all Network_Ports that report `linkState` Up, `administrativeState` Up, and an `errorRate`,
// and all Port_Error_Threshold values in range, the Network_Port is Degraded exactly when the
// `errorRate` is strictly above the threshold in effect and Healthy otherwise.
//
// The threshold in effect is the value that the Backend_Configuration sets for the
// Network_Extension or, where it sets none, the declared default 0.1 (Req 6.8). The generated error
// rates include values equal to the threshold, which the rule `port-up` rates Healthy (Req 6.6),
// and the values just above it, which the rule `port-errors` rates Degraded (Req 6.5).
//
// **Validates: Requirements 6.5, 6.6, 6.8**
import {
  COMPUTE_KINDS,
  type Component,
  type ConnectionId,
  type DataHallId,
  type Entity,
  type HealthRuleId,
  type HealthState,
  type Inventory,
  type Layout,
  NETWORK_STATE,
  type ProviderId,
  type RackId,
  type RowId,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import {
  NETWORK_EXTENSION_NAME,
  NETWORK_KINDS,
  NETWORK_SETTINGS,
  NETWORK_SIGNALS,
  networkExtension,
  PORT_ERROR_THRESHOLD,
} from "@rackwalk/extension-network";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { componentKey, entityKey } from "../src/core/keys.js";
import { computeExtension } from "../src/extensions/compute.js";
import { buildExtensionRegistry, type ResolvedDeclaration } from "../src/extensions/registry.js";
import { computeHealth } from "../src/health/compute-health.js";

const conn = "conn-port-threshold" as ConnectionId;
const REGION = "region-1";
const ZONE = "az-1";
const NOW = 1_800_000_000_000;
const REFRESH_MS = 30_000;
const PORT_ERRORS_RULE = "port-errors" as HealthRuleId;

// ---------------------------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------------------------

/** A Port_Error_Threshold in the declared range, with the bounds and the default weighted in. */
const thresholdInRangeArb: fc.Arbitrary<number> = fc.oneof(
  fc.constantFrom(PORT_ERROR_THRESHOLD.min, PORT_ERROR_THRESHOLD.default, PORT_ERROR_THRESHOLD.max),
  fc.double({ min: PORT_ERROR_THRESHOLD.min, max: PORT_ERROR_THRESHOLD.max, noNaN: true }),
  fc.integer({ min: PORT_ERROR_THRESHOLD.min, max: PORT_ERROR_THRESHOLD.max }),
);

/** The Port_Error_Threshold that the Backend_Configuration sets, or none (the default applies). */
const configuredThresholdArb: fc.Arbitrary<number | undefined> = fc.option(thresholdInRangeArb, {
  nil: undefined,
});

/** An error rate in percent, placed relative to the threshold in effect. */
type RateCase =
  | { readonly kind: "equal" }
  | { readonly kind: "next-above" }
  | { readonly kind: "next-below" }
  | { readonly kind: "any"; readonly value: number };

const rateCaseArb: fc.Arbitrary<RateCase> = fc.oneof(
  fc.constant({ kind: "equal" as const }),
  fc.constant({ kind: "next-above" as const }),
  fc.constant({ kind: "next-below" as const }),
  fc
    .double({ min: 0, max: PORT_ERROR_THRESHOLD.max, noNaN: true })
    .map((value) => ({ kind: "any" as const, value })),
);

/** The adjacent double above or below `value` (Math.nextUp / Math.nextDown for finite values). */
function adjacent(value: number, direction: 1 | -1): number {
  if (value === 0) {
    return direction * Number.MIN_VALUE;
  }
  const buffer = new DataView(new ArrayBuffer(8));
  buffer.setFloat64(0, value);
  const bits = buffer.getBigInt64(0);
  buffer.setBigInt64(0, bits + BigInt(direction * Math.sign(value)));
  return buffer.getFloat64(0);
}

function rateOf(rate: RateCase, threshold: number): number {
  switch (rate.kind) {
    case "equal":
      return threshold;
    case "next-above":
      return adjacent(threshold, 1);
    case "next-below":
      // A threshold of 0 has no error rate below it; the case then reports 0, at the threshold.
      return threshold === 0 ? 0 : adjacent(threshold, -1);
    case "any":
      return rate.value;
  }
}

// ---------------------------------------------------------------------------------------------
// Inventory and Layout
// ---------------------------------------------------------------------------------------------

function declarationsWith(threshold: number | undefined): readonly ResolvedDeclaration[] {
  const result = buildExtensionRegistry(
    {
      extensions: {
        [NETWORK_EXTENSION_NAME]: {
          enabled: true,
          ...(threshold === undefined
            ? {}
            : { settings: { [NETWORK_SETTINGS.portErrorThreshold]: threshold } }),
        },
      },
    },
    [computeExtension, networkExtension],
  );
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  }
  return result.registry.declarations;
}

const host: Entity = {
  key: entityKey(conn, "host-1" as ProviderId),
  providerId: "host-1" as ProviderId,
  kind: COMPUTE_KINDS.host,
  name: "host-1",
  region: REGION,
  availabilityZone: ZONE,
  healthSignals: [{ name: STATUS_SIGNAL, value: "ok", reportedAt: NOW }],
  fields: {},
};

/** A Network_Port of the Host that reports Link_State Up, Administrative_State Up, and the rate. */
function upPort(index: number, errorRate: number): Component {
  const providerId = `host-1-port-${index}` as ProviderId;
  return {
    key: componentKey(conn, providerId),
    providerId,
    kind: NETWORK_KINDS.networkPort,
    name: `eth${index}`,
    entityKey: host.key,
    panelFace: "rear",
    healthSignals: [
      { name: NETWORK_SIGNALS.linkState, value: NETWORK_STATE.linkState.up, reportedAt: NOW },
      {
        name: NETWORK_SIGNALS.administrativeState,
        value: NETWORK_STATE.administrativeState.up,
        reportedAt: NOW,
      },
      { name: NETWORK_SIGNALS.errorRate, value: errorRate, reportedAt: NOW },
    ],
    fields: {
      linkState: NETWORK_STATE.linkState.up,
      administrativeState: NETWORK_STATE.administrativeState.up,
    },
    groupEntities: [],
  };
}

const layout: Layout = {
  dataHalls: [
    {
      id: `${conn}:${REGION}` as DataHallId,
      connectionId: conn,
      regionName: REGION,
      rows: [
        {
          id: "row-1" as RowId,
          position: 1,
          availabilityZone: ZONE,
          racks: [
            {
              id: "host-rack-1" as RackId,
              position: 1,
              rackKind: COMPUTE_KINDS.hostRack,
              slotCount: 20,
              placements: [
                {
                  entityKey: host.key,
                  equipmentKind: COMPUTE_KINDS.hostServer,
                  firstSlot: 1,
                  slotSpan: 1,
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// Property 3
// ---------------------------------------------------------------------------------------------

describe("Property 3: The Port_Error_Threshold decides the Degraded boundary", () => {
  it("rates an Up port Degraded exactly when its errorRate is above the threshold in effect", () => {
    fc.assert(
      fc.property(
        configuredThresholdArb,
        fc.array(rateCaseArb, { minLength: 1, maxLength: 12 }),
        (configured, rateCases) => {
          const declarations = declarationsWith(configured);
          const inEffect = configured ?? PORT_ERROR_THRESHOLD.default;
          const rates = rateCases.map((rate) => rateOf(rate, inEffect));
          const ports = rates.map((rate, index) => upPort(index, rate));
          const inventory: Inventory = {
            connectionId: conn,
            regions: [{ name: REGION }],
            availabilityZones: [{ name: ZONE, region: REGION }],
            entities: [host],
            components: ports,
            links: [],
          };

          const result = computeHealth({
            inventory,
            layout,
            configuredRules: [],
            declarations,
            now: NOW,
            refreshIntervalMs: REFRESH_MS,
          });

          ports.forEach((port, index) => {
            const rate = rates[index] as number;
            const expected: HealthState = rate > inEffect ? "Degraded" : "Healthy";
            const entry = result.items.get(port.key);
            expect(entry?.state).toBe(expected);
            if (expected === "Degraded") {
              expect(entry?.reason?.rule).toBe(PORT_ERRORS_RULE);
            }
          });
          // Every Up port matches one of the two threshold rules, so none is recorded as unmatched.
          const portKeys = new Set<string>(ports.map(({ key }) => key));
          expect(result.unmatched.filter(({ itemKey }) => portKeys.has(itemKey))).toEqual([]);
        },
      ),
      { numRuns: 200 },
    );
  });
});
