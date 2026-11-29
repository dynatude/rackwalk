// The simulation generator of the Generic_Extension (design.md, "The simulation definition" and
// design choice 13).
//
// The generator is deterministic and draws nothing from `input.random`, so the same inputs give the
// same resources (hall-model Req 1.6). It returns only fallback-kind resources; the Simulated_Adapter
// passes them through the fallback-kind classifier with the Cloud_Connection's excluded types.
import {
  type HealthStatus,
  type RawFallbackResource,
  type RawHealthSignal,
  type SimulationGenerator,
  type SimulationInput,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import { GENERIC_COUNTS, GENERIC_DECLARATION, GENERIC_FIELDS } from "./declaration.js";

/** The provider types that the simulation gives its resources, in turn by index (Req 6.3). */
export const PROVIDER_TYPES = [
  "disk",
  "database",
  "load balancer",
  "storage bucket",
  "queue",
] as const;

const OK: HealthStatus = "ok";

/** The value of one declared count: as given, else the declared default, else 0. */
function countValue(counts: SimulationInput["counts"], name: string): number {
  const given = counts[name];
  if (given !== undefined) {
    return given;
  }
  const declared = GENERIC_DECLARATION.simulation?.counts.find((count) => count.name === name);
  return declared?.default ?? 0;
}

/** Whether resource `i` of a Data_Hall reports no status, for the percentage `p` (design choice 13). */
function withoutStatus(i: number, p: number): boolean {
  return Math.floor(((i + 1) * p) / 100) > Math.floor((i * p) / 100);
}

/** The resource with index `i` of the Data_Hall of `region`, in the zone given or without one. */
function resourceAt(
  region: string,
  availabilityZone: string,
  i: number,
  percentWithoutStatus: number,
): RawFallbackResource {
  const providerType = PROVIDER_TYPES[i % PROVIDER_TYPES.length] ?? PROVIDER_TYPES[0];
  const healthSignals: RawHealthSignal[] = withoutStatus(i, percentWithoutStatus)
    ? []
    : [{ name: STATUS_SIGNAL, value: OK }];
  return {
    providerId: `sim:generic:${region}:${i}`,
    providerType,
    name: `${region}-${providerType.replaceAll(" ", "-")}-${i + 1}`,
    region,
    availabilityZone,
    healthSignals,
    fields: {
      [GENERIC_FIELDS.providerType]: providerType,
      [GENERIC_FIELDS.tags]: ["simulated=true"],
    },
  };
}

/** The simulation generator of the Generic_Extension. */
export const GENERIC_SIMULATION: SimulationGenerator = {
  generate({ compute, counts }) {
    const perZone = countValue(counts, GENERIC_COUNTS.resourcesPerAvailabilityZone);
    const withoutZone = countValue(counts, GENERIC_COUNTS.resourcesPerDataHallWithoutZone);
    const percent = countValue(counts, GENERIC_COUNTS.percentWithoutStatus);

    const fallbackResources: RawFallbackResource[] = [];
    for (const { name: region } of compute.regions) {
      let i = 0;
      for (const zone of compute.availabilityZones) {
        if (zone.region !== region) {
          continue;
        }
        for (let n = 0; n < perZone; n += 1) {
          fallbackResources.push(resourceAt(region, zone.name, i, percent));
          i += 1;
        }
      }
      for (let n = 0; n < withoutZone; n += 1) {
        fallbackResources.push(resourceAt(region, "none", i, percent));
        i += 1;
      }
    }
    return { fallbackResources };
  },
  operationChanges: [],
};
